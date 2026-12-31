// A SIGKILL at every point where `security publish-local` writes, links,
// renames, removes, sends or starts, and the next call after it, over the real
// publisher: one delivery, one receipt, one `done` and nothing left over. A
// kill keeps what the kernel holds, so a loss of power is not shown.
// Integration: real processes, over stand-ins for GitHub and age.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "./audit-payload-fixtures.mjs";
import {
  assertDelivered,
  assertWaits,
  callAt,
  NAME,
  OLD,
  publishersEnded,
  publishersOf,
  reportingHost,
  standing,
  traceOf,
} from "./confidential-destination-local.mjs";
import { githubOf } from "./confidential-destination-process.mjs";
import { killAtEach } from "./confidential-kill-fixtures.mjs";
import {
  addRequest,
  deskOf,
  goneProcess,
  json,
  nameOf,
  noteOf,
  putNote,
  putReceipt,
  receiptOf,
  tokensOf,
  until,
} from "./local-publisher-fixtures.mjs";

const COMMAND = "cli/src/security/local-publisher.mjs";
const visited = new Set();

const own = (path, left) => [
  [`open ${path}`, left],
  [`chmod ${path}`, left],
  [`write ${path}`, left],
  [`flush ${path}`, left],
];
const shared = (name, before, after) => [
  [`rm receipts/.${name}`, before],
  ...own(`receipts/.${name}`, before),
  [`link receipts/.${name} receipts/${name}`, before],
  [`rm receipts/.${name}`, after],
  ["flush receipts", after],
];
const lockFile = (left) => [
  ["rm working/.lock-ID", left],
  ...own("working/.lock-ID", left),
  ["link working/.lock-ID working/lock", left],
];
const lockTaken = (left) => [
  ["rm working/.lock-ID", left],
  ["flush working", left],
];
const note = (before, after) => [
  ["rm working/.note-ID", before],
  ...own("working/.note-ID", before),
  ["rename working/.note-ID working/REQUEST.json", before],
  ["flush working", after],
];
/** From the first request's policy to the publisher's end, with what a kill before each point leaves. */
const publication = (before, counted) => [
  ["rm working/call-ID", before],
  ["mkdir working/call-ID", before],
  ...own("working/call-ID/policy.json", before),
  ...note(before, counted),
  ["mkdir working/call-ID/REQUEST", counted],
  ["mkdir working/call-ID/REQUEST/receipt", counted],
  ...own("working/call-ID/REQUEST/facts.json", counted),
  ...own("working/call-ID/REQUEST/transfer.age", counted),
  ["send POST /app/installations/7340012/access_tokens", counted],
  ["start publisher", counted],
];
const delivery = (before, counted) => [
  ...publication(before, counted),
  ["send DELETE /installation/token", "delivered"],
  ...shared("REQUEST", "delivered", "receipt"),
  ["rm working/call-ID/REQUEST", "receipt"],
  ...note("receipt", "receipt"),
  ...shared("REQUEST.package", "receipt", "receipt"),
  ...shared("REQUEST.done", "receipt", "done"),
  ["rm working/REQUEST.json", "done"],
  ["rm working/call-ID", "done"],
  ["rm working/lock", "done"],
];
const FIRST = [...lockFile("nothing"), ...lockTaken("nothing"), ...delivery("nothing", "counted")];

/** After a call that was killed once its publisher had delivered: the lock and its files are there. */
const SECOND = [
  ...lockFile("delivered"),
  ["rm working/.taken-ID", "delivered"],
  ["rename working/lock working/.taken-ID", "delivered"],
  ["rm working/.taken-ID", "delivered"],
  ["link working/.lock-ID working/lock", "delivered"],
  ...lockTaken("delivered"),
  ["rm working/call-DEAD", "delivered"],
  ...delivery("delivered", "delivered"),
];

/** After a call that was killed between its receipt and `done`, with what other calls left. */
const FINISH = [
  ...lockFile("receipt"),
  ["rm working/.taken-ID", "receipt"],
  ["rename working/lock working/.taken-ID", "receipt"],
  ["rm working/.taken-ID", "receipt"],
  ["link working/.lock-ID working/lock", "receipt"],
  ...lockTaken("receipt"),
  ["rm working/call-DEAD", "receipt"],
  ["rm receipts/.REQUEST", "receipt"],
  ...shared("OLD.package", "receipt", "receipt"),
  ["rm working/OLD.json", "receipt"],
  ...shared("REQUEST.package", "receipt", "receipt"),
  ...shared("REQUEST.done", "receipt", "done"),
  ["rm working/REQUEST.json", "done"],
  ["rm working/lock", "done"],
];

