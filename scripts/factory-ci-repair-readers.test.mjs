// The readers a CI repair needs before any writer exists: the repair Claim, the
// deferred release, the handoff between them, the repairing-ci label, and an inherited-failure hold.
// Every case is a pure function or one `sweep()` over an inline read: no file is read and nothing is written.
import assert from "node:assert/strict";
import { test } from "node:test";

import { configProblems } from "../cli/src/factory/doctor/files.mjs";
import { buildReadQuery } from "../cli/src/factory/tracker/github.mjs";
import { FACTORY_STAGES } from "../cli/src/factory/stages.mjs";
import { STOP_WORKFLOWS } from "../cli/src/factory/stop/command.mjs";
import { SETUP_LABELS } from "../cli/src/factory/setup/labels.mjs";
import { stageLimits } from "../cli/src/factory/limits/limits.mjs";
import { parseReleaseComment, renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import {
  parseClaim,
  parseHandoffNote,
  parseRepairLink,
  parseRepairSettled,
  releaseClaimBody,
  renderHandoffNote,
  renderRepairLink,
  renderRepairSettled,
} from "../cli/src/factory/sweep/markers.mjs";
import { inheritedHold, renderInheritedFailure } from "../cli/src/factory/sweep/inherited-hold.mjs";
import { sweepKnobsFromConfig } from "../cli/src/factory/sweep/knobs.mjs";
import { repairHandoffs } from "../cli/src/factory/sweep/repair-handoff.mjs";
import {
  STAGE_OF_STATE,
  HELD_STATES,
  RUNNING_STATES,
  STATES,
  stateOfLabel,
} from "../cli/src/factory/sweep/states.mjs";
import { effectiveConfig, sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a".repeat(40);
const NOW = Date.parse("2026-12-02T10:00:00Z");
const isEngine = (login) => login === BOT;

const marker = (c, stage, attempt, expires, released) =>
  `<!-- factory:claim v=1 engine=workflow claim=${c} stage=${stage} attempt=${attempt} run=9 expires=${expires}${released ? ` released=${released}` : ""} -->`;
const comment = (id, body, extra = {}) => ({
  id,
  author: BOT,
  body,
  createdAt: "2026-12-02T08:00:00Z",
  ...extra,
});

function handoffs(
  release,
  { repairBody, comments = [], expires = "2026-12-02T09:00:00Z", pullOf } = {},
) {
  const list = [
    comment(3, marker("b1", "build", 1, "2026-12-02T09:00:00Z", "deferred")),
    comment(4, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
    comment(
      5,
      repairBody ??
        `${marker("r1", "ci-repair", 1, expires, release)}\n${renderRepairLink({ origin: "b1", head: HEAD })}`,
    ),
    ...comments,
  ];
  const claims = list
    .map((c) => ({ ...parseClaim(c.body), commentId: c.id, createdAt: c.createdAt }))
    .filter((c) => c.claim);
  return repairHandoffs({ claims, comments: list, isEngine, nowMs: NOW, pullOf })[0];
}

test("the Stage and state are in the shared lists and the state is running and held", () => {
  assert.ok(FACTORY_STAGES.includes("ci-repair"));
  assert.equal(stateOfLabel("factory:repairing-ci"), "repairing-ci");
  assert.equal(STATES.length, 12);
  assert.ok(RUNNING_STATES.includes("repairing-ci"), "it holds a Slot");
  assert.ok(HELD_STATES.includes("repairing-ci"), "it holds the task's path locks");
  assert.equal(STAGE_OF_STATE["repairing-ci"], "ci-repair");
});

test("factory setup creates the repairing-ci label only for an opted-in installation, and a stop reaches the Caller", () => {
  const names = SETUP_LABELS.map((l) => l.name);
  assert.equal(names.includes("factory:repairing-ci"), false);
  for (const state of STATES.filter((s) => s !== "repairing-ci")) {
    assert.ok(names.includes(`factory:${state}`), state);
  }
  assert.ok(STOP_WORKFLOWS.includes("factory-ci-repair.yml"));
  assert.ok(STOP_WORKFLOWS.includes("factory-resolve.yml"));
});

test("a config with no ci_repair row is valid and gets the default", () => {
  const text = JSON.stringify({ limits: { plan: { turns: 5, minutes: 5, tokens: 5 } } });
  const row = stageLimits({ configText: text, stage: "ci_repair" });
  assert.deepEqual(row, { limits: { turns: 60, minutes: 20, tokens: 2_000_000 } });
  assert.equal(effectiveConfig({}).limits.ci_repair.minutes, 20);
  const own = JSON.stringify({ limits: { ci_repair: { turns: 1, minutes: 2, tokens: 3 } } });
  assert.deepEqual(stageLimits({ configText: own, stage: "ci_repair" }), {
    limits: { turns: 1, minutes: 2, tokens: 3 },
  });
});

test("the Claim marker reads released=deferred and the release comment reads a ci-repair Stage", () => {
  const open = marker("b1", "build", 1, "2026-12-02T09:00:00Z");
  assert.equal(parseClaim(releaseClaimBody(open, "deferred")).released, "deferred");
  const body = renderReleaseComment({
    claim: "r1",
    stage: "ci-repair",
    attempt: 1,
    outcome: "done",
    tokens: 5,
  });
  assert.equal(parseReleaseComment(body).stage, "ci-repair");
});

test("the repair link is read on line 2 only and the handoff note only at the top", () => {
  const link = renderRepairLink({ origin: "b1", head: HEAD });
  assert.deepEqual(parseRepairLink(`claim\n${link}`), { origin: "b1", head: HEAD });
  assert.equal(parseRepairLink(`claim\ntext\n${link}`), null);
  assert.equal(parseRepairLink(link), null);
  assert.throws(() => renderRepairLink({ origin: "b1", head: "abc" }));
  const note = renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD });
  assert.deepEqual(parseHandoffNote(note), { claim: "b1", repair: "r1", head: HEAD });
  assert.equal(parseHandoffNote(`quoted:\n${note}`), null);
  assert.throws(() => renderHandoffNote({ claim: "b 1", repair: "r1", head: HEAD }));
});

test("each repair release settles the original failure once, by the Attempt count's words", () => {
  assert.equal(handoffs("done").outcome, "done");
  assert.equal(handoffs("failed").outcome, "failed");
  assert.equal(handoffs("expired").outcome, "expired");
  assert.equal(handoffs("error").outcome, "error");
  assert.equal(handoffs("engine-restart").outcome, "error");
  for (const released of ["paused", "stopped", "question", "lost-race", "deferred"]) {
    assert.equal(handoffs(released).outcome, null, released);
  }
  assert.equal(handoffs(undefined, { expires: "2026-12-02T09:00:00Z" }).outcome, "expired");
  const live = handoffs(undefined, { expires: "2026-12-02T10:20:00Z" });
  assert.equal(live.status, "pending");
  assert.equal(live.outcome, null);
});

test("a second note that names another repair Claim makes the handoff no evidence", () => {
  const other = comment(6, renderHandoffNote({ claim: "b1", repair: "r2", head: HEAD }));
  const result = handoffs("done", { comments: [other] });
  assert.equal(result.repair, null);
  assert.equal(result.outcome, "expired");
});

test("a repair Claim pointing at a head the note does not name is not the handoff", () => {
  const body = `${marker("r1", "ci-repair", 1, "2026-12-02T09:00:00Z", "done")}\n${renderRepairLink({ origin: "b1", head: "b".repeat(40) })}`;
  assert.equal(handoffs("done", { repairBody: body }).repair, null);
});

// One task in `planned` with a deferred build Claim, for the counting cases below.
const PLAN =
  '<!-- agent-kit-plan plan=1 claim=c7 -->**Plan 1**\n```agent-kit-plan\n{\n  "plan_version": 1,\n  "risk": "low",\n  "risk_reason": "Docs only.",\n  "allowed_paths": ["docs/**"],\n  "size": "s",\n  "qa": "none",\n  "test_plan": [{ "criterion": "The page exists", "check": "manual", "how": "Open it." }]\n}\n```\n\n## Agent plan\n\nDo it.';

function plannedTask(rescues, extra = []) {
  const comments = [
    comment(1, marker("c7", "plan", 1, "2026-12-02T07:00:00Z", "done")),
    comment(2, PLAN),
  ];
  let id = 10;
  rescues.forEach((release, i) => {
    const origin = `b${i + 1}`;
    const repair = `r${i + 1}`;
    comments.push(
      comment(id++, marker(origin, "build", i + 1, "2026-12-02T07:00:00Z", "deferred")),
      comment(id++, renderHandoffNote({ claim: origin, repair, head: HEAD })),
      comment(
        id++,
        `${marker(repair, "ci-repair", i + 1, "2026-12-02T07:30:00Z", release)}\n${renderRepairLink({ origin, head: HEAD })}`,
      ),
    );
  });
  return {
    number: 7,
    title: "Issue 7",
    labels: ["factory:planned"],
    comments: [...comments, ...extra],
  };
}

const run = (issue, config) =>
  sweep({
    read: { issues: [issue] },
    config,
    killSwitch: "true",
    now: "2026-12-02T10:00:00Z",
    ctx: { engine: { name: "workflow", identity: BOT }, run: "1", nonce: (i, a) => `n${i}a${a}` },
  });
const types = (actions) => actions.map((a) => a.type);

test("a failed rescue is charged once however often the sweep reads it", () => {
  const task = plannedTask(["failed"]);
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(types(run(task, { max_attempts: 2 })), ["claim", "set-state", "start-stage"]);
    assert.deepEqual(types(run(task, { max_attempts: 1 })), ["post-decision-request", "set-state"]);
  }
  assert.deepEqual(types(run(plannedTask(["done"]), { max_attempts: 1 })), [
    "claim",
    "set-state",
    "start-stage",
  ]);
});

