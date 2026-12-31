// The package check of `security publish-local`: one before a secret is read, one
// after the publisher has ended, and the two notes that say how it went.
// Integration: it writes made-up computers to the temporary folder, over a
// made-up package tool and stand-ins for GitHub and the publisher.

import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { startLocalPublisher } from "../cli/src/exec.mjs";
import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { resultFits, TOOL_REASONS } from "../cli/src/host-check.mjs";
import { BUILD_STAGE } from "../cli/src/security/eligibility.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { passed, refused, resultOf } from "./host-check-fixtures.mjs";
import {
  addRequest,
  call,
  callProcess,
  checked,
  endProcess,
  PENDING,
  json,
  makeHost,
  MINUTE,
  nameOf,
  noteOf,
  NOW,
  putNote,
  putReceipt,
  receiptOf,
  recorded,
  tokensOf,
  toolOf,
  until,
} from "./local-publisher-fixtures.mjs";

const CHILD = fileURLToPath(new URL("local-publisher-child.mjs", import.meta.url));
const NAME = nameOf("claim-1");
const SHORT = NAME.slice(0, 8);
const OURS = (text) => `security publish-local: ${text} ${SHORT}`;
const ANSWERED = (text) => `security publish: ${text} ${SHORT}`;
const REFUSED_PACKAGE = "security publish-local: refused package";
const DELIVERED = { text: "security publish: delivered\n", exit: 0 };
const FAILS = [passed(), refused("approval-changed")];
const AFTER = ["check", "--after", resultOf().approval_sha256];
const published = (after, result = resultOf()) => ({ version: 1, result, after });
const NOTE_SCHEMA = json(new URL("../cli/local-publication-note.schema.json", import.meta.url));
const PACKAGE_SCHEMA = json(
  new URL("../cli/local-publication-package.schema.json", import.meta.url),
);

function hostWith(t, plan) {
  const host = makeHost(t);
  addRequest(host, "claim-1");
  const tool = toolOf(host, plan);
  const noteAt = host.at("working", `${NAME}.json`);
  return {
    host,
    tool,
    note: () => json(noteAt),
    noted: () => existsSync(noteAt),
    said: () => json(host.at("receipts", `${NAME}.package`)),
    receipts: () => readdirSync(host.at("receipts")).sort(),
  };
}

/** A publisher that delivers and writes the request's receipt; `during` runs first. */
const delivers =
  (during = () => {}) =>
  (given) => {
    during(given);
    writeFileSync(given.receipt, JSON.stringify(receiptOf("claim-1")), { mode: 0o600 });
    return DELIVERED;
  };

const ALL = [NAME, `${NAME}.done`, `${NAME}.package`];
/** Which of the two secret files a call opened. */
const secretsIn = (calls) => calls.filter((one) => /^openSync (app-key|identities)$/.test(one));

describe("a delivery with a package that stays good", () => {
  it("is checked before and after, and both notes say what was checked", async (t) => {
    const h = hostWith(t);
    let during;
    const got = await call(h.host, { deliver: delivers(() => (during = h.note())) });
    assert.deepEqual([got.exit, got.lines], [0, [ANSWERED("delivered")]]);
    assert.deepEqual(during, noteOf({ calls: 1, last: NOW, package: checked("open") }));
    assert.deepEqual(problems(NOTE_SCHEMA, during), []);
    assert.deepEqual(
      h.tool.calls().map(({ args }) => args),
      [["check"], AFTER],
    );
    assert.deepEqual(h.receipts(), ALL);
    assert.deepEqual(h.said(), published("passed"));
    assert.deepEqual(problems(PACKAGE_SCHEMA, h.said()), []);
    assert.ok(resultFits(h.said().result));
    assert.equal(h.noted(), false);
    for (const canary of h.host.canaries) {
      assert.ok(!JSON.stringify([h.said(), during, h.tool.calls()]).includes(canary));
    }
  });

  it("prints no secret and no path on any way", async (t) => {
    const lines = [];
    for (const [plan, over] of [
      [undefined, { deliver: delivers() }],
      [FAILS, { deliver: delivers() }],
      [[refused("manifest", "/made/up")], {}],
    ]) {
      const h = hostWith(t, plan);
      lines.push(...(await call(h.host, over)).lines);
      for (const canary of h.host.canaries) assert.ok(!lines.join().includes(canary));
    }
    assert.equal(lines.length, 3);
    assert.ok(!lines.join().includes("/"));
  });

  it("is dormant at the build's stage before any check", async (t) => {
    const h = hostWith(t);
    const got = await call(h.host, { stage: BUILD_STAGE });
    assert.deepEqual([got.exit, got.lines], [1, ["security publish-local: refused dormant"]]);
    assert.deepEqual(h.tool.calls(), []);
  });

  it("asks no tool while there is no request to try", async (t) => {
    const h = hostWith(t);
    putNote(h.host, NAME, noteOf({ waiting: true, package: checked() }));
    assert.equal((await call(h.host)).exit, 3);
    rmSync(h.host.at("spool", NAME), { recursive: true });
    assert.equal((await call(h.host)).exit, 0);
    assert.deepEqual(h.tool.calls(), []);
  });
});

