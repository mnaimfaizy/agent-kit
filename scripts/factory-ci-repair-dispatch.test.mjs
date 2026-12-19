// The writer half of a CI repair handoff: what the sweep writes, in which order, and what it does
// when a sweep ends between two writes. Pure: every case is one call over inline records.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseClaim,
  parseHandoffNote,
  parseRepairLink,
  renderHandoffNote,
  renderRepairLink,
} from "../cli/src/factory/sweep/markers.mjs";
import {
  repairHandoffPlan,
  repairLabelMove,
  strayRepairClaims,
} from "../cli/src/factory/sweep/repair-dispatch.mjs";
import { repairHandoffs } from "../cli/src/factory/sweep/repair-handoff.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a".repeat(40);
const NOW = Date.parse("2026-12-02T10:00:00Z");
const isEngine = (login) => login === BOT;
const LIVE = "2026-12-02T11:00:00Z";
const GONE = "2026-12-02T09:00:00Z";

const marker = (c, stage, attempt, expires, released) =>
  `<!-- factory:claim v=1 engine=workflow claim=${c} stage=${stage} attempt=${attempt} run=9 expires=${expires}${released ? ` released=${released}` : ""} -->`;
const comment = (id, body, extra = {}) => ({
  id,
  author: BOT,
  body,
  createdAt: "2026-12-02T08:00:00Z",
  ...extra,
});
const claimsOf = (comments) =>
  comments
    .map((c) => ({ ...parseClaim(c.body), commentId: c.id }))
    .filter((c) => c.claim && !comments.find((o) => o.id === c.commentId)?.voided);

const origin = comment(3, marker("b1", "build", 1, LIVE));
const repairClaim = (id, link, expires = LIVE, released) =>
  comment(
    id,
    `${marker(`r${id}`, "ci-repair", 1, expires, released)}\n${renderRepairLink(link)}\nFactory claim: ci-repair`,
  );
const note = (id, repair = "r5") =>
  comment(id, renderHandoffNote({ claim: "b1", repair, head: HEAD }));

function plan(comments, extra = {}) {
  const claims = claimsOf(comments);
  return repairHandoffPlan({
    issue: { number: 7, comments },
    origin: claims.find((c) => c.claim === "b1"),
    pull: { number: 12, state: "OPEN", head: HEAD },
    claims,
    comments,
    isEngine,
    cfg: { ci_repair: { enabled: true } },
    supported: true,
    fromState: "building",
    newRepairClaim: () => ({
      engine: "workflow",
      claim: "rNEW",
      stage: "ci-repair",
      attempt: 1,
      run: "9",
      expires: LIVE,
    }),
    admit: () => true,
    nowMs: NOW,
    ...extra,
  });
}

const types = (p) => p.actions.map((a) => a.type + (a.reason ? `:${a.reason}` : ""));

test("nothing is configured: the old path stands, silently", () => {
  assert.deepEqual(plan([origin], { cfg: {} }), { kind: "rebuild", why: "off", strays: [] });
  assert.deepEqual(plan([origin], { cfg: { ci_repair: { enabled: "true" } } }), {
    kind: "rebuild",
    why: "off",
    strays: [],
  });
});

test("an engine without the Stage keeps the bounded rebuild", () => {
  assert.equal(plan([origin], { supported: false }).why, "unsupported");
  assert.equal(plan([origin], { supported: undefined }).why, "unsupported");
});

test("the handoff writes the repair Claim, the note, the deferred release, then the move, in that order", () => {
  const p = plan([origin]);
  assert.equal(p.kind, "handoff");
  assert.deepEqual(types(p), [
    "claim",
    "comment",
    "release:deferred",
    "set-state:repair-handoff",
    "start-stage",
  ]);
  const [claim, note_, release, move, start] = p.actions;
  assert.deepEqual(
    [start.stage, start.claim, start.attempt],
    ["ci-repair", "rNEW", 1],
    "the Stage starts last, on the repair Claim",
  );
  assert.equal(parseRepairLink(claim.body).origin, "b1");
  assert.equal(parseRepairLink(claim.body).head, HEAD);
  assert.deepEqual(parseHandoffNote(note_.body), { claim: "b1", repair: "rNEW", head: HEAD });
  assert.equal(release.commentId, 3);
  assert.deepEqual([move.from, move.to], ["building", "repairing-ci"]);
});

