import assert from "node:assert/strict";
import { test } from "node:test";

import { createGitHub } from "../cli/src/github.mjs";
import {
  INCIDENT_LABEL,
  dueForIssue,
  emptyIncidents,
  externalSignal,
  incidentIssue,
  observe,
  openDueIssues,
  parseIncidents,
} from "../cli/src/ci-recovery/incident.mjs";
import { openRecurrenceIssue } from "../cli/src/factory/tracker/recurrence.mjs";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ev = (over = {}) => ({
  branch: "main",
  workflow: "CI",
  check: "Tests",
  sha: "a".repeat(40),
  tip: "a".repeat(40),
  runId: 1,
  conclusion: "failure",
  signature: "sig-parser",
  at: T0,
  ...over,
});
const run = (ledger, events, options) =>
  events.reduce((l, e) => observe(l, e, options).ledger, ledger);
const open = (l) => Object.values(l.incidents).filter((i) => i.status === "open");

test("two consecutive runs with one cause are one incident with both failing commits", () => {
  const l = run(emptyIncidents(), [
    ev(),
    ev({ sha: "b".repeat(40), tip: "b".repeat(40), runId: 2, at: T0 + MIN }),
  ]);
  const [i] = open(l);
  assert.equal(Object.keys(l.incidents).length, 1);
  assert.deepEqual(
    i.failures.map((f) => f.sha[0]),
    ["a", "b"],
  );
});

test("the same commit failing twice is not counted twice", () => {
  const l = run(emptyIncidents(), [ev(), ev({ runId: 2, at: T0 + MIN })]);
  assert.equal(open(l)[0].failures.length, 1);
});

test("independent failures on one branch are separate, linked incidents", () => {
  const l = run(emptyIncidents(), [ev(), ev({ signature: "sig-install", at: T0 + MIN })]);
  const [a, b] = open(l);
  assert.equal(open(l).length, 2);
  assert.deepEqual(a.related, [b.id]);
  assert.deepEqual(b.related, [a.id]);
});

test("another check or branch is never linked or merged in", () => {
  const l = run(emptyIncidents(), [ev(), ev({ check: "Lint" }), ev({ branch: "release/1" })]);
  assert.equal(open(l).length, 3);
  assert.ok(open(l).every((i) => i.related.length === 0));
});

test("superseded, cancelled and unknown results change nothing", () => {
  for (const over of [
    { superseded: true },
    { conclusion: "cancelled" },
    { conclusion: "skipped" },
    { conclusion: "in_progress" },
  ]) {
    const r = observe(emptyIncidents(), ev(over));
    assert.equal(Object.keys(r.ledger.incidents).length, 0);
    assert.ok(r.ignored);
  }
});

test("a superseded pass cannot resolve an incident", () => {
  const l = run(emptyIncidents(), [ev()]);
  const r = observe(l, ev({ conclusion: "success", superseded: true, at: T0 + MIN }));
  assert.equal(open(r.ledger).length, 1);
});

test("a result older than what the incident has seen is ignored", () => {
  const l = run(emptyIncidents(), [ev({ at: T0 + 5 * MIN })]);
  const r = observe(l, ev({ sha: "c".repeat(40), at: T0 }));
  assert.equal(r.ignored, "out-of-order");
  assert.equal(open(r.ledger)[0].failures.length, 1);
});

test("resolution needs the affected check passing on the branch's current tip", () => {
  const l = run(emptyIncidents(), [ev()]);
  const stale = observe(
    l,
    ev({ conclusion: "success", sha: "a".repeat(40), tip: "d".repeat(40), at: T0 + MIN }),
  );
  assert.equal(stale.ignored, "not-current-tip");
  assert.equal(open(stale.ledger).length, 1);
  const otherCheck = observe(l, ev({ conclusion: "success", check: "Lint", at: T0 + MIN }));
  assert.equal(open(otherCheck.ledger).length, 1);
  const fresh = observe(l, ev({ conclusion: "success", at: T0 + 2 * MIN }));
  assert.equal(open(fresh.ledger).length, 0);
  const [i] = Object.values(fresh.ledger.incidents);
  assert.equal(i.status, "resolved");
  assert.equal(i.resolution.via, "check-pass");
});

test("a pass at the tip resolves every incident of that check, and only that check", () => {
  const l = run(emptyIncidents(), [
    ev(),
    ev({ signature: "sig-other", at: T0 + MIN }),
    ev({ check: "Lint", at: T0 + MIN }),
  ]);
  const r = observe(l, ev({ conclusion: "success", at: T0 + 2 * MIN }));
  assert.deepEqual(
    open(r.ledger).map((i) => i.check),
    ["Lint"],
  );
});