test("the first consecutive error of a repair is free and the second is charged", () => {
  assert.deepEqual(types(run(plannedTask(["error"]), { max_attempts: 1 })), [
    "claim",
    "set-state",
    "start-stage",
  ]);
  assert.deepEqual(types(run(plannedTask(["error", "error"]), { max_attempts: 1 })), [
    "post-decision-request",
    "set-state",
  ]);
});

test("a repair that a limit stopped is one failed Attempt against the original", () => {
  const stopped = comment(
    90,
    renderReleaseComment({
      claim: "r1",
      stage: "ci-repair",
      attempt: 1,
      outcome: "stopped:minutes",
      tokens: 5,
    }),
  );
  const task = plannedTask(["error"], [stopped]);
  assert.deepEqual(types(run(task, { max_attempts: 1 })), ["post-decision-request", "set-state"]);
});

test("a repair Claim written by someone else supports no label and holds no build", () => {
  const forged = comment(
    60,
    `${marker("rx", "ci-repair", 1, "2026-12-02T10:30:00Z")}\n${renderRepairLink({ origin: "b1", head: HEAD })}`,
    { author: "mallory" },
  );
  const task = plannedTask([], [forged]);
  assert.deepEqual(types(run(task, {})), ["claim", "set-state", "start-stage"]);
});