test("what the sweep writes is what the reader accepts as one trusted repair", () => {
  const p = plan([origin]);
  const written = [
    comment(3, marker("b1", "build", 1, LIVE, "deferred")),
    comment(4, p.actions[0].body),
    comment(5, p.actions[1].body),
  ];
  const [h] = repairHandoffs({
    claims: claimsOf(written),
    comments: written,
    isEngine,
    nowMs: NOW,
  });
  assert.equal(h.status, "pending");
  assert.equal(h.repair.claim, "rNEW");
});

// A sweep may end after any one write; the next sweep finds the origin Claim in the state that
// write left, and must finish the handoff from the recorded identifiers, never write a second Claim.
test("a sweep that ended after the repair Claim resumes with the note, never a second Claim", () => {
  const p = plan([origin, repairClaim(5, { origin: "b1", head: HEAD })]);
  assert.equal(p.kind, "handoff");
  assert.deepEqual(types(p), [
    "comment",
    "release:deferred",
    "set-state:repair-handoff",
    "start-stage",
  ]);
  assert.equal(parseHandoffNote(p.actions[0].body).repair, "r5");
  assert.equal(p.actions.at(-1).claim, "r5");
});

test("a sweep that ended after the note resumes with the release and the move", () => {
  const p = plan([origin, repairClaim(5, { origin: "b1", head: HEAD }), note(6)]);
  assert.deepEqual(types(p), ["release:deferred", "set-state:repair-handoff", "start-stage"]);
});

test("a repair Claim that expired before the handoff finished ran nothing: it is no round, and not resumed", () => {
  const p = plan([origin, repairClaim(5, { origin: "b1", head: HEAD }, GONE)]);
  assert.equal(p.kind, "handoff");
  assert.equal(p.actions.find((a) => a.type === "claim").claim.claim, "rNEW");
});

test("a live repair Claim for another head of the same origin is released, never resumed", () => {
  const other = "b".repeat(40);
  const p = plan([origin, repairClaim(5, { origin: "b1", head: other })]);
  assert.deepEqual(types(p).slice(0, 4), ["cancel-stage", "release:lost-race", "claim", "comment"]);
  assert.equal(p.actions.filter((a) => a.type === "claim").length, 1);
});

test("one automatic round per build Attempt, two per task", () => {
  const spent = repairClaim(5, { origin: "b0", head: "c".repeat(40) }, GONE, "failed");
  const prior = comment(2, marker("b0", "build", 1, GONE, "deferred"));
  assert.equal(plan([prior, spent, origin]).why, "round-used");
  const prior2 = comment(1, marker("b9", "build", 2, GONE, "deferred"));
  const spent2 = repairClaim(4, { origin: "b9", head: "d".repeat(40) }, GONE, "failed");
  const second = comment(3, marker("b1", "build", 3, LIVE));
  assert.equal(
    plan([prior2, spent2, prior, spent, second]).why,
    "round-limit",
    "the third round of a task",
  );
});

test("an extra limit may only tighten the built-in ones", () => {
  const spent = repairClaim(5, { origin: "b0", head: "c".repeat(40) }, GONE, "failed");
  const prior = comment(2, marker("b0", "build", 1, GONE, "deferred"));
  const nextAttempt = comment(3, marker("b1", "build", 2, LIVE));
  assert.equal(plan([prior, spent, nextAttempt]).kind, "handoff");
  assert.equal(
    plan([prior, spent, nextAttempt], { cfg: { ci_repair: { enabled: true, rounds_per_task: 1 } } })
      .why,
    "round-limit",
  );
  assert.equal(
    plan([prior, spent, nextAttempt], { cfg: { ci_repair: { enabled: true, rounds_per_task: 9 } } })
      .kind,
    "handoff",
    "a looser value changes nothing",
  );
});