test("a pass that predates the failure it would clear does not resolve it", () => {
  const l = run(emptyIncidents(), [ev({ at: T0 + 5 * MIN })]);
  assert.equal(open(observe(l, ev({ conclusion: "success", at: T0 })).ledger).length, 1);
});

test("a manual close or a merged pull request leaves the incident open and reopens its issue", () => {
  let l = run(emptyIncidents(), [ev()]);
  const id = open(l)[0].id;
  l = { ...l, incidents: { ...l.incidents, [id]: { ...l.incidents[id], issue: 7 } } };
  for (const signal of [{ kind: "issue-closed", issue: 7 }, { kind: "pr-merged" }]) {
    const r = externalSignal(l, signal);
    assert.equal(open(r.ledger).length, 1);
    assert.deepEqual(r.ledger, l);
  }
  assert.deepEqual(externalSignal(l, { kind: "issue-closed", issue: 7 }).actions, [
    { kind: "reopen-issue", id, issue: 7 },
  ]);
  assert.deepEqual(externalSignal(l, { kind: "issue-closed", issue: 8 }).actions, []);
});

test("a matching recurrence inside the window reopens the incident and its issue", () => {
  let l = run(emptyIncidents(), [ev(), ev({ conclusion: "success", at: T0 + MIN })]);
  const id = Object.keys(l.incidents)[0];
  l = { ...l, incidents: { ...l.incidents, [id]: { ...l.incidents[id], issue: 9 } } };
  const r = observe(l, ev({ at: T0 + MIN + 6 * DAY, sha: "e".repeat(40), tip: "e".repeat(40) }));
  assert.equal(Object.keys(r.ledger.incidents).length, 1);
  assert.equal(r.incident.status, "open");
  assert.equal(r.incident.reopened, 1);
  assert.equal(r.incident.resolution, undefined);
  assert.deepEqual(r.actions, [{ kind: "reopen-issue", id, issue: 9 }]);
});

test("a recurrence past the configured window is a new, linked incident", () => {
  const l = run(emptyIncidents(), [ev(), ev({ conclusion: "success", at: T0 + MIN })]);
  const late = observe(l, ev({ at: T0 + MIN + 8 * DAY }));
  assert.equal(Object.keys(late.ledger.incidents).length, 2);
  assert.equal(late.incident.generation, 2);
  assert.equal(late.incident.follows, Object.keys(l.incidents)[0]);
  const tight = observe(l, ev({ at: T0 + MIN + 2 * DAY }), { recurrenceDays: 1 });
  assert.equal(tight.incident.generation, 2);
});

test("a failure that arrives after the resolution but is older than it cannot reopen", () => {
  const l = run(emptyIncidents(), [
    ev({ at: T0 }),
    ev({ conclusion: "success", at: T0 + 5 * MIN }),
  ]);
  const r = observe(l, ev({ sha: "f".repeat(40), at: T0 + MIN }));
  assert.equal(r.ignored, "out-of-order");
  assert.equal(open(r.ledger).length, 0);
});

test("severity sets the grace period: high waits none, medium waits five minutes by default", () => {
  const options = { severity: { branches: { main: "high" }, default: "medium" } };
  const high = observe(emptyIncidents(), ev(), options).incident;
  assert.equal(high.notifyAt, T0);
  const medium = observe(emptyIncidents(), ev({ branch: "release/1" }), options).incident;
  assert.equal(medium.notifyAt, T0 + 5 * MIN);
  const custom = observe(emptyIncidents(), ev({ severity: "low" }), { graceMs: 2 * MIN }).incident;
  assert.equal(custom.notifyAt, T0 + 2 * MIN);
  assert.throws(() => observe(emptyIncidents(), ev({ severity: "urgent" })), /unknown severity/);
});

test("a failure that clears inside its grace period never reaches an issue", () => {
  const l = run(emptyIncidents(), [ev(), ev({ conclusion: "success", at: T0 + MIN })]);
  assert.deepEqual(dueForIssue(l, T0 + 10 * MIN), []);
});

test("monitor-only modes keep observing and never plan an issue", () => {
  const l = run(emptyIncidents(), [ev()], { mode: "notify" });
  assert.equal(open(l).length, 1);
  assert.deepEqual(dueForIssue(l, T0 + DAY, { mode: "notify" }), []);
  assert.equal(dueForIssue(l, T0 + DAY).length, 1);
  assert.equal(observe(emptyIncidents(), ev(), { mode: "off" }).ignored, "monitoring-off");
  assert.throws(() => observe(emptyIncidents(), ev(), { mode: "loud" }), /unknown mode/);
});

test("a reopen in notify mode plans no issue write", () => {
  const l = run(emptyIncidents(), [ev(), ev({ conclusion: "success", at: T0 + MIN })], {
    mode: "notify",
  });
  assert.deepEqual(observe(l, ev({ at: T0 + 2 * MIN }), { mode: "notify" }).actions, []);
});

