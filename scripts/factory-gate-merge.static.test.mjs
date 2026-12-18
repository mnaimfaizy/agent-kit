// The merge gate in `on` (#513, ADR 0041): the trip and how it is left, the gate
// comment once the merge job has merged, the trip's reads over a fake tracker,
// the sweep shell dispatching the merge, and that the bar the gate checks is the
// one `factory report --gate` prints. Nothing reaches GitHub.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { gateOf } from "../cli/src/factory/report/facts.mjs";
import { buildReport } from "../cli/src/factory/report/build.mjs";
import {
  GATE_TIERS,
  gateSection,
  latestTripOf,
  shadowBarOf,
} from "../cli/src/factory/report/gate-section.mjs";
import { gateDecisions } from "../cli/src/factory/report/facts.mjs";
import {
  parseGateComment,
  renderGateComment,
  renderMergedComment,
} from "../cli/src/factory/gate/comment.mjs";
import { gateMode } from "../cli/src/factory/gate/gate-core.mjs";
import { attachTrip } from "../cli/src/factory/gate/trip-reads.mjs";
import { parseTripComment, renderTripComment, tripState } from "../cli/src/factory/gate/trip.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { kitBody } from "./fixtures/factory/gate/kit-body.mjs";

const BOT = "github-actions[bot]";
const isEngine = (l) => String(l).replace(/\[bot\]$/, "") === "github-actions";
const H = "a".repeat(40);
const NOW = Date.parse("2026-12-03T00:00:00Z");
const AT = "2026-11-14T00:00:00Z";
const marker = (state, at = AT) => `<!-- factory:trip v=1 at=${at} state=${state} -->\nText.\n`;
const control = (...c) => c.map((x, i) => ({ id: 100 + i, author: BOT, ...x }));

const reportFixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/factory/report/gate-trip-and-tier-only-hold.json", import.meta.url),
    "utf8",
  ),
);
const sweepFixture = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/factory/sweep/gate-on-with-no-trip-dispatches-the-merge.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("on acts as shadow while the trip stands, is unread, or is cleared without the bar", () => {
  assert.deepEqual(gateMode("off", undefined), { mode: "off", why: null });
  assert.deepEqual(gateMode("shadow", { state: "tripped" }), { mode: "shadow", why: null });
  assert.equal(gateMode("on", { state: "none" }).mode, "on");
  assert.equal(gateMode("on", { state: "tripped" }).mode, "shadow");
  assert.equal(gateMode("on", { state: "cleared", barMet: false }).mode, "shadow");
  assert.equal(gateMode("on", { state: "cleared", barMet: null }).mode, "shadow");
  assert.equal(gateMode("on", { state: "cleared", barMet: true }).mode, "on");
  assert.equal(gateMode("on", { state: "unreadable" }).mode, "shadow");
  assert.equal(gateMode("on", { state: "surprise" }).mode, "shadow");
  assert.equal(gateMode("on", undefined).mode, "shadow");
});

