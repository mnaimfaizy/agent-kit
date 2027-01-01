// What the evidence on an issue supports. Pure: the issue, its engine Claims (a
// voided Claim is left out), the head statuses and the clock in; the highest
// state the evidence reaches, and whether one label is supported, out.
//
// See ADR 0038.

import { isAttemptBranch } from "../build/attempt-branch.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { REVIEW_CONTEXT } from "../checks/review.mjs";
import { SECURITY_CONTEXT } from "../checks/security.mjs";
import { engineStageCheck } from "../checks/stage-check.mjs";
import { checkRefusal, releaseRefusal } from "../sweep/refusal-pause.mjs";
import { resolvedNotes } from "../sweep/resolve-notes.mjs";
import { parseDecisionRequest } from "../decision/request.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { VERSION_PATTERN } from "../sweep/marker-version.mjs";
import { buildBranch } from "../sweep/states.mjs";
import { repairClaimsOf, repairHandoffs } from "../sweep/repair-handoff.mjs";
import { holdRecordsOf } from "../sweep/security-hold.mjs";
import { restartsOf } from "./revert.mjs";

/** The evidence rank a label needs; `queued` and `needs-decision` rest on their own rules. */
export const NEEDS = Object.freeze({
  planning: 2,
  planned: 3,
  building: 4,
  reviewing: 5,
  resolving: 5,
  "review-responding": 5,
  "repairing-ci": 4,
  checking: 6,
  "ready-to-merge": 6,
  merged: 8,
});

const STATE_OF_RANK = Object.freeze({
  2: "planning",
  3: "planned",
  4: "building",
  5: "reviewing",
  6: "checking",
  8: "merged",
});

const STAGE_RANK = Object.freeze({
  plan: 2,
  build: 4,
  review: 5,
  resolve: 5,
  "review-respond": 5,
  qa: 6,
  security: 6,
});

const NOT_READY = new RegExp(
  `<!-- factory:note${VERSION_PATTERN} reason=(?:not-ready|empty-answer) -->`,
);
const WIDER_PATHS_REQUEST = new RegExp(
  `^<!-- factory:decision-request${VERSION_PATTERN} kind=wider-paths `,
);

// Evidence by state, each from its trusted writer only:
//
//   planning          an engine plan Claim
//   planned           a valid engine Plan header, or a plan Claim released `done`
//   building          an engine build Claim
//   reviewing         a build Claim released `done`, a review Claim, or the build
//                     Attempt's pull request with green CI
//   checking          a review Claim released `done`, or the engine's `factory/review`
//                     success on the pull request's head
//                     Also a resolve Claim released `done`, or the publish job's note
//                     for the pull request's head with green CI on it
//   repairing-ci      a repair Claim that a deferred Claim's handoff note names and that links back
//                     to it on the same head (sweep/repair-handoff.mjs), over the evidence for building
//   resolving         a resolve Claim, over the evidence for reviewing
//   review-responding a review-respond Claim, over the evidence for reviewing
//   ready-to-merge    as checking: the merge gate itself checks QA, security and the
//                     head, and sends the task back when they do not hold
//   merged            a merged pull request on one of the task's own branches
//
// Two states rest on more than rank:
//
//   needs-decision    the engine asked: a Decision Request, a not-ready or
//                     empty-answer note or a wider-paths request, newer than every Claim
//   queued            the engine's own return (the newest Claim is a plan Claim
//                     released failed, expired, error, lost-race or paused), or a live Claim
//                     written after the label (a sweep ended before the move)
//
// One label rests on evidence the engine itself may add: `factory:paused`,
// when a Stage was refused before its Launcher started. `refusal` is that evidence:
// the engine's `error` check with a refusal description of the closed list
// (checks/refusal.mjs) on the build Attempt's pull request's current head, for a
// review or security Claim that is live or was released `paused` and is not newer
// than the check; for a plan or build Claim (no check), the engine's release comment
// for it with a `Refused:` line of the same list (resolve is read the same way).
// Anyone else's is no evidence.
//
// A label ranked above the evidence is a forward jump. A label below it is the
// sweep's own to move (a failed Attempt goes back), unless a Stage runs under a
// live Claim of a later state.

