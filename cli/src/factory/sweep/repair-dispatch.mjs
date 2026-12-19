// Each write is ordered so a sweep that ends after any one leaves records the next sweep resumes from by identifier: it never writes a second repair Claim for an origin, so there is never a second writer on the pinned head.

import {
  renderClaimMarker,
  parseHandoffNote,
  parseRepairLink,
  renderHandoffNote,
  renderRepairLink,
} from "./markers.mjs";
import { releaseRefusal } from "./refusal-pause.mjs";
import { STAGE_OF_STATE } from "./states.mjs";

/** The built-in rounds; a configured value only tightens them (`Math.min`). */
export const REPAIR_ROUNDS_PER_ATTEMPT = 1;
export const REPAIR_ROUNDS_PER_TASK = 2;

/**
 * The build Attempt an originating Claim worked on: its own for a build, else the newest build
 * Attempt before it. Rounds are counted against it, so a resolution's repair is a round of the build
 * Attempt whose pull request it repairs.
 */
export const buildAttemptOf = (claims, origin) =>
  origin.stage === "build"
    ? origin.attempt
    : claims
        .filter((c) => c.stage === "build" && Number(c.commentId) < Number(origin.commentId))
        .at(-1)?.attempt;

const PINNED_HEAD = /^[0-9a-f]{40}$/;
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const tightenRounds = (builtIn, given) =>
  Number.isSafeInteger(given) && given >= 1 ? Math.min(builtIn, given) : builtIn;

const repairsOf = (claims, comments) => {
  const byId = new Map((comments ?? []).map((c) => [String(c.id), c]));
  return claims
    .filter((c) => c.stage === "ci-repair" && !c.voided)
    .map((c) => ({ claim: c, link: parseRepairLink(byId.get(String(c.commentId))?.body) }))
    .filter((r) => r.link);
};
/** The Stage starts last, after the label move, as every other Stage does. */
const startRepair = (issue, claim, attempt) => ({
  type: "start-stage",
  issue: issue.number,
  stage: "ci-repair",
  attempt,
  claim,
});

/** A release that costs nothing: the repair Claim never ran. */
export const strayRelease = (issue, claim) => [
  { type: "cancel-stage", issue: issue.number, stage: "ci-repair", claim: claim.claim },
  { type: "release", issue: issue.number, commentId: claim.commentId, reason: "lost-race" },
];

const isLive = (c, nowMs) => c.released === undefined && Date.parse(c.expires) > nowMs;

/**
 * The live repair Claims linked to an originating Claim that is not released `deferred`: a handoff
 * that was begun and never finished. Nothing ran for them, so the caller releases them `lost-race`,
 * which costs no round and no Attempt.
 */
export function strayRepairClaims({ claims, comments, origin, nowMs = Date.now() }) {
  return repairsOf(claims, comments)
    .filter((r) => r.link.origin === origin.claim && isLive(r.claim, nowMs))
    .map((r) => r.claim);
}

/**
 * Decide whether a red head goes to a repair, and if so write the whole handoff.
 *
 * `failedNote` is the body of the `ci-failed` note this head still lacks, or null: it is written
 * first, so a handoff that ends early still leaves the failed checks for the next Attempt's brief.
 *
 * @returns {{ kind: "rebuild", why: string, strays: object[] } | { kind: "handoff", actions: object[] }}
 *   `rebuild` leaves the caller's old path (one failed Attempt, back to `planned`) untouched; `strays` are
 *   the live repair Claims of this origin the caller must release.
 */