test("the hold reads a confirmed note only, ends on recovery and names no base or head", () => {
  const confirmed = (id, incident, at, extra = {}) =>
    comment(id, renderInheritedFailure(incident), { createdAt: at, ...extra });
  const base = { isEngine, nowMs: NOW, enabled: true };
  assert.deepEqual(inheritedHold({ ...base, comments: [] }), { kind: "none" });
  const waiting = inheritedHold({
    ...base,
    comments: [confirmed(1, "i1", "2026-12-02T09:00:00Z")],
  });
  assert.equal(waiting.kind, "hold");
  const overdue = inheritedHold({
    ...base,
    comments: [confirmed(1, "i1", "2026-12-01T09:00:00Z")],
  });
  assert.deepEqual([overdue.kind, overdue.why], ["ask", "overdue"]);
  const off = inheritedHold({
    ...base,
    enabled: undefined,
    comments: [confirmed(1, "i1", "2026-12-02T09:59:00Z")],
  });
  assert.deepEqual([off.kind, off.why], ["ask", "disabled"]);
  const truthy = inheritedHold({
    ...base,
    enabled: "true",
    comments: [confirmed(1, "i1", "2026-12-02T09:59:00Z")],
  });
  assert.equal(truthy.why, "disabled", "only a literal true turns holds on");
  const recovered = inheritedHold({
    ...base,
    comments: [
      confirmed(1, "i1", "2026-12-01T09:00:00Z"),
      comment(2, "<!-- factory:inherited-recovered v=1 incident=i1 -->"),
    ],
  });
  assert.deepEqual(recovered, { kind: "recovered" });
  const edited = inheritedHold({
    ...base,
    comments: [confirmed(1, "i1", "2026-12-02T09:00:00Z", { voided: true })],
  });
  assert.equal(edited.kind, "none");
  const hours = inheritedHold({
    ...base,
    escalateAfterHours: 0,
    comments: [confirmed(1, "i1", "2026-12-01T09:00:00Z")],
  });
  assert.equal(hours.why, "overdue", "a threshold that is not positive keeps 24 hours");
});

test("the inherited_holds knob keeps its default when wrong and says why", () => {
  const read = (v) => sweepKnobsFromConfig(JSON.stringify({ inherited_holds: v }));
  assert.deepEqual(read({ enabled: true, escalate_after_hours: 6 }).value.inherited_holds, {
    enabled: true,
    escalate_after_hours: 6,
  });
  for (const bad of [
    { enabled: "true" },
    { enabled: 1 },
    { escalate_after_hours: 0 },
    { escalate_after_hours: "24" },
    [],
  ]) {
    const got = read(bad);
    assert.equal(got.value.inherited_holds, undefined, JSON.stringify(bad));
    assert.equal(got.problems.length, 1);
  }
  assert.deepEqual(effectiveConfig({}).inherited_holds, {
    enabled: false,
    escalate_after_hours: 24,
  });
});

