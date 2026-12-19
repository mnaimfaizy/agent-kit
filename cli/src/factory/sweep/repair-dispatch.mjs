// Each write is ordered so a sweep that ends after any one leaves records the next sweep resumes from by identifier: it never writes a second repair Claim for an origin, so there is never a second writer on the pinned head.

import {
  renderClaimMarker,
  parseHandoffNote,
  parseRepairLink,
  renderHandoffNote,
  renderRepairLink,
} from "./markers.mjs";
import { STAGE_OF_STATE } from "./states.mjs";

/** The built-in rounds; a configured value only tightens them (`Math.min`). */
export const REPAIR_ROUNDS_PER_ATTEMPT = 1;
export const REPAIR_ROUNDS_PER_TASK = 2;

const PINNED_HEAD = /^[0-9a-f]{40}$/;
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const tightenRounds = (builtIn, given) =>
  Number.isSafeInteger(given) && given >= 1 ? Math.min(builtIn, given) : builtIn;

/**
 * Decide whether a red head goes to a repair, and if so write the whole handoff.
 *
 * @returns {{ kind: "rebuild", why: string } | { kind: "handoff", actions: object[] }}
 *   `rebuild` leaves the caller's old path (one failed Attempt, back to `planned`) untouched.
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
  admit,
  nowMs = Date.now(),
}) {
  if (!Array.isArray(claims)) throw new Error("repair dispatch: claims is not a list");
  if (!isRecord(cfg)) throw new Error("repair dispatch: cfg is not an object");
  // Only a literal `true` turns it on: any other value reads as off.
  if (cfg.ci_repair?.enabled !== true) return { kind: "rebuild", why: "off" };
  if (supported !== true) return { kind: "rebuild", why: "unsupported" };
  // The head and the pull request number pin the repair; a fact left out is a refusal, not a match.
  if (
    !isRecord(pull) ||
    pull.state !== "OPEN" ||
    !PINNED_HEAD.test(String(pull.head)) ||
    !Number.isSafeInteger(pull.number)
  )
    return { kind: "rebuild", why: "no-pin" };
  if (!isRecord(origin) || typeof origin.claim !== "string")
    return { kind: "rebuild", why: "no-pin" };

  const byId = new Map((comments ?? []).map((c) => [String(c.id), c]));
  const repairs = claims
    .filter((c) => c.stage === "ci-repair" && !c.voided)
    .map((c) => ({ claim: c, link: parseRepairLink(byId.get(String(c.commentId))?.body) }))
    .filter((r) => r.link);
  const live = (c) => c.released === undefined && Date.parse(c.expires) > nowMs;

  const own = repairs.filter((r) => r.link.origin === origin.claim);
  const resumable = own.find((r) => r.link.head === pull.head && live(r.claim));
  if (own.length > 0 && !resumable) return { kind: "rebuild", why: "round-used" };

  if (!resumable) {
    if (repairs.some((r) => live(r.claim))) return { kind: "rebuild", why: "busy" };
    // A Claim that lost a race wrote nothing and costs no round; one origin is one round.
    const rounds = new Map();
    for (const r of repairs)
      if (r.claim.released !== "lost-race") rounds.set(r.link.origin, r.claim.attempt);
    const perAttempt = [...rounds.values()].filter((attempt) => attempt === origin.attempt).length;
    if (perAttempt >= tightenRounds(REPAIR_ROUNDS_PER_ATTEMPT, cfg.ci_repair.rounds_per_attempt))
      return { kind: "rebuild", why: "round-used" };
    if (rounds.size >= tightenRounds(REPAIR_ROUNDS_PER_TASK, cfg.ci_repair.rounds_per_task))
      return { kind: "rebuild", why: "round-limit" };
    if (admit() !== true) return { kind: "rebuild", why: "budget" };
  }

  const actions = [];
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
  );
  return { kind: "handoff", actions };
}

/**
 * A task whose originating Claim was released `deferred` but whose label was not moved: the sweep
 * that wrote the release ended before the move. The writer moves it; the readers do not.
 */
export function repairLabelMove({ issueNumber, state, handoffs }) {
  const waiting = handoffs.find(
    (h) =>
      h.repair &&
      (h.status === "pending" || h.status === "settled") &&
      STAGE_OF_STATE[state] === h.origin.stage,
  );
  if (!waiting || state === "repairing-ci") return null;
  return {
    type: "set-state",
    issue: issueNumber,
    from: state,
    to: "repairing-ci",
    reason: "repair-handoff",
  };
}
