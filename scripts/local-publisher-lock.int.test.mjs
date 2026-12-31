// Two calls of `security publish-local` at once, each a real process: the lock,
// how one whose process is gone is taken over, and what a call does when another
// has taken its lock by mistake. Integration: it starts and kills processes.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { describe, it } from "node:test";

import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";
import {
  addRequest,
  call,
  callProcess,
  goneProcess,
  json,
  makeHost,
  MINUTE,
  nameOf,
  NOW,
  treeOf,
  until,
} from "./local-publisher-fixtures.mjs";

const LATER = NOW + 15 * MINUTE;
const BUSY = "security publish-local: refused busy";
const short = (claim) => nameOf(claim).slice(0, 8);
const pending = (claim) => `security publish: pending ${short(claim)}`;
const noteName = (claim) => `${nameOf(claim)}.json`;
const lockOf = (host) => host.at("working", "lock");

function hostWith(t, claims = ["claim-1"]) {
  const host = makeHost(t);
  for (const claim of claims) addRequest(host, claim);
  return host;
}
/** The two claims in the order in which a call takes their requests. */
const inOrder = (...claims) => claims.sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : 1));

describe("the lock", () => {
  it("names the call's process, and is gone at every end", async (t) => {
    const host = hostWith(t);
    const seen = [];
    await call(host, { deliver: () => void seen.push(json(lockOf(host))) });
    assert.deepEqual(seen, [identityOf(process.pid)]);
    assert.deepEqual(readdirSync(host.at("working")), [noteName("claim-1")]);

    writeFileSync(host.at("spool", "policy.json"), "{}");
    assert.equal((await call(host, { now: () => LATER })).exit, 1);
    assert.deepEqual(readdirSync(host.at("working")), [noteName("claim-1")]);
  });

  it("holds a second call off, which changes nothing", async (t) => {
    const host = hostWith(t);
    const first = callProcess(host, "first", { stops: ["deliver-1"] });
    await first.reached("deliver-1");
    assert.deepEqual(json(lockOf(host)), identityOf(first.pid));
    const before = treeOf(host);
    const second = await callProcess(host, "second").ended;
    assert.deepEqual([second.exit, second.lines], [1, [BUSY]]);
    assert.deepEqual(treeOf(host), before);
    first.go("deliver-1");
    const { exit, lines } = await first.ended;
    assert.deepEqual([exit, lines], [3, [pending("claim-1")]]);
    assert.deepEqual(readdirSync(host.at("working")), [noteName("claim-1")]);
  });

  it("of a killed call is taken over, and what it left is removed", async (t) => {
    const host = hostWith(t);
    const killed = callProcess(host, "killed", { stops: ["deliver-1"] });
    await killed.reached("deliver-1");
    assert.ok(readdirSync(host.at("working")).some((name) => name.startsWith("call-")));
    killed.kill();
    assert.equal((await killed.ended).signal, "SIGKILL");
    assert.ok(existsSync(lockOf(host)));
    const { exit, tried } = await call(host, { now: () => LATER });
    assert.deepEqual([exit, tried.length], [3, 1]);
    assert.deepEqual(readdirSync(host.at("working")), [noteName("claim-1")]);
  });

  it("of another boot of the computer is taken over", async (t) => {
    const host = hostWith(t);
    const { pid, start } = identityOf(process.pid);
    const boot = "00000000-0000-4000-8000-000000000000";
    writeFileSync(lockOf(host), JSON.stringify({ pid, start, boot }));
    assert.equal((await call(host)).tried.length, 1);
  });

  const HELD = {
    "that is empty": () => "",
    "that is no JSON": () => "{",
    "without a boot": ({ pid, start }) => ({ pid, start }),
    "with a boot in another form": (gone) => ({ ...gone, boot: "another" }),
    "with a process id that is none": (gone) => ({ ...gone, pid: 1.5 }),
    "with one field more": (gone) => ({ ...gone, more: 1 }),
  };
  for (const [what, change] of Object.entries(HELD)) {
    it(`${what} counts as held, though its process is gone`, async (t) => {
      const host = hostWith(t);
      const value = change(await goneProcess());
      const text = typeof value === "string" ? value : JSON.stringify(value);
      writeFileSync(lockOf(host), text);
      const { exit, lines } = await call(host);
      assert.deepEqual([exit, lines], [1, [BUSY]]);
      assert.equal(readFileSync(lockOf(host), "utf8"), text);
      assert.deepEqual(readdirSync(host.at("working")), ["lock"]);
    });
  }
});