describe("a check that fails before a secret is read", () => {
  const STOPS = [
    ...TOOL_REASONS.map((reason) => [reason, { plan: [refused(reason, "/made/up")] }]),
    ["an answer that is none", { plan: [{ stdout: "made up\n" }] }],
    ["another package's root", { plan: [passed({ package_root: "/made/up" })] }],
    ["a result for a Consumer", { plan: [passed({ consumer_commit: "5".repeat(40) })] }],
    ["a command that the tool did not start", { env: { [STARTER_VAR]: "1" } }],
  ];
  for (const [what, { plan, env }] of STOPS) {
    it(`for ${what}: refused package, with nothing read, counted or set to wait`, async (t) => {
      const h = hostWith(t, plan);
      addRequest(h.host, "claim-2");
      const { answer, calls } = await recorded(h.host.root, () => call(h.host, { env }));
      assert.deepEqual([answer.exit, answer.lines], [1, [REFUSED_PACKAGE]]);
      assert.deepEqual(secretsIn(calls), []);
      assert.deepEqual([answer.tried, tokensOf(h.host)], [[], []]);
      assert.deepEqual(readdirSync(h.host.at("working")), []);
      assert.deepEqual(h.receipts(), []);
      assert.equal(h.tool.calls().length, env ? 0 : 1);
    });
  }

  it("for a person's --request: nothing is counted and no secret is read", async (t) => {
    const h = hostWith(t, [refused("package")]);
    // A waiting request with its five calls, which only such a call still tries.
    const before = noteOf({ calls: 5, last: 1, waiting: true, package: checked() });
    putNote(h.host, NAME, before);
    const { answer, calls } = await recorded(h.host.root, () => call(h.host, { request: NAME }));
    assert.deepEqual([answer.exit, answer.lines], [1, [REFUSED_PACKAGE]]);
    assert.deepEqual(secretsIn(calls), []);
    assert.deepEqual([answer.tried, tokensOf(h.host)], [[], []]);
    assert.deepEqual(h.note(), before);
    assert.deepEqual(h.receipts(), []);
    assert.equal(h.tool.calls().length, 1);
  });

  it("counts nothing when a stop comes during it, and the request stays open", async (t) => {
    const h = hostWith(t, [{ ...passed(), delay: 1000 }]);
    const stopping = new AbortController();
    const running = recorded(h.host.root, () => call(h.host, { signal: stopping.signal }));
    await until(() => h.tool.calls().length === 1, "the check");
    stopping.abort();
    const { answer, calls } = await running;
    assert.deepEqual([answer.exit, answer.lines, answer.tried], [3, [], []]);
    assert.deepEqual(secretsIn(calls), []);
    assert.equal(h.noted(), false);
    assert.equal(h.tool.calls().length, 1);
  });
});