export function repairHandoffPlan({
  issue,
  origin,
  pull,
  claims,
  comments,
  isEngine,
  cfg,
  supported,
  fromState,
  newRepairClaim,
  failedNote = null,
  admit,
  nowMs = Date.now(),
}) {
  if (!Array.isArray(claims)) throw new Error("repair dispatch: claims is not a list");
  if (!isRecord(cfg)) throw new Error("repair dispatch: cfg is not an object");
  const strays = isRecord(origin) ? strayRepairClaims({ claims, comments, origin, nowMs }) : [];
  const rebuild = (why) => ({ kind: "rebuild", why, strays });
  // Only a literal `true` turns it on: any other value reads as off.
  if (cfg.ci_repair?.enabled !== true) return rebuild("off");
  if (supported !== true) return rebuild("unsupported");
  // The head and the pull request number pin the repair; a fact left out is a refusal, not a match.
  if (
    !isRecord(pull) ||
    pull.state !== "OPEN" ||
    !PINNED_HEAD.test(String(pull.head)) ||
    !Number.isSafeInteger(pull.number)
  )
    return rebuild("no-pin");
  if (typeof origin.claim !== "string") return rebuild("no-pin");

  const repairs = repairsOf(claims, comments);
  const originOf = new Map(claims.map((c) => [c.claim, c]));
  // A round is spent only once its origin was released `deferred`: a Claim written and abandoned
  // before that ran nothing, whatever released it. An origin that cannot be found counts as spent.
  const spent = (r) => {
    const o = originOf.get(r.link.origin);
    return !o || o.released === "deferred";
  };

  const own = repairs.filter((r) => r.link.origin === origin.claim && isLive(r.claim, nowMs));
  const resumable = own.find((r) => r.link.head === pull.head);
  // A live Claim for another head is a stale writer: it is released and a new one written.
  const stale = own.filter((r) => r !== resumable).map((r) => r.claim);

  if (!resumable) {
    if (repairs.some((r) => r.link.origin !== origin.claim && isLive(r.claim, nowMs)))
      return rebuild("busy");
    // A Claim that lost a race wrote nothing and costs no round; one origin is one round. A repair
    // paused for a refusal the engine itself wrote never started its agent, so it costs none either.
    const refused = (r) =>
      r.claim.released === "paused" && releaseRefusal({ comments }, r.claim, isEngine) !== null;
    const rounds = new Map();
    for (const r of repairs)
      if (r.claim.released !== "lost-race" && !refused(r) && spent(r))
        rounds.set(
          r.link.origin,
          originOf.has(r.link.origin)
            ? buildAttemptOf(claims, originOf.get(r.link.origin))
            : undefined,
        );
    const thisAttempt = buildAttemptOf(claims, origin);
    const perAttempt = [...rounds.values()].filter((attempt) => attempt === thisAttempt).length;
    if (perAttempt >= tightenRounds(REPAIR_ROUNDS_PER_ATTEMPT, cfg.ci_repair.rounds_per_attempt))
      return rebuild("round-used");
    if (rounds.size >= tightenRounds(REPAIR_ROUNDS_PER_TASK, cfg.ci_repair.rounds_per_task))
      return rebuild("round-limit");
    if (admit() !== true) return rebuild("budget");
  }

  const actions = [];
  if (failedNote) actions.push({ type: "comment", issue: issue.number, body: failedNote });
  for (const claim of stale) actions.push(...strayRelease(issue, claim));
  let repairId;
  if (resumable) {
    repairId = resumable.claim.claim;
  } else {
    const claim = { ...newRepairClaim(), stage: "ci-repair", attempt: origin.attempt };
    repairId = claim.claim;
    actions.push({
      type: "claim",
      issue: issue.number,
      claim,
      body: `${renderClaimMarker(claim)}\n${renderRepairLink({ origin: origin.claim, head: pull.head })}\nFactory claim: ci-repair stage, attempt ${claim.attempt}, run ${claim.run}. Expires ${claim.expires}.`,
    });
  }
  const noted = (comments ?? []).some((c) => {
    if (!isEngine(c.author) || c.voided) return false;
    const n = parseHandoffNote(c.body);
    return n?.claim === origin.claim && n.repair === repairId && n.head === pull.head;
  });
  if (!noted)
    actions.push({
      type: "comment",
      issue: issue.number,
      body: renderHandoffNote({ claim: origin.claim, repair: repairId, head: pull.head }),
    });
  actions.push(
    { type: "release", issue: issue.number, commentId: origin.commentId, reason: "deferred" },
    {
      type: "set-state",
      issue: issue.number,
      from: fromState,
      to: "repairing-ci",
      reason: "repair-handoff",
    },
    startRepair(issue, repairId, origin.attempt),
  );
  return { kind: "handoff", actions };
}

/**
 * A task whose originating Claim was released `deferred` but whose label was not moved: the sweep
 * that wrote the release ended before the move. The writer moves it (and then starts the Stage); the
 * readers do not.
 */
export function repairLabelMove({ issue, state, handoffs, claims }) {
  // Only the newest Claim of the state's stage can have left its label behind: an older handoff of
  // the same stage is history, and a later Claim that ended in the crash window is not a repair's.
  const newest = (claims ?? [])
    .filter((c) => !c.voided && c.stage === STAGE_OF_STATE[state])
    .at(-1);
  const waiting = handoffs.find(
    (h) =>
      newest &&
      h.origin.claim === newest.claim &&
      h.repair &&
      (h.status === "pending" || h.status === "settled") &&
      STAGE_OF_STATE[state] === h.origin.stage,
  );
  if (!waiting || state === "repairing-ci") return [];
  const move = {
    type: "set-state",
    issue: issue.number,
    from: state,
    to: "repairing-ci",
    reason: "repair-handoff",
  };
  // The Stage never started if the move did not land, so it starts after it; one already settled is only moved.
  return waiting.status === "pending"
    ? [move, startRepair(issue, waiting.repair.claim, waiting.repair.attempt)]
    : [move];
}
