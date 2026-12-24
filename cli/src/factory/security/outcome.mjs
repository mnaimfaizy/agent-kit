// What the sweep does with one security run, from the facts it read about it.
// Pure, so every combination of facts can be enumerated by a static test, and
// the sweep stays the only place that reads GitHub. Holds compose: each one
// whose condition holds stands, beside the others.
// See ADR 0035

export const EXECUTIONS = Object.freeze([
  "running",
  "refused",
  "ended",
  "before-launcher",
  "completed",
  "incomplete",
]);
export const POLICIES = Object.freeze(["none", "pass", "fixed", "suggest", "held"]);
export const DELIVERIES = Object.freeze(["not-required", "confirmed", "unconfirmed"]);
export const AUTHORITIES = Object.freeze(["creator", "attributed", "unattributed"]);
export const SPENDINGS = Object.freeze(["known", "unknown"]);
export const HOLDS = Object.freeze(["technical", "delivery", "unattributed", "usage"]);

/**
 * The outcome of one security run.
 * @param {{ execution: string, policy: string, delivery: string, authority: string, spending: string,
 *   disagree?: boolean, previousRetry?: boolean, qaFailed?: boolean }} facts
 *   The five facts, and three side inputs: two trusted records of the Claim
 *   disagree; the run before it on this head was a free retry; the engine's
 *   QA check on the same head failed.
 * @returns {{ action: string | null, holds: string[] }} `action` is one of
 *   `wait`, `refusal-pause`, `release-ended`, `retry`, `progress`, `fix-head`,
 *   `decision-request`, `failed-check`, `needs-decision` or `qa-failed-check`,
 *   and null when a hold stands; only `refusal-pause` may stand beside a hold.
 */
export function securityOutcome({
  execution,
  policy,
  delivery,
  authority,
  spending,
  disagree = false,
  previousRetry = false,
  qaFailed = false,
}) {
  const usage = spending === "unknown" ? ["usage"] : [];
  // The Usage hold pauses the task: no move waits behind it but the refusal pause.
  const act = (action) => (usage.length ? { action: null, holds: usage } : { action, holds: [] });
  if (execution === "running") return act("wait");
  if (execution === "refused") return { action: "refusal-pause", holds: usage };
  if (execution === "ended") return act("release-ended");

  const deliveryInForce = delivery !== "not-required";
  const authorityInForce = authority !== "creator";
  let technical =
    deliveryInForce !== authorityInForce ||
    (execution === "completed") !== (policy !== "none") ||
    disagree ||
    (deliveryInForce && (policy === "fixed" || policy === "suggest"));
  const deliveryHold = delivery === "unconfirmed";
  const unattributed = authority === "unattributed";
  const retry =
    execution === "before-launcher" &&
    !previousRetry &&
    !technical &&
    !deliveryHold &&
    !unattributed;
  technical ||= execution === "incomplete" || (execution === "before-launcher" && !retry);
  // A failed QA check on the same head is an ending on purpose, so no Technical hold is taken.
  if (qaFailed) technical = false;

  const holds = [
    ...(technical ? ["technical"] : []),
    ...(deliveryHold ? ["delivery"] : []),
    ...(unattributed ? ["unattributed"] : []),
    ...usage,
  ];
  if (holds.length > usage.length) return { action: null, holds };
  if (qaFailed) return act("qa-failed-check");
  if (retry) return act("retry");
  if (policy === "pass") return act("progress");
  if (policy === "fixed") return act("fix-head");
  if (policy === "suggest") return act("decision-request");
  if (policy === "held" && delivery === "not-required") return act("failed-check");
  if (policy === "held" && delivery === "confirmed") return act("needs-decision");
  // A guard: the rows above leave nothing, and a run is never let through unjudged.
  return { action: null, holds: ["technical", ...usage], guard: true };
}