describe("the private note's package, over all calls so far", () => {
  const OTHER = { archive: "9".repeat(64), after: "passed" };
  const BEGINS = [
    ["no call yet", null, "open"],
    ["passed calls with the same archive", checked("passed"), "open"],
    ["passed calls with another archive", OTHER, "missing"],
    ["a call that never ended", checked("open"), "missing"],
    ["a missing check", checked("missing"), "missing"],
    ["a failed check", checked("failed"), "failed"],
  ];
  for (const [what, before, during] of BEGINS) {
    it(`after ${what}, a new call begins with "${during}"`, async (t) => {
      const h = hostWith(t);
      putNote(h.host, NAME, noteOf({ package: before }));
      let seen;
      await call(h.host, { deliver: () => void (seen = h.note().package) });
      assert.deepEqual(seen, checked(during));
    });
  }

  const ENDS = [
    ["open", checked("passed"), undefined, "passed"],
    ["open", checked("passed"), FAILS, "failed"],
    ["missing", checked("missing"), undefined, "missing"],
    ["missing", checked("missing"), FAILS, "failed"],
    ["failed", checked("failed"), undefined, "failed"],
  ];
  for (const [during, before, plan, end] of ENDS) {
    const check = plan ? "fails" : "passes";
    it(`"${during}" ends as "${end}" when the check after use ${check}`, async (t) => {
      const h = hostWith(t, plan);
      putNote(h.host, NAME, noteOf({ package: before }));
      await call(h.host);
      assert.deepEqual(h.note().package, checked(end));
    });
  }

  for (const [what, note] of [
    ["in the old form", { version: 1, calls: 1, last: 1, waiting: false }],
    ["that cannot be read", "{"],
    ["with another word", noteOf({ package: checked("ok") })],
  ]) {
    it(`of a note ${what} is missing, and the request waits for a person`, async (t) => {
      const h = hostWith(t);
      putNote(h.host, NAME, note);
      assert.deepEqual((await call(h.host)).lines, [OURS("waiting")]);
      assert.deepEqual(h.tool.calls(), []);
      await call(h.host, { request: NAME, deliver: delivers() });
      assert.deepEqual(h.said(), published("missing"));
    });
  }

  it("says missing after a passed call, a killed one and a passed one", async (t) => {
    const h = hostWith(t);
    assert.equal((await call(h.host)).exit, 3);
    assert.deepEqual(h.note().package, checked("passed"));
    const killed = callProcess(h.host, "killed", { stops: ["deliver-1"], now: NOW + 15 * MINUTE });
    await killed.reached("deliver-1");
    killed.kill();
    await killed.ended;
    assert.deepEqual(h.note().package, checked("open"));
    await call(h.host, { now: () => NOW + 30 * MINUTE, deliver: delivers() });
    assert.deepEqual(h.said(), published("missing"));
  });

  it("never publishes passed after a pending call, once the delivering one's check fails", async (t) => {
    const h = hostWith(t, [passed(), passed(), passed(), refused("clone")]);
    assert.equal((await call(h.host)).exit, 3);
    assert.equal(existsSync(h.host.at("receipts", `${NAME}.package`)), false);
    const got = await call(h.host, { now: () => NOW + 15 * MINUTE, deliver: delivers() });
    assert.deepEqual([got.exit, got.lines], [1, [OURS("package")]]);
    assert.deepEqual(h.said(), published("failed"));
    assert.deepEqual(h.receipts(), ALL);
    assert.equal(h.noted(), false);
  });
});