test("each new marker reads with no version as the previous form, and a later version reads as none", () => {
  const link = renderRepairLink({ origin: "b1", head: HEAD });
  assert.deepEqual(parseRepairLink(`c\n${link.replace(" v=1", "")}`), { origin: "b1", head: HEAD });
  assert.equal(parseRepairLink(`c\n${link.replace(" v=1", " v=2")}`), null);
  const note = renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD });
  assert.ok(parseHandoffNote(note.replace(" v=1", "")));
  assert.equal(parseHandoffNote(note.replace(" v=1", " v=2")), null);
  const hold = (body) => [{ id: 1, author: BOT, body, createdAt: "2026-12-02T09:00:00Z" }];
  const read = (body) =>
    inheritedHold({ comments: hold(body), isEngine, nowMs: NOW, enabled: true }).kind;
  const failure = renderInheritedFailure("i1");
  assert.equal(read(failure), "hold");
  assert.equal(read(failure.replace(" v=1", "")), "hold");
  assert.equal(read(failure.replace(" v=1", " v=2")), "none");
});

test("doctor accepts the inherited_holds key and a ci_repair row, and names a wrong value", () => {
  const ok = JSON.stringify({
    inherited_holds: { enabled: true, escalate_after_hours: 6 },
    limits: { ci_repair: { turns: 1, minutes: 2, tokens: 3 } },
  });
  assert.deepEqual(configProblems(ok), []);
  assert.deepEqual(configProblems("{}"), []);
  const bad = configProblems(JSON.stringify({ inherited_holds: { enabled: "yes", extra: 1 } }));
  assert.ok(bad.some((p) => p.includes("inherited_holds.enabled")));
  assert.ok(bad.some((p) => p.includes("inherited_holds.extra")));
});

test("the tracker read asks for the repairing-ci label as one more state query", () => {
  const query = buildReadQuery();
  assert.ok(query.includes('labels: ["factory:repairing-ci"]'));
  assert.equal((query.match(/\bs\d+: issues\(/g) ?? []).length, STATES.length);
});

test("a sweep over a read with no repairing-ci issue decides as it did before the state existed", () => {
  const task = plannedTask([]);
  assert.deepEqual(types(run(task, {})), ["claim", "set-state", "start-stage"]);
});

test("a repair that ended done with red CI on the pull request settles as failed, green or unread as done", () => {
  const outcome = (ci) =>
    handoffs("done", { pullOf: () => (ci === undefined ? undefined : { ci }) }).outcome;
  assert.equal(outcome("FAILURE"), "failed");
  assert.equal(outcome("ERROR"), "failed");
  assert.equal(outcome("SUCCESS"), "done");
  assert.equal(outcome("PENDING"), "done");
  assert.equal(outcome(undefined), "done");
});

test("an inherited note that names checks covers only a head whose failed checks are all among them", () => {
  const note = (checks) => ({
    id: 1,
    author: BOT,
    body: renderInheritedFailure("i1", { checks }),
    createdAt: "2026-12-02T09:00:00Z",
  });
  const kind = (checks, failedChecks) =>
    inheritedHold({ comments: [note(checks)], isEngine, nowMs: NOW, enabled: true, failedChecks })
      .kind;
  assert.equal(kind(["lint", "a,b %"], ["a,b %"]), "hold", "a name round-trips whatever it holds");
  assert.equal(kind(["lint"], ["lint", "deploy"]), "none");
  assert.equal(kind(["lint"], []), "none", "unread names cover nothing");
  assert.equal(kind(undefined, []), "hold", "a note naming none covers any red head");
  assert.equal(
    inheritedHold({ comments: [note(["lint"])], isEngine, nowMs: NOW, enabled: true }).kind,
    "hold",
    "no head being judged: the planned task holds as before",
  );
});

test("the repair settlement note is written plainly and read back, and nothing else reads as one", () => {
  const note = renderRepairSettled({ claim: "b1", repair: "r1" });
  assert.deepEqual(parseRepairSettled(note), { claim: "b1", repair: "r1" });
  assert.equal(parseRepairSettled(`quoted:\n${note}`), null);
  assert.throws(() => renderRepairSettled({ claim: "b 1 -->", repair: "r1" }));
});

test("a recorded settlement keeps a done repair failed whatever its pull request does", () => {
  const settled = comment(6, renderRepairSettled({ claim: "b1", repair: "r1" }));
  for (const pullOf of [undefined, () => ({ ci: "PENDING" }), () => ({ ci: "SUCCESS" })]) {
    assert.equal(handoffs("done", { comments: [settled], pullOf }).outcome, "failed");
  }
  const typed = { ...settled, author: "someone" };
  assert.equal(handoffs("done", { comments: [typed] }).outcome, "done");
  const edited = { ...settled, voided: true };
  assert.equal(handoffs("done", { comments: [edited] }).outcome, "done");
});
