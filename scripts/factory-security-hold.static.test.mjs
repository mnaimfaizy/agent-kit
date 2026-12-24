// The security hold's markers, its fixed text and the facts the sweep reads for it
// (cli/src/factory/sweep/security-hold.mjs). The sweep's own actions on a hold are
// fixtures: scripts/fixtures/factory/sweep/security-hold-*.json.
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyVoid } from "../cli/src/factory/labels/voided.mjs";
import { parseClaim, releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import {
  ENDED_REASONS,
  holdRecordsOf,
  parseClaimHead,
  parseHoldRecord,
  readdsSince,
  renderHoldRecord,
  renderSecurityClaimComment,
  securityExecution,
  standingHolds,
  unknownSpending,
} from "../cli/src/factory/sweep/security-hold.mjs";

const BOT = "github-actions[bot]";
const isEngine = (login) => String(login).replace(/\[bot\]$/, "") === "github-actions";
const H = "a".repeat(40);
const CLAIM = {
  engine: "workflow",
  claim: "s1",
  stage: "security",
  attempt: 1,
  run: "900",
  expires: "2026-12-02T11:00:00Z",
};
const NOW = Date.parse("2026-12-02T10:00:00Z");

test("every reader of a Claim reads a security Claim with its head line as before", () => {
  const body = renderSecurityClaimComment(CLAIM, H);
  assert.deepEqual(parseClaim(body), CLAIM);
  assert.equal(parseClaimHead(body), H);
  // The tracker's spend read keeps a comment by this substring; the head line must not match it alone.
  assert.ok(body.includes("<!-- factory:claim "));
  assert.ok(!body.split("\n")[1].includes("<!-- factory:claim "));
  const released = releaseClaimBody(body, "held");
  assert.equal(parseClaim(released).released, "held");
  assert.equal(parseClaimHead(released), H, "a release keeps the head line");
  const voided = applyVoid(
    { comments: [{ id: 2, author: BOT, editor: "mallory", body }] },
    isEngine,
  ).comments[0];
  assert.equal(voided.voided, true);
  assert.deepEqual(parseClaim(voided.body), CLAIM);
  assert.equal(parseClaimHead(`${body.split("\n")[0]}\nx\n${body.split("\n")[1]}`), undefined);
});

test("a hold record reads back, and only the engine's own, after the latest restart, counts", () => {
  const body = renderHoldRecord({ kind: "technical", claim: "s1", head: H, pull: 9, readds: 2 });
  assert.deepEqual(parseHoldRecord(body), { kind: "technical", claim: "s1", head: H, readds: 2 });
  const comments = [
    { id: 3, author: BOT, body },
    { id: 4, author: "mallory", body: renderHoldRecord({ kind: "usage", claim: "s1", head: H }) },
    { id: 5, author: BOT, body: renderHoldRecord({ kind: "usage", claim: "s2", head: undefined }) },
  ];
  assert.deepEqual(
    holdRecordsOf(comments, isEngine).map((r) => [r.commentId, r.kind, r.head]),
    [
      [3, "technical", H],
      [5, "usage", undefined],
    ],
  );
  assert.deepEqual(
    holdRecordsOf(comments, isEngine, 3).map((r) => r.commentId),
    [5],
  );
  assert.throws(() => renderHoldRecord({ kind: "other", claim: "s1", head: H }));
  assert.throws(() => renderHoldRecord({ kind: "usage", claim: "s 1", head: H }));
});

test("every hold comment is a fixed string: its only digits the pull request and the re-add count", () => {
  for (const kind of ["technical", "delivery", "unattributed", "usage"]) {
    const text = renderHoldRecord({ kind, claim: "s1", head: H, pull: 9, readds: 3 })
      .split("\n")
      .slice(1)
      .join("\n");
    assert.deepEqual(text.match(/[0-9]+/g), ["9", "3"], kind);
    assert.match(text, /No Attempt was used, and nothing was retried or rebuilt\./);
    assert.match(text, /The hold ends /);
    assert.doesNotMatch(text, /finding|severity|advisory|GHSA|destination/i, kind);
  }
});

test("a Technical hold ends on a new head only once the label is off; the others stand", () => {
  const records = [
    { kind: "technical", claim: "s1", head: H },
    { kind: "usage", claim: "s1", head: H },
  ];
  const kinds = (o) => standingHolds(records, o).map((r) => r.kind);
  assert.deepEqual(kinds({ head: H, paused: false }), ["technical", "usage"]);
  assert.deepEqual(kinds({ head: "b".repeat(40), paused: true }), ["technical", "usage"]);
  assert.deepEqual(kinds({ head: "b".repeat(40), paused: false }), ["usage"]);
});

test("the re-add count is the label's removals since the record", () => {
  const timeline = [
    { kind: "unlabeled", label: "factory:paused", at: "2026-12-02T09:00:00Z" },
    { kind: "unlabeled", label: "factory:paused", at: "2026-12-02T09:30:00Z" },
    { kind: "labeled", label: "factory:paused", at: "2026-12-02T09:31:00Z" },
    { kind: "unlabeled", label: "factory:queued", at: "2026-12-02T09:32:00Z" },
    { kind: "unlabeled", label: "factory:paused", at: "2026-12-02T09:40:00Z" },
  ];
  assert.equal(readdsSince(timeline, "2026-12-02T09:10:00Z"), 2);
});

const release = (claim, tokens, extra = {}) => ({
  id: 9,
  author: BOT,
  body: `<!-- factory:release v=1 claim=${claim} stage=security attempt=1 outcome=done tokens=${tokens} -->\nFactory release.`,
  ...extra,
});
const ended = (over = {}) => ({ ...CLAIM, commentId: 2, ...over });

test("Spending is unknown for tokens=unknown, an edited release, a voided Claim and a missing total past expiry", () => {
  const unknown = (claims, comments, floor = 0) =>
    unknownSpending({ claims, comments, isEngine, nowMs: NOW, floor })?.claim ?? null;
  const past = { expires: "2026-12-02T09:00:00Z" };
  assert.equal(unknown([ended({ released: "done" })], [release("s1", "1000")]), null);
  assert.equal(unknown([ended({ released: "done" })], [release("s1", "unknown")]), "s1");
  assert.equal(
    unknown([ended({ released: "done" })], [release("s1", "1000", { editor: "mallory" })]),
    "s1",
  );
  assert.equal(unknown([ended({ voided: true, ...past })], []), "s1");
  assert.equal(unknown([ended({ released: "done" })], []), null, "before the original expiry");
  assert.equal(unknown([ended({ released: "done", ...past })], []), "s1");
  for (const reason of ENDED_REASONS) {
    assert.equal(unknown([ended({ released: reason, ...past })], []), null, reason);
  }
  assert.equal(unknown([ended({ released: "done", ...past })], [], 2), null, "before a restart");
  assert.equal(unknown([ended({ stage: "qa", released: "done", ...past })], []), null);
});

const status = (state, description, nonce, at = "2026-12-02T09:45:00Z") => ({
  context: "factory/security",
  state,
  description,
  creator: BOT,
  createdAt: at,
  ...(nonce ? { targetUrl: `https://github.com/o/r/actions/runs/5#${nonce}` } : {}),
});
const live = ended({ createdAt: "2026-12-02T09:30:00Z" });

test("Execution reads only the Claim's own check: by its nonce, or a check naming none that is not older", () => {
  const ex = (claim, s, extra = {}) =>
    securityExecution({ claim, status: s, nowMs: NOW, ...extra }).execution;
  assert.equal(ex(live, status("success", "passed", "s1")), "completed");
  assert.equal(ex(live, status("failure", "held for a maintainer")), "completed");
  assert.equal(ex(live, status("failure", "no audit result", "s1")), "incomplete");
  assert.equal(ex(live, status("error", "the run failed", "s1")), "incomplete");
  assert.equal(ex(live, status("success", "passed", "other")), "running");
  assert.equal(ex(live, status("success", "passed", undefined, "2026-12-02T09:00:00Z")), "running");
  assert.equal(ex(live, status("pending", "running", "s1")), "running");
  assert.equal(ex(live, null, { limitStopped: true }), "incomplete");
  assert.equal(ex({ ...live, expires: "2026-12-02T09:50:00Z" }, null), "incomplete");
  assert.equal(ex({ ...live, released: "engine-restart" }, null), "incomplete");
  assert.equal(ex({ ...live, released: "done" }, null), "running");
  for (const reason of ENDED_REASONS) {
    assert.equal(
      ex({ ...live, released: reason }, status("failure", "no audit result", "s1")),
      "ended",
    );
  }
  const disagree = (claim, s) => securityExecution({ claim, status: s, nowMs: NOW }).disagree;
  assert.equal(disagree(live, status("success", "passed", "other")), true);
  assert.equal(disagree(live, status("success", "passed", "other", "2026-12-02T09:00:00Z")), false);
  assert.equal(disagree({ ...live, released: "deferred" }, null), true);
  assert.equal(disagree(live, status("success", "passed", "s1")), false);
});