/**
 * @param {{
 *   issue: { number: number, comments?: object[], pulls?: object[] },
 *   rawComments?: object[],   // the comments before voiding: that the engine asked is not undone by an edit
 *   claims: Array<{ stage: string, attempt: number, released?: string, expires: string, commentId: string|number, createdAt?: string, voided?: boolean }>,
 *   statuses?: Record<string, object[]>,
 *   isEngine: (login: string) => boolean,
 *   nowMs: number,
 * }} input
 */
export function evidenceOf({
  issue,
  rawComments,
  claims,
  statuses,
  isEngine,
  nowMs,
  securityPause = () => null,
}) {
  const named = new Set(
    repairClaimsOf(repairHandoffs({ claims, comments: issue.comments, isEngine, nowMs })).map(
      (c) => c.claim,
    ),
  );
  // A repair Claim no handoff names is no evidence of anything, whoever wrote it.
  const trusted = claims.filter(
    (c) => !c.voided && (c.stage !== "ci-repair" || named.has(c.claim)),
  );
  const of = (stage) => trusted.filter((c) => c.stage === stage);
  const plan = latestPlan(issue.comments, isEngine);
  const validPlan = plan !== null && checkPlanHeader(plan.data, { trusted: true }).ok;
  const lastBuild = of("build").at(-1);
  const pull = lastBuild
    ? (issue.pulls ?? []).find(
        (p) => p.state === "OPEN" && p.branch === buildBranch(issue.number, lastBuild.attempt),
      )
    : undefined;
  const mergedPull = (issue.pulls ?? []).some(
    (p) => p.state === "MERGED" && isAttemptBranch(p.branch, issue.number),
  );

  let rank = 0;
  if (of("plan").length) rank = 2;
  if (validPlan || of("plan").some((c) => c.released === "done")) rank = 3;
  if (of("build").length) rank = 4;
  if (
    of("build").some((c) => c.released === "done") ||
    of("review").length ||
    pull?.ci === "SUCCESS"
  )
    rank = 5;
  if (
    of("review").some((c) => c.released === "done") ||
    of("resolve").some((c) => c.released === "done") ||
    (pull?.ci === "SUCCESS" &&
      resolvedNotes(issue.comments, isEngine).some((r) => r.head === pull.head)) ||
    (pull?.head &&
      engineStageCheck(statuses?.[pull.head], REVIEW_CONTEXT, isEngine)?.state === "success")
  )
    rank = 6;
  if (mergedPull) rank = 8;

  const newestClaim = Math.max(0, ...claims.map((c) => Number(c.commentId)));
  const asked = (rawComments ?? issue.comments ?? []).some(
    (c) =>
      isEngine(c.author) &&
      Number(c.id) > newestClaim &&
      (parseDecisionRequest(c.body) !== null || NOT_READY.test(String(c.body))),
  );
  const live = trusted.filter((c) => c.released === undefined);
  const running = live.filter((c) => Date.parse(c.expires) > nowMs);

  // The refusal of a Stage on the pull request's current head: the engine's check, and a
  // Claim of that Stage it answers (live, or released `paused` by the pause it caused).
  let refusal = null;
  for (const [stage, context] of [
    ["review", REVIEW_CONTEXT],
    ["security", SECURITY_CONTEXT],
  ]) {
    if (!pull?.head || refusal) continue;
    const check = engineStageCheck(statuses?.[pull.head], context, isEngine);
    const claim = of(stage).at(-1);
    if (!claim || (claim.released !== undefined && claim.released !== "paused")) continue;
    // A check older than the Claim is an earlier run's, not this Claim's answer.
    const value = checkRefusal(check, claim);
    const stands = stage === "security" ? securityPause(claim, value !== null) : null;
    if (stands ?? value !== null) refusal = { stage, value };
  }

  // A plan or build Stage has no check: its Claim's release comment carries the refusal
  // (claims/release.mjs `Refused:`), written by the engine for that Claim and Stage.
  for (const stage of ["plan", "build", "review-respond", "resolve", "ci-repair"]) {
    const claim = of(stage).at(-1);
    if (refusal || !claim) continue;
    if (claim.released !== undefined && claim.released !== "paused") continue;
    // A resume goes back to the build Stage, so a repair Claim is never superseded by a newer repair
    // Claim: left counting, its old refusal would keep any later engine-actor pause.
    if (stage === "ci-repair" && !(issue.labels ?? []).includes("factory:repairing-ci")) continue;
    const value = releaseRefusal(
      { comments: rawComments ?? issue.comments ?? [] },
      claim,
      isEngine,
    );
    if (value) refusal = { stage, value };
  }

  // A security hold's record of the engine's, after the latest restart: a restart ends every hold.
  const restart = Math.max(
    0,
    ...restartsOf(issue.comments, isEngine).map((r) => Number(r.commentId)),
  );
  const hold = holdRecordsOf(issue.comments, isEngine, restart).some((r) => !r.ended);

  return {
    rank,
    // The engine's refusal evidence for `factory:paused`: `{ stage, value }` or null.
    refusal,
    // Whether a security hold's record stands, the other evidence for `factory:paused`.
    hold,
    // The state to put a wrong label back to. Where the engine asked and nothing has
    // run since, that is needs-decision: restoring it, not escalating.
    target: asked
      ? "needs-decision"
      : running.some((c) => c.stage === "ci-repair")
        ? "repairing-ci"
        : running.some((c) => c.stage === "resolve")
          ? "resolving"
          : running.some((c) => c.stage === "review-respond")
            ? "review-responding"
            : (STATE_OF_RANK[rank] ?? null),
    asked,
    // A Claim of the engine's was edited by someone else: the sweep expires it, and
    // the label is not judged until it has.
    voided: claims.some((c) => c.voided),

    /** Whether the evidence supports `state` as the issue's label, set at `at`. */
    supports(state, at) {
      if (state === "needs-decision") return asked || wider(issue, isEngine, newestClaim);
      const written = (c) => (c.createdAt ? Date.parse(c.createdAt) : 0);
      if (state === "queued") {
        // A live Claim older than the label means a Stage is running: not the engine's move.
        if (at !== undefined && running.some((c) => written(c) <= Date.parse(at))) return false;
        if (running.length) return true;
        const newest = claims.at(-1);
        return (
          newest !== undefined &&
          newest.stage === "plan" &&
          ["failed", "expired", "error", "lost-race", "paused"].includes(
            newest.voided ? "expired" : (newest.released ?? ""),
          )
        );
      }
      const need = NEEDS[state];
      if (need === undefined || rank < need) return false;
      if (state === "resolving" && of("resolve").length === 0) return false;
      if (state === "review-responding" && of("review-respond").length === 0) return false;
      if (state === "repairing-ci" && of("ci-repair").length === 0) return false;
      // A repair is running: the label behind it is the repair's to replace.
      if (state !== "repairing-ci" && running.some((c) => c.stage === "ci-repair")) return false;
      // A Stage running under a live Claim of a later state: the label is behind it.
      return !running.some((c) => (STAGE_RANK[c.stage] ?? 0) > need);
    },
  };
}

/** A wider-paths request the engine wrote after the newest Claim. */
function wider(issue, isEngine, newestClaim) {
  return (issue.comments ?? []).some(
    (c) =>
      isEngine(c.author) && Number(c.id) > newestClaim && WIDER_PATHS_REQUEST.test(String(c.body)),
  );
}