test("an incident issue carries the incident label and marker, never an intake label", () => {
  const { incident } = observe(emptyIncidents(), ev());
  const issue = incidentIssue(incident);
  assert.deepEqual(issue.labels, [INCIDENT_LABEL]);
  assert.ok(issue.body.includes(issue.marker));
  assert.ok(issue.body.includes("does not resolve the incident"));
  assert.ok(issue.labels.every((l) => l !== "ready-for-agent" && !l.startsWith("factory:")));
});

// The write goes through the tracker's own helper against a stub `gh`, so no repository is touched.
function stubGh(existing = []) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    if (args.includes("POST"))
      return { status: 0, stdout: JSON.stringify({ number: 40 + calls.length }), stderr: "" };
    return { status: 0, stdout: JSON.stringify([existing]), stderr: "" };
  };
  return { gh, calls, posts: () => calls.filter((c) => c.args.includes("POST")) };
}

test("due incidents open one issue each, and a rerun joins the issue the first run opened", () => {
  const l = run(emptyIncidents(), [ev(), ev({ signature: "sig-install", at: T0 + MIN })]);
  const stub = stubGh();
  const first = openDueIssues(l, T0 + DAY, (i) =>
    openRecurrenceIssue({ gh: stub.gh, repo: "o/r" }, i),
  );
  assert.equal(first.opened.length, 2);
  assert.equal(stub.posts().length, 2);
  assert.ok(Object.values(first.ledger.incidents).every((i) => typeof i.issue === "number"));
  assert.equal(openDueIssues(first.ledger, T0 + 2 * DAY, () => assert.fail()).opened.length, 0);

  const [first1] = dueForIssue(l, T0 + DAY);
  const crashed = stubGh([{ number: 5, body: incidentIssue(first1).body }]);
  const again = openDueIssues(l, T0 + DAY, (i) =>
    openRecurrenceIssue({ gh: crashed.gh, repo: "o/r" }, i),
  );
  assert.equal(again.ledger.incidents[first1.id].issue, 5);
  assert.equal(crashed.posts().length, 1);
});

test("a ledger that is not version 1 is refused", () => {
  assert.throws(() => parseIncidents({ version: 2, incidents: {} }), /unsupported/);
  assert.deepEqual(parseIncidents(JSON.stringify(emptyIncidents())), emptyIncidents());
});

test("an event missing a field is refused", () => {
  assert.throws(() => observe(emptyIncidents(), ev({ tip: "" })), /event.tip/);
  assert.throws(() => observe(emptyIncidents(), ev({ at: "soon" })), /event.at/);
});

test("branchTip reads the ref with GET only and refuses a malformed answer", () => {
  const seen = [];
  const runner = (cmd, args) => {
    seen.push(args);
    return { status: 0, stdout: JSON.stringify({ object: { sha: "9".repeat(40) } }), stderr: "" };
  };
  const gh = createGitHub(runner);
  assert.equal(gh.branchTip("o/r", "release/1"), "9".repeat(40));
  assert.ok(seen[0].includes("GET"));
  assert.ok(seen[0].includes("repos/o/r/git/ref/heads/release/1"));
  const bad = createGitHub(() => ({
    status: 0,
    stdout: JSON.stringify({ object: {} }),
    stderr: "",
  }));
  assert.throws(() => bad.branchTip("o/r", "main"), /no commit/);
});

test("a rerun failure on an old commit cannot reopen an incident the tip has resolved", () => {
  const l = run(emptyIncidents(), [ev(), ev({ conclusion: "success", at: T0 + MIN })]);
  const r = observe(l, ev({ at: T0 + 2 * MIN, tip: "d".repeat(40) }));
  assert.equal(r.ignored, "not-current-tip");
  assert.equal(open(r.ledger).length, 0);
  assert.deepEqual(r.actions, []);
});

test("a reopen with no issue waits its grace again at the new severity", () => {
  const l = run(emptyIncidents(), [ev(), ev({ conclusion: "success", at: T0 + MIN })]);
  const at = T0 + 10 * MIN;
  const medium = observe(l, ev({ at })).incident;
  assert.equal(medium.notifyAt, at + 5 * MIN);
  assert.deepEqual(dueForIssue(observe(l, ev({ at })).ledger, at + MIN), []);
  const high = observe(l, ev({ at, severity: "high" })).incident;
  assert.equal(high.notifyAt, at);
  assert.equal(high.severity, "high");
  const cleared = run(observe(l, ev({ at })).ledger, [ev({ conclusion: "success", at: at + MIN })]);
  assert.deepEqual(dueForIssue(cleared, at + DAY), []);
});