/** A person's call for a delivered request that left the spool without a note on its package. */
const ASKED = [
  ...lockFile("done"),
  ...lockTaken("done"),
  ...shared("REQUEST.package", "done", "done"),
  ["rm working/REQUEST.json", "done"],
  ["rm working/lock", "done"],
];

/** A call whose publisher refuses, so that the request waits for a person. */
const REFUSED = [
  ...lockFile("nothing"),
  ...lockTaken("nothing"),
  ...publication("nothing", "counted"),
  ["send DELETE /installation/token", "counted"],
  ["rm working/call-ID/REQUEST", "counted"],
  ...note("counted", "counted"),
  ...note("counted", "waiting"),
  ["rm working/call-ID", "waiting"],
  ["rm working/lock", "waiting"],
];

/** A call that finds a receipt which is not the request's own. */
const WRONG = [
  ...lockFile("receipt"),
  ...lockTaken("receipt"),
  ...note("receipt", "receipt"),
  ["rm working/lock", "receipt"],
];

/** A call that takes the lock of one that runs, from there on, with the exit of the one it took it from. */
const PUT_BACK = [
  ["rename working/lock working/.taken-ID", 0],
  ["link working/.taken-ID working/lock", 1],
  ["rm working/.taken-ID", 0],
  ["rm working/.lock-ID", 0],
];

const pointOf = (rows, label) => rows.findIndex(([name]) => name === label) + 1;
/** A kill leaves the token of its call alone between these two points. */
const unendedAt = (rows, at) =>
  at >= pointOf(rows, "start publisher") && at <= pointOf(rows, "send DELETE /installation/token")
    ? 1
    : 0;

/** The points, with the dead call's folder by one name. */
const reachedBy = (host, name) =>
  traceOf(host, name).map(([label, place, led]) => {
    for (const at of led) visited.add(at);
    return [label.replace(/call-[0-9a-f-]{36}\.\d+\.\d+/, "call-DEAD"), place];
  });

async function ends(running, expected = 0) {
  const { exit, signal, errors } = await running.ended;
  assert.equal(errors, "");
  assert.deepEqual([exit, signal], [expected, null]);
}
async function isKilled(running) {
  const { signal, errors } = await running.ended;
  assert.deepEqual([signal, errors], ["SIGKILL", ""]);
}

/**
 * Kills a call at each point of `rows`, and lets another one finish. The call
 * comes after one that was killed at `before`, if any, and after what `add` puts
 * there. Every whole call ends with `exit`, and leaves what `assertEnd` wants.
 */
async function killEach(t, rows, over = {}) {
  const { before, add = () => {}, isOpen, exit = 0, assertEnd = assertDelivered, ofKill } = over;
  const { request } = over;
  const earlier = before === undefined ? 0 : unendedAt(FIRST, before);
  const prepared = async () => {
    const host = reportingHost(t, { isOpen });
    if (before !== undefined) await isKilled(callAt(host, "before", { killAt: before }));
    add(host);
    return host;
  };
  const whole = await prepared();
  await ends(callAt(whole, "whole", { minutes: 15, request }), exit);
  assertEnd(whole, githubOf, { unended: earlier });
  await killAtEach(reachedBy(whole, "whole"), rows, async ({ at, left }) => {
    const host = await prepared();
    await isKilled(callAt(host, "killed", { minutes: 15, killAt: at, request }));
    await publishersEnded(host);
    assert.equal(standing(host, githubOf), left);
    const unended = earlier + (pointOf(rows, "start publisher") > 0 ? unendedAt(rows, at) : 0);
    await ends(callAt(host, "after", { minutes: 30, request }), exit);
    assertEnd(host, githubOf, { unended });
    ofKill?.(host, at);
    await ends(callAt(host, "again", { minutes: 45, request }), exit);
    assertEnd(host, githubOf, { unended });
  });
}

/** The earlier call never stored its check, so no later one may say that it passed. */
const saysMissing = (host, at) =>
  assert.equal(json(host.at("receipts", `${NAME}.package`)).after, "missing", `point ${at}`);