test("one repair agent per task: a live repair of another origin holds this one back", () => {
  const live = repairClaim(5, { origin: "b0", head: "c".repeat(40) }, LIVE);
  assert.equal(
    plan([comment(2, marker("b0", "build", 1, LIVE, "deferred")), live, origin]).why,
    "busy",
  );
});

test("an exhausted budget starts nothing and says so", () => {
  assert.equal(plan([origin], { admit: () => false }).why, "budget");
});

test("a head that is not a full sha, or a pull request with no number, is refused", () => {
  assert.equal(plan([origin], { pull: { number: 12, state: "OPEN", head: "abc" } }).why, "no-pin");
  assert.equal(plan([origin], { pull: { state: "OPEN", head: HEAD } }).why, "no-pin");
  assert.equal(plan([origin], { pull: { number: 12, state: "CLOSED", head: HEAD } }).why, "no-pin");
  assert.equal(plan([origin], { pull: undefined }).why, "no-pin");
});

test("a damaged claim list is refused with the module's own error", () => {
  assert.throws(() => plan([origin], { claims: null }), /repair dispatch: claims/);
  assert.throws(() => plan([origin], { cfg: null }), /repair dispatch: cfg/);
});

test("a task left in its old state after the deferred release has its label moved", () => {
  const written = [
    comment(3, marker("b1", "build", 1, LIVE, "deferred")),
    comment(4, repairClaim(4, { origin: "b1", head: HEAD }).body),
    comment(5, renderHandoffNote({ claim: "b1", repair: "r4", head: HEAD })),
  ];
  const claims = claimsOf(written);
  const handoffs = repairHandoffs({
    claims,
    comments: written,
    isEngine,
    nowMs: NOW,
  });
  const issue = { number: 7 };
  assert.deepEqual(repairLabelMove({ issue, state: "building", handoffs, claims }), [
    {
      type: "set-state",
      issue: 7,
      from: "building",
      to: "repairing-ci",
      reason: "repair-handoff",
    },
    { type: "start-stage", issue: 7, stage: "ci-repair", attempt: 1, claim: "r4" },
  ]);
  assert.deepEqual(repairLabelMove({ issue, state: "reviewing", handoffs, claims }), []);
  assert.deepEqual(repairLabelMove({ issue, state: "planned", handoffs, claims }), []);
});

test("the config knob: only literal booleans and whole rounds are read, a bad value says why", async () => {
  const { sweepKnobsFromConfig } = await import("../cli/src/factory/sweep/knobs.mjs");
  const read = (v) => sweepKnobsFromConfig(JSON.stringify({ ci_repair: v }));
  assert.deepEqual(read({ enabled: true, rounds_per_task: 1 }).value.ci_repair, {
    enabled: true,
    rounds_per_task: 1,
  });
  for (const bad of [{ enabled: "true" }, { enabled: 1 }, { rounds_per_task: 0 }, "on", []]) {
    const got = read(bad);
    assert.equal(got.value.ci_repair, undefined, JSON.stringify(bad));
    assert.equal(got.problems.length, 1);
  }
});

test("a repair Claim that lost a race is no round, and one origin is one round", () => {
  const lost = repairClaim(4, { origin: "b0", head: "c".repeat(40) }, GONE, "lost-race");
  const spent = repairClaim(5, { origin: "b0", head: "c".repeat(40) }, GONE, "failed");
  const prior = comment(2, marker("b0", "build", 1, GONE, "deferred"));
  const next = comment(3, marker("b1", "build", 2, LIVE));
  const cfg = { ci_repair: { enabled: true, rounds_per_task: 2 } };
  assert.equal(plan([prior, lost, spent, next], { cfg }).kind, "handoff", "two Claims, one round");
  assert.equal(
    plan([prior, lost, next], { cfg: { ci_repair: { enabled: true, rounds_per_task: 1 } } }).kind,
    "handoff",
  );
});