describe("a check that fails after the use", () => {
  const throws = () => {
    throw new Error("made up");
  };
  /** Each way out of a counted call, and whether the request then waits. */
  const WAYS = {
    "a pending answer": [{}, false],
    "a refusal": [
      { deliver: () => ({ text: "security publish: refused changed\n", exit: 1 }) },
      true,
    ],
    "a publisher that says nothing": [{ deliver: () => ({ text: "", exit: 0 }) }, false],
    "a publisher that cannot be started": [{ start: throws }, false],
    "no token": [{ behave: () => new Response(null, { status: 500 }) }, false],
    "an invalid request": [{ damaged: true }, true],
  };
  for (const [what, [{ damaged, ...over }, waits]] of Object.entries(WAYS)) {
    it(`on the way out by ${what}: one line, exit 1, and no further request`, async (t) => {
      const h = hostWith(t, FAILS);
      const [first, second] = [NAME, nameOf("claim-2")].sort();
      addRequest(h.host, "claim-2");
      if (damaged) rmSync(h.host.at("spool", first, "facts.json"));
      const got = await call(h.host, over);
      assert.deepEqual(
        [got.exit, got.lines],
        [1, [`security publish-local: package ${first.slice(0, 8)}`]],
      );
      assert.deepEqual(
        h.tool.calls().map(({ args }) => args),
        [["check"], AFTER],
      );
      const note = json(h.host.at("working", `${first}.json`));
      assert.deepEqual([note.calls, note.waiting, note.package], [1, waits, checked("failed")]);
      assert.equal(existsSync(h.host.at("working", `${second}.json`)), false);
      assert.deepEqual(h.receipts(), []);
    });
  }

  it("is made after a publisher that was cut off", { timeout: 30_000 }, async (t) => {
    const h = hostWith(t, FAILS);
    writeFileSync(
      h.host.at("script.json"),
      JSON.stringify({ text: "security publish: pending\n", helper: "and stay" }),
    );
    const started = [];
    h.host.atEnd(async () => {
      for (const identity of started) await endProcess(identity);
    });
    const got = await call(h.host, {
      limit: 1500,
      start(given) {
        const child = startLocalPublisher(given, CHILD);
        started.push(identityOf(child.pid));
        return child;
      },
    });
    assert.deepEqual([got.exit, got.lines], [1, [OURS("package")]]);
    assert.equal(h.tool.calls().length, 2);
    assert.deepEqual(h.note().package, checked("failed"));
  });

  it("is made after a stop that came while the publisher ran", async (t) => {
    const h = hostWith(t, FAILS);
    addRequest(h.host, "claim-2");
    const stopping = new AbortController();
    const got = await call(h.host, { signal: stopping.signal, deliver: () => stopping.abort() });
    assert.equal(got.exit, 1);
    assert.equal(got.tried.length, 1);
    assert.equal(h.tool.calls().length, 2);
  });

  it("before the second request ends the call, and the first stays as it was", async (t) => {
    const h = hostWith(t, [passed(), passed(), refused("clone")]);
    addRequest(h.host, "claim-2");
    const got = await call(h.host);
    assert.deepEqual([got.exit, got.lines.at(-1), got.tried.length], [1, REFUSED_PACKAGE, 1]);
    assert.equal(readdirSync(h.host.at("working")).length, 1);
  });

  it("keeps the delivery, which is never made again", async (t) => {
    const h = hostWith(t, FAILS);
    const got = await call(h.host, { deliver: delivers() });
    assert.deepEqual([got.exit, got.lines], [1, [OURS("package")]]);
    assert.deepEqual(h.receipts(), ALL);
    assert.deepEqual(h.said(), published("failed"));
    const next = await call(h.host, { now: () => NOW + 15 * MINUTE });
    assert.deepEqual([next.exit, next.tried], [0, []]);
    assert.deepEqual(h.said(), published("failed"));
  });
});

describe("a result of the check after use that cannot be written", () => {
  for (const [what, plan, exit, line] of [
    ["a passed check", undefined, 3, "no-answer"],
    ["a failed check", FAILS, 1, "package"],
  ]) {
    it(`with ${what}: no published note and no done, also for a delivery`, async (t) => {
      const h = hostWith(t, plan);
      const working = h.host.at("working");
      let got;
      try {
        got = await call(h.host, { deliver: delivers(() => chmodSync(working, 0o500)) });
      } finally {
        chmodSync(working, 0o700);
      }
      // The lock could not be removed either; the next call is another process.
      rmSync(join(working, "lock"), { force: true });
      assert.deepEqual([got.exit, got.lines], [exit, [OURS(line)]]);
      assert.deepEqual(h.receipts(), [NAME]);
      assert.deepEqual(h.note().package, checked("open"));
      toolOf(h.host);
      const next = await call(h.host, { now: () => NOW + 15 * MINUTE });
      assert.equal(next.exit, 0);
      assert.deepEqual(h.said(), published("missing", null));
    });
  }

  for (const [what, answer] of [
    ["a pending", PENDING],
    ["a refused", { text: "security publish: refused changed\n", exit: 1 }],
  ]) {
    it(`after ${what} publisher: no-answer and exit 3`, async (t) => {
      const h = hostWith(t);
      const working = h.host.at("working");
      let got;
      try {
        got = await call(h.host, { deliver: () => (chmodSync(working, 0o500), answer) });
      } finally {
        chmodSync(working, 0o700);
      }
      assert.deepEqual([got.exit, got.lines], [3, [OURS("no-answer")]]);
      assert.deepEqual(h.receipts(), []);
      assert.deepEqual(h.note().package, checked("open"));
    });
  }
});