describe("a kill during a call, and the next one", () => {
  it("at each point of a first delivery", (t) => {
    const counted = pointOf(FIRST, "rename working/.note-ID working/REQUEST.json");
    const noted = pointOf(FIRST, "link receipts/.REQUEST.package receipts/REQUEST.package");
    assert.ok(counted > 0 && noted > counted);
    return killEach(t, FIRST, {
      // Only a call whose check after use was stored may have passed.
      ofKill(host, at) {
        const after = at <= counted || at > noted ? "passed" : "missing";
        assert.equal(json(host.at("receipts", `${NAME}.package`)).after, after, `point ${at}`);
      },
    });
  });

  it("at each point of the call after one that was killed right after its delivery", (t) =>
    killEach(t, SECOND, {
      before: pointOf(FIRST, "send DELETE /installation/token"),
      ofKill: saysMissing,
    }));

  it("at each point of a call that finishes a stored receipt, and removes an old note and a half-made receipt", (t) => {
    const others = [OLD, `${OLD}.done`, `${OLD}.package`];
    return killEach(t, FINISH, {
      before: pointOf(FIRST, "rm working/call-ID/REQUEST"),
      ofKill: saysMissing,
      add(host) {
        writeFileSync(host.at("receipts", `.${NAME}`), "half");
        putNote(host, OLD, noteOf());
        putReceipt(host, OLD, receiptOf("claim-2"));
        putReceipt(host, `${OLD}.done`, "");
      },
      assertEnd: (host, github, given) =>
        assertDelivered(host, github, { ...given, beside: others }),
    });
  });

  it("at each point of a person's call for a delivered request that left the spool", (t) =>
    killEach(t, ASKED, {
      request: NAME,
      add(host) {
        putReceipt(host, NAME, receiptOf("claim-1"));
        putReceipt(host, `${NAME}.done`, "");
        putNote(host, NAME, noteOf());
        rmSync(host.at("spool", NAME), { recursive: true });
      },
      assertEnd(host) {
        const receipts = readdirSync(host.at("receipts")).sort();
        assert.deepEqual(receipts, [NAME, `${NAME}.done`, `${NAME}.package`]);
        assert.deepEqual(readdirSync(host.at("working")), []);
        assert.equal(json(host.at("receipts", `${NAME}.package`)).after, "missing");
      },
    }));

  it("at each point of a call that ends with a request that waits", (t) =>
    killEach(t, REFUSED, { isOpen: false, exit: 3, assertEnd: assertWaits }));

  it("at each point of a call that finds a wrong receipt", (t) =>
    killEach(t, WRONG, {
      exit: 3,
      add: (host) => putReceipt(host, NAME, "a person's"),
      assertEnd(host, github, given) {
        assertWaits(host, github, { ...given, receipts: [NAME] });
        assert.equal(readFileSync(host.at("receipts", NAME), "utf8"), "a person's");
      },
    }));

  it("at each point of a call that puts another one's lock back", async (t) => {
    /** `late` finds a dead lock, and goes on once `first` has it and its publisher runs. */
    const both = async (killAt) => {
      const host = reportingHost(t);
      writeFileSync(host.at("working", "lock"), JSON.stringify(await goneProcess()));
      const late = callAt(host, "late", { stops: ["take"], killAt });
      await late.reached("take");
      writeFileSync(host.at("hold"), "");
      const first = callAt(host, "first");
      await until(() => existsSync(host.at("held")), "the first one's publisher is at its write");
      late.go("take");
      const { exit, signal } = await late.ended;
      writeFileSync(host.at("go"), "");
      return { host, late: [exit, signal], first };
    };
    const whole = await both();
    assert.deepEqual(whole.late, [1, null]);
    await ends(whole.first);
    assertDelivered(whole.host, githubOf);
    const reached = reachedBy(whole.host, "late");
    const before = reached.length - PUT_BACK.length;
    await killAtEach(reached.slice(before), PUT_BACK, async ({ at, left }) => {
      const { host, late, first } = await both(before + at);
      assert.deepEqual(late, [null, "SIGKILL"]);
      await ends(first, left);
      await ends(callAt(host, "after", { minutes: 15 }));
      assertDelivered(host, githubOf);
    });
  });

  it("no call in the source that writes, links, renames, removes, sends or starts is without a row", () => {
    const own =
      "tidy|linked|writeOwn|putShared|writeNote|setWaiting|finish|storeReceipt|flushFolder|release|requestToken|revokeToken|start";
    const calls = new RegExp(
      `\\b(?:mkdirSync|chmodSync|fchmodSync|writeFileSync|fsyncSync|linkSync|renameSync|rmSync|${own})\\(|openSync\\(\\w+, "wx"`,
    );
    const missed = readFileSync(join(ROOT, COMMAND), "utf8")
      .split("\n")
      .filter((line, i) => calls.test(line) && !visited.has(`${COMMAND}:${i + 1}`))
      .filter((line) => !/^\s*(?:\/\/|\/?\*|function )/.test(line))
      .map((line) => line.trim());
    // Only a lock that could not be flushed comes here, and a kill leaves it as one before the flush does.
    assert.deepEqual(missed, ["release();"]);
  });
});