test("the trip marker reads back, and a forged shape reads as none", () => {
  const body = renderTripComment({ atIso: AT, pull: 10 });
  assert.deepEqual(parseTripComment(body), { at: Date.parse(AT), atIso: AT, state: "tripped" });
  assert.match(body, /pull request #10,/);
  assert.match(body, /change `state=tripped` to `state=cleared`/);
  assert.equal(parseTripComment(marker("cleared")).state, "cleared");
  assert.equal(parseTripComment(marker("nonsense")), null);
  assert.equal(parseTripComment("<!-- factory:trip v=2 at=x state=tripped -->"), null);
  assert.equal(parseTripComment(`quoted: <!-- factory:trip v=1 at=${AT} state=tripped -->`), null);
});

const state = (o) =>
  tripState({
    evidenceAt: null,
    comments: [],
    writers: ["maintainer"],
    isEngine,
    barMet: null,
    ...o,
  });

test("no evidence and no marker is no trip", () => {
  assert.deepEqual(state({}), { state: "none", at: null });
});

test("a revert or regression with no marker trips the gate and asks for its marker", () => {
  const at = Date.parse(AT);
  assert.deepEqual(state({ evidenceAt: at }), { state: "tripped", at, write: true });
});

test("a newer revert than the newest marker trips again, even over a cleared one", () => {
  const at = Date.parse("2026-11-20T00:00:00Z");
  const comments = control({ body: marker("cleared"), editor: "maintainer" });
  assert.deepEqual(state({ evidenceAt: at, comments }), { state: "tripped", at, write: true });
});

test("a marker that says tripped keeps the trip", () => {
  const comments = control({ body: marker("tripped") });
  assert.deepEqual(state({ evidenceAt: Date.parse(AT), comments }), {
    state: "tripped",
    at: Date.parse(AT),
  });
});

test("the marker cleared by a person with write access, without the bar, is cleared and not met", () => {
  const comments = control({ body: marker("cleared"), editor: "maintainer" });
  const got = state({ evidenceAt: Date.parse(AT), comments, barMet: false });
  assert.deepEqual(got, { state: "cleared", at: Date.parse(AT), barMet: false });
  assert.equal(gateMode("on", got).mode, "shadow");
});

test("the marker cleared by a person with write access, with the bar met, leaves the trip", () => {
  const comments = control({ body: marker("cleared"), editor: "maintainer" });
  const got = state({ evidenceAt: Date.parse(AT), comments, barMet: true });
  assert.deepEqual(got, { state: "cleared", at: Date.parse(AT), barMet: true });
  assert.equal(gateMode("on", got).mode, "on");
});

test("a clearing by the engine, by a stranger, or by nobody who can be found does not count", () => {
  const at = Date.parse(AT);
  for (const editor of [BOT, "stranger", null, undefined]) {
    const comments = control({ body: marker("cleared"), editor });
    const got = state({ evidenceAt: at, comments, barMet: true });
    assert.equal(got.state, "tripped", String(editor));
  }
  const comments = control({ body: marker("cleared"), editor: "maintainer" });
  assert.equal(state({ evidenceAt: at, comments, writers: null, barMet: true }).state, "tripped");
});

test("a marker nobody but the engine wrote counts: a stranger's forged marker is ignored", () => {
  const forged = [{ id: 1, author: "stranger", body: marker("cleared"), editor: "stranger" }];
  assert.deepEqual(state({ comments: forged }), { state: "none", at: null });
  const at = Date.parse(AT);
  assert.equal(state({ evidenceAt: at, comments: forged }).write, true);
});

test("a trip that could not be read is unreadable, never none", () => {
  assert.equal(state({ evidenceAt: undefined }).state, "unreadable");
  assert.equal(state({ comments: null }).state, "unreadable");
  assert.equal(state({ comments: undefined }).state, "unreadable");
});

test("the gate comment becomes `merged at <sha>`, keeping the marker and the tier the report reads", () => {
  const decision = { decision: "merge", head: H, tier: "low", tierReasons: [], mode: "on" };
  const before = renderGateComment({ mode: "on", decision, head: H });
  assert.match(before, /the merge job merges that exact head/);
  assert.equal(/\bmerged at `/.test(before), false, "a pending merge is not yet a merge");
  const after = renderMergedComment(before, H);
  assert.match(after, /merged at `a{40}` by the merge gate/);
  assert.deepEqual(parseGateComment(after), parseGateComment(before));
  assert.equal(renderMergedComment(after, H), after, "recording twice changes nothing");
  assert.equal(renderMergedComment(before, "b".repeat(40)), null, "another head is not this merge");
  assert.equal(renderMergedComment("a person's note", H), null);
  const pull = { head: H, comments: [{ author: BOT, body: after, createdAt: "x" }] };
  const read = gateOf(pull, isEngine);
  assert.equal(read.kind, "merged");
  assert.equal(read.tier, "low");
  assert.equal(read.mergedAt, H);
});

test("a pending `on` merge, a tripped shadow and a tier-only hold read as the report expects", () => {
  const tier = { tier: "low", tierReasons: [] };
  const would = renderGateComment({
    mode: "shadow",
    head: H,
    decision: { ...tier, decision: "merge", head: H, mode: "shadow", tripped: "tripped" },
  });
  assert.match(would, /^Would merge at `a{40}`\.$/m);
  assert.match(would, /The gate is tripped: it acts as shadow and merges nothing\./);
  assert.equal(gateOf({ comments: [{ author: BOT, body: would }] }, isEngine).kind, "would-merge");
  const held = renderGateComment({
    mode: "on",
    head: H,
    decision: {
      tier: "medium",
      tierReasons: [],
      decision: "hold",
      head: H,
      reasons: ["tier medium"],
      tierOnly: true,
      mode: "on",
    },
  });
  assert.match(held, /^Held: tier medium only \(would merge at `a{40}`\)\.$/m);
  const got = gateOf({ comments: [{ author: BOT, body: held }] }, isEngine);
  assert.equal(got.kind, "tier-only-hold");
  assert.equal(got.tierOnly, "medium");
});

// ---- the trip's reads, over a fake tracker ------------------------------------------------------

function fakeControl({ comments = [], number = 3, writers = ["maintainer"], fail = null } = {}) {
  const calls = [];
  return {
    calls,
    readControl() {
      calls.push("readControl");
      if (fail === "control") throw new Error("control refused");
      return number === null ? null : { number, comments: structuredClone(comments) };
    },
    readWriters(logins) {
      calls.push(`readWriters ${logins.join(",")}`);
      if (fail === "writers") throw new Error("writers refused");
      return logins.filter((l) => writers.includes(l));
    },
  };
}
const evidence = (issues = reportFixture.read.issues) => ({ issues });
const attach = (tracker, opts = {}) => {
  const read = {};
  const logs = [];
  attachTrip(read, {
    tracker,
    engine: { identity: BOT },
    readEvidence: opts.readEvidence ?? (() => evidence()),
    autoTiers: opts.autoTiers ?? ["low"],
    now: NOW,
    log: (l) => logs.push(l),
  });
  return { trip: read.trip, logs };
};

test("evidence of a revert or regression with no marker writes the marker on the control issue", () => {
  const { trip } = attach(fakeControl());
  assert.equal(trip.state, "tripped");
  assert.equal(trip.write, true);
  assert.equal(trip.controlIssue, 3);
  assert.equal(parseTripComment(trip.body).atIso, "2026-11-14T00:00:00Z");
  assert.match(trip.body, /pull request #110,/);
});

test("with no evidence and no marker the gate is not tripped, and nothing is written", () => {
  const { trip } = attach(fakeControl(), { readEvidence: () => evidence([]) });
  assert.equal(trip.state, "none");
  assert.equal(trip.write, false);
});

test("a marker a person cleared leaves the trip only when the bar is met since the trip", () => {
  const comments = [{ id: 7, author: BOT, editor: "maintainer", body: marker("cleared") }];
  const unmet = attach(fakeControl({ comments }));
  assert.equal(unmet.trip.state, "cleared");
  assert.equal(unmet.trip.barMet, false, "the fixture has one decision since the trip, not 20");
  assert.equal(gateMode("on", unmet.trip).mode, "shadow");
});

test("the bar is read from the marker's own trip time even when the evidence has aged out", () => {
  const comments = [{ id: 7, author: BOT, editor: "maintainer", body: marker("cleared") }];
  const none = attach(fakeControl({ comments }), { readEvidence: () => evidence([]) });
  assert.equal(none.trip.state, "cleared");
  assert.equal(none.trip.barMet, false);
});

test("a `high` in auto_tiers never makes the bar unreachable: it is not a tier the gate merges", () => {
  const comments = [{ id: 7, author: BOT, editor: "maintainer", body: marker("cleared") }];
  const { trip } = attach(fakeControl({ comments }), { autoTiers: ["low", "high"] });
  assert.equal(trip.state, "cleared");
  assert.equal(trip.barMet, false, "judged on low alone: the fixture's low bar is not met");
  const only = attach(fakeControl({ comments }), { autoTiers: ["high"] });
  assert.equal(only.trip.barMet, false, "no tier the gate merges is no bar met");
});

test("a person without write access who edits the marker does not clear it", () => {
  const comments = [{ id: 7, author: BOT, editor: "stranger", body: marker("cleared") }];
  const { trip } = attach(fakeControl({ comments }));
  assert.equal(trip.state, "tripped");
});

test("a read that fails leaves the trip unreadable, so the gate acts as shadow", () => {
  for (const fail of ["control", "writers"]) {
    const comments = [{ id: 7, author: BOT, editor: "maintainer", body: marker("cleared") }];
    const { trip, logs } = attach(fakeControl({ comments, fail }));
    assert.notEqual(gateMode("on", trip).mode, "on", fail);
    assert.ok(logs.length >= 1, fail);
  }
  const bad = attach(fakeControl(), {
    readEvidence: () => {
      throw new Error("tracker read failed");
    },
  });
  assert.equal(bad.trip.state, "unreadable");
  assert.match(bad.logs[0], /tracker read failed/);
});

test("evidence with no control issue is a trip that cannot be written down", () => {
  const { trip } = attach(fakeControl({ number: null }));
  assert.equal(trip.state, "tripped");
  assert.equal(trip.controlIssue, null);
  assert.match(trip.why, /no Factory control issue/);
});

// ---- the shared bar -----------------------------------------------------------------------------

test("the bar the gate checks is the one `factory report --gate` prints", () => {
  const read = reportFixture.read;
  const ctx = { isEngine };
  const days = reportFixture.days;
  const now = Date.parse(reportFixture.now);
  const printed = buildReport(read, { repo: "o/r", identity: BOT, now, days, gate: true }).gate;
  const checked = shadowBarOf(read.issues, ctx, { now, days }).section;
  assert.deepEqual(checked, printed);
  // The one function both reach is `gateSection`, over the same decisions.
  const terminal = read.issues.filter((i) => i.state === "CLOSED");
  const direct = gateSection(
    terminal.flatMap((i) => gateDecisions(i, ctx)),
    { now },
  );
  assert.deepEqual(direct, printed);
  assert.deepEqual(Object.keys(printed.tiers), [...GATE_TIERS]);
});

test("a remembered trip resets the bar even when the evidence holds no trip of its own", () => {
  const read = reportFixture.read;
  const now = Date.parse(reportFixture.now);
  const noTrip = read.issues.filter((i) => i.number !== 10);
  const open = shadowBarOf(noTrip, { isEngine }, { now, days: 30 }).section;
  assert.equal(open.latest_trip, null);
  const since = shadowBarOf(
    noTrip,
    { isEngine },
    { now, days: 30, tripAt: Date.parse(AT) },
  ).section;
  assert.equal(since.latest_trip, "2026-11-14T00:00:00Z");
  assert.ok(since.tiers.low.confirmed < open.tiers.low.confirmed);
  const trip = shadowBarOf(read.issues, { isEngine }, { now, days: 30 }).trip;
  assert.deepEqual(trip, { at: Date.parse(AT), pull: trip.pull });
  assert.equal(latestTripOf([]), null);
});

// ---- the sweep shell in `on` --------------------------------------------------------------------

function shellTracker({ comments = [], number = 3, writers = ["maintainer"] } = {}) {
  const calls = [];
  const issue = structuredClone(sweepFixture.read.issues[0]);
  const gate = sweepFixture.read.gate.byIssue["7"];
  const stored = [];
  return {
    calls,
    stored,
    readState: () => ({ issues: [structuredClone(issue)], truncated: [] }),
    readHeadStatuses: () => structuredClone(sweepFixture.read.statuses),
    readPull: () => ({
      ...structuredClone(gate.pull),
      draft: false,
      body: kitBody({ head: gate.pull.head }),
    }),
    readComments: () => structuredClone(stored),
    readFile: () => gate.rulesText,
    readCompare: () => ({ aheadBy: 1, behindBy: 0, files: [] }),
    readRequiredContexts: () => gate.required,
    readChecks: (expr) => ({ state: "success", contexts: gate.headChecks, expr }),
    readControl: () => (number === null ? null : { number, comments: structuredClone(comments) }),
    readWriters: (logins) => logins.filter((l) => writers.includes(l)),
    postComment(n, body) {
      calls.push(["postComment", n]);
      stored.push({ id: 900 + calls.length, author: BOT, body });
      return { id: 900 + calls.length };
    },
    editComment(id) {
      calls.push(["editComment", id]);
    },
    setState(...a) {
      calls.push(["setState", ...a]);
    },
  };
}
function engineSpy() {
  const merges = [];
  return {
    name: "workflow",
    identity: BOT,
    merges,
    startMerge: (m) => merges.push(m),
    startStage() {},
    cancelStage() {},
  };
}
const sweepOn = (tracker, engine, extra = {}) =>
  runSweep({
    tracker,
    engine,
    config: { merge: { mode: "on", auto_tiers: ["low"], method: "squash", ...extra.merge } },
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
    readTripEvidence: extra.readTripEvidence ?? (() => evidence([])),
    log: () => {},
  });

test("in `on`, a task whose every fact holds is dispatched to the merge job at its exact head", () => {
  const engine = engineSpy();
  const { results } = sweepOn(shellTracker(), engine);
  assert.ok(
    results.every((r) => r.status === "done"),
    JSON.stringify(results),
  );
  assert.deepEqual(engine.merges, [
    { type: "merge", issue: 7, pull: 9, head: H, method: "squash" },
  ]);
});

test("the configured merge method is the one dispatched", () => {
  const engine = engineSpy();
  sweepOn(shellTracker(), engine, { merge: { method: "rebase" } });
  assert.equal(engine.merges[0].method, "rebase");
});

test("in `on`, a revert of the gate's own merge writes the trip marker and merges nothing", () => {
  const engine = engineSpy();
  const tracker = shellTracker();
  sweepOn(tracker, engine, { readTripEvidence: () => evidence() });
  assert.deepEqual(engine.merges, []);
  const posted = tracker.calls.filter((c) => c[0] === "postComment");
  assert.deepEqual(
    posted.map((c) => c[1]),
    [3, 9],
    "the marker on the control issue, then the gate comment on the pull request",
  );
  assert.equal(parseTripComment(tracker.stored[0].body).state, "tripped");
  assert.match(tracker.stored[1].body, /Would merge at/);
});

test("a standing trip merges nothing and writes no second marker", () => {
  const engine = engineSpy();
  const comments = [{ id: 7, author: BOT, editor: null, body: marker("tripped") }];
  const tracker = shellTracker({ comments });
  sweepOn(tracker, engine, { readTripEvidence: () => evidence() });
  assert.deepEqual(engine.merges, []);
  assert.equal(
    tracker.calls.some((c) => c[0] === "postComment" && c[1] === 3),
    false,
  );
});

test("a cleared marker with the bar not met merges nothing", () => {
  const engine = engineSpy();
  const comments = [{ id: 7, author: BOT, editor: "maintainer", body: marker("cleared") }];
  sweepOn(shellTracker({ comments }), engine, { readTripEvidence: () => evidence() });
  assert.deepEqual(engine.merges, []);
});

test("an unreadable trip merges nothing", () => {
  const engine = engineSpy();
  sweepOn(shellTracker(), engine, {
    readTripEvidence: () => {
      throw new Error("down");
    },
  });
  assert.deepEqual(engine.merges, []);
});

test("shadow and off read no trip and dispatch no merge", () => {
  for (const mode of ["off", "shadow"]) {
    const engine = engineSpy();
    const tracker = shellTracker();
    let reads = 0;
    runSweep({
      tracker,
      engine,
      config: { merge: { mode } },
      killSwitch: "true",
      clock: () => NOW,
      run: "1",
      nonce: () => "n",
      readTripEvidence: () => (reads++, evidence([])),
      log: () => {},
    });
    assert.equal(reads, 0, mode);
    assert.deepEqual(engine.merges, [], mode);
  }
});

test("a drained Factory dispatches no merge and reads no trip", () => {
  const engine = engineSpy();
  let reads = 0;
  runSweep({
    tracker: shellTracker(),
    engine,
    config: { merge: { mode: "on" } },
    killSwitch: "false",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
    readTripEvidence: () => (reads++, evidence([])),
    log: () => {},
  });
  assert.equal(reads, 0);
  assert.deepEqual(engine.merges, []);
});

test("a merge dispatch that fails is a failed action, not a crash", () => {
  const engine = engineSpy();
  engine.startMerge = () => {
    throw new Error("dispatch refused");
  };
  const { results } = sweepOn(shellTracker(), engine);
  const failed = results.filter((r) => r.status === "failed");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].action.type, "merge");
  assert.match(failed[0].error, /dispatch refused/);
});