// A process that waits for good fails its own test.
const LIMITED = { timeout: 30_000 };

describe("two calls that find the lock of a dead one", () => {
  it("both started at once: never do two go on, and a later one does", LIMITED, async (t) => {
    const host = hostWith(t);
    writeFileSync(lockOf(host), JSON.stringify(await goneProcess()));
    const calls = ["a", "b"].map((name) => ({
      name,
      ...callProcess(host, name, { stops: ["take", "deliver-1"] }),
    }));
    await Promise.all(calls.map((c) => c.reached("take")));
    for (const c of calls) c.go("take");
    const isOn = (c) => c.hasReached("deliver-1");
    await until(() => calls.every((c) => isOn(c) || c.isOver()), "each goes on or ends");
    const on = calls.filter(isOn);
    // Each may find that the other has just taken its lock, so both may end `busy`.
    assert.ok(on.length <= 1);
    for (const c of calls) c.go("deliver-1");
    for (const c of calls) {
      const { exit, lines } = await c.ended;
      assert.deepEqual([exit, lines], on.includes(c) ? [3, [pending("claim-1")]] : [1, [BUSY]]);
    }
    const later = await call(host, { now: () => LATER });
    assert.deepEqual([later.exit, later.lines], [3, [pending("claim-1")]]);
    assert.deepEqual(readdirSync(host.at("working")), [noteName("claim-1")]);
  });

  it("one whose lock is gone when it wants to take it ends `busy`", LIMITED, async (t) => {
    const host = hostWith(t);
    writeFileSync(lockOf(host), JSON.stringify(await goneProcess()));
    const late = callProcess(host, "late", { stops: ["take"] });
    await late.reached("take");
    rmSync(lockOf(host));
    late.go("take");
    const { exit, lines } = await late.ended;
    assert.deepEqual([exit, lines], [1, [BUSY]]);
    assert.deepEqual(readdirSync(host.at("working")), []);
  });

  it("one takes the other's new lock by mistake, and puts it back", LIMITED, async (t) => {
    const host = hostWith(t);
    writeFileSync(lockOf(host), JSON.stringify(await goneProcess()));
    const late = callProcess(host, "late", { stops: ["take"] });
    await late.reached("take");
    const first = callProcess(host, "first", { stops: ["deliver-1"] });
    await first.reached("deliver-1");
    const bytes = readFileSync(lockOf(host));
    late.go("take");
    const { exit, lines } = await late.ended;
    assert.deepEqual([exit, lines], [1, [BUSY]]);
    assert.ok(bytes.equals(readFileSync(lockOf(host))), "the same lock is there again");
    first.go("deliver-1");
    assert.equal((await first.ended).exit, 3);
    assert.deepEqual(readdirSync(host.at("working")), [noteName("claim-1")]);
  });

  it(
    "a third takes the name before it is put back: the first one stops before its next request",
    LIMITED,
    async (t) => {
      const claims = inOrder("claim-1", "claim-2");
      const host = hostWith(t, claims);
      writeFileSync(lockOf(host), JSON.stringify(await goneProcess()));
      const late = callProcess(host, "late", { stops: ["take", "put-back"] });
      await late.reached("take");
      const first = callProcess(host, "first", { stops: ["deliver-1", "deliver-2"] });
      await first.reached("deliver-1");
      late.go("take");
      await late.reached("put-back");
      const third = callProcess(host, "third", {
        stops: ["deliver-1", "deliver-2"],
        now: LATER,
      });
      await third.reached("deliver-1");
      late.go("put-back");
      assert.deepEqual((await late.ended).lines, [BUSY]);
      const thirds = readFileSync(lockOf(host));
      assert.deepEqual(json(lockOf(host)), identityOf(third.pid), "never replaced");

      // The third has its own copies, and the first one's are still there.
      const folders = readdirSync(host.at("working")).filter((name) => name.startsWith("call-"));
      assert.equal(folders.length, 2);
      first.go("deliver-1");
      const lost = await first.ended;
      assert.deepEqual([lost.exit, lost.lines], [1, [pending(claims[0]), BUSY]]);
      assert.ok(thirds.equals(readFileSync(lockOf(host))), "the lock of another is left alone");

      third.go("deliver-1");
      third.go("deliver-2");
      const { exit, lines } = await third.ended;
      assert.deepEqual([exit, lines], [3, claims.map(pending)]);
      assert.deepEqual(readdirSync(host.at("working")).sort(), claims.map(noteName));
    },
  );
});