describe("a kill of the call alone", () => {
  it("while its publisher goes on beside the next call's gives one delivery, one receipt and one `done`", async (t) => {
    const host = reportingHost(t);
    writeFileSync(host.at("hold"), "");
    const killed = callAt(host, "killed");
    await until(() => existsSync(host.at("held")), "the publisher is at its first write");
    killed.kill();
    await isKilled(killed);
    const [first] = publishersOf(host);
    assert.equal(first.exit, undefined, "it goes on");
    const deadFolder = readdirSync(host.at("working")).find((name) => name.startsWith("call-"));

    // The next call removes the dead one's files, and its own publisher meets the first one's Checkpoint.
    const next = await callAt(host, "next", { minutes: 15 }).ended;
    assert.deepEqual([next.exit, next.errors], [3, ""]);
    assert.match(next.lines.join(), /^security publish: (?:in-progress|pending)[a-z -]* \w{8}$/);
    assert.ok(!existsSync(host.at("working", deadFolder)));
    assert.deepEqual(json(host.at("working", `${NAME}.json`)).calls, 2);
    assert.equal(publishersOf(host).find(({ pid }) => pid === first.pid).exit, undefined);

    writeFileSync(host.at("go"), "");
    await publishersEnded(host);
    assert.ok(!existsSync(host.at("working", deadFolder)), "it does not make its folder again");
    await ends(callAt(host, "last", { minutes: 45 }));
    assertDelivered(host, githubOf, { unended: 1 });
    assert.equal(publishersOf(host).length, 3);
    assert.equal(tokensOf(host).length, 3);
    assert.ok(!deskOf(host).some(({ revoked }) => revoked === tokensOf(host)[0]));
  });

  it("and its publisher ends while the next call runs: the same", async (t) => {
    const host = reportingHost(t);
    writeFileSync(host.at("hold"), "");
    const killed = callAt(host, "killed");
    await until(() => existsSync(host.at("held")), "the publisher is at its first write");
    killed.kill();
    await isKilled(killed);
    const next = callAt(host, "next", { minutes: 15 });
    writeFileSync(host.at("go"), "");
    await next.ended;
    await publishersEnded(host);
    await ends(callAt(host, "last", { minutes: 45 }));
    assertDelivered(host, githubOf, { unended: 1 });
  });
});

describe("a real SIGTERM to a process that runs the call", () => {
  it("lets its publisher end, keeps the delivery, and starts nothing for the next request", async (t) => {
    const host = reportingHost(t);
    let claim;
    for (let i = 3; claim === undefined; i += 1) {
      if (nameOf(`claim-${i}`) > NAME) claim = `claim-${i}`;
    }
    const other = addRequest(host, claim);
    writeFileSync(host.at("hold"), "");
    const stopped = callAt(host, "stopped");
    await until(() => existsSync(host.at("held")), "the publisher is at its first write");
    stopped.kill("SIGTERM");
    await until(() => existsSync(host.at("stopped.SIGTERM")), "the signal is there");
    assert.equal(publishersOf(host)[0].exit, undefined, "the publisher goes on");
    writeFileSync(host.at("go"), "");
    await ends(stopped, 3);
    assert.ok(!existsSync(host.at("working", `${other}.json`)), "the other one is not counted");
    assertDelivered(host, githubOf);
    assert.equal(publishersOf(host).length, 1);

    rmSync(host.at("spool", other), { recursive: true });
    await ends(callAt(host, "after", { minutes: 15 }));
    assertDelivered(host, githubOf);
  });
});