describe("a delivery that cannot be finished", () => {
  it("leaves the request to wait after its fifth call", async (t) => {
    const h = hostWith(t);
    putNote(h.host, NAME, noteOf({ calls: 4, last: 1, package: checked() }));
    const look = { [h.host.at("receipts", `.${NAME}.done`)]: { mode: 0o100600 } };
    const got = await call(h.host, { look, deliver: delivers() });
    assert.deepEqual([got.exit, got.lines], [3, [OURS("no-answer")]]);
    assert.deepEqual([h.note().calls, h.note().waiting], [5, true]);
    assert.deepEqual(h.said(), published("passed"));
  });
});

describe("a call that lost its lock", () => {
  it("says package when its check fails, then ends as busy, and writes no note", async (t) => {
    const h = hostWith(t, FAILS);
    const got = await call(h.host, {
      deliver: delivers(() => rmSync(h.host.at("working", "lock"))),
    });
    assert.deepEqual(
      [got.exit, got.lines],
      [1, [OURS("package"), "security publish-local: refused busy"]],
    );
    assert.deepEqual(h.note().package, checked("open"));
    assert.deepEqual(h.receipts(), [NAME]);
  });

  it("makes the check, writes no note and ends as busy", async (t) => {
    const h = hostWith(t);
    const got = await call(h.host, {
      deliver: delivers(() => rmSync(h.host.at("working", "lock"))),
    });
    assert.equal(got.exit, 1);
    assert.equal(got.lines.at(-1), "security publish-local: refused busy");
    assert.equal(h.tool.calls().length, 2);
    assert.deepEqual(h.note().package, checked("open"));
    assert.deepEqual(h.receipts(), [NAME]);
  });
});

describe("a receipt and `done` whose request left the spool", () => {
  for (const [what, asked] of [
    ["at a call for all requests", false],
    ["asked for by name", true],
  ]) {
    it(`gets its note that says missing ${what}`, async (t) => {
      const h = hostWith(t);
      putReceipt(h.host, NAME, receiptOf("claim-1"));
      putReceipt(h.host, `${NAME}.done`, "");
      putNote(h.host, NAME, noteOf({ calls: 1, last: NOW, package: checked("open") }));
      rmSync(h.host.at("spool", NAME), { recursive: true });
      const got = await call(h.host, asked ? { request: NAME } : {});
      assert.deepEqual([got.exit, got.lines], [0, []]);
      assert.deepEqual(h.said(), published("missing", null));
      assert.equal(h.noted(), false);
      assert.deepEqual(h.tool.calls(), []);
    });
  }
});

describe("a receipt without a note on its package", () => {
  for (const [what, done] of [
    ["without done", false],
    ["with done there already", true],
  ]) {
    it(`${what} gets one that says missing, with no check and no secret`, async (t) => {
      const h = hostWith(t);
      putReceipt(h.host, NAME, receiptOf("claim-1"));
      if (done) putReceipt(h.host, `${NAME}.done`, "");
      putReceipt(h.host, `.${NAME}.package`, "half");
      putNote(h.host, NAME, noteOf({ calls: 1, last: NOW, package: checked("passed") }));
      const { answer, calls } = await recorded(h.host.root, () => call(h.host));
      assert.equal(answer.exit, 0);
      assert.deepEqual(h.said(), published("missing", null));
      assert.deepEqual(h.receipts(), ALL);
      assert.equal(h.noted(), false);
      assert.deepEqual([secretsIn(calls), h.tool.calls()], [[], []]);
      const before = readFileSync(h.host.at("receipts", `${NAME}.package`));
      await call(h.host);
      assert.ok(before.equals(readFileSync(h.host.at("receipts", `${NAME}.package`))));
      assert.ok(!existsSync(join(h.host.at("receipts"), `.${NAME}.package`)));
    });
  }
});
