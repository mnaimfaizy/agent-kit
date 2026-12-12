// The Human moves of a state label (docs/factory/labels.md). A person with write
// access may move a Factory state label in exactly these ways; every other move is reverted. Pure.

/**
 * The move a person made to a state label, by the state they came from, or null when it is no
 * Human move. The modifier labels are judged in reconcile.mjs, not here. No forward jump is a
 * Human move: a person who wants to merge merges.
 */
export function humanMoveKind({ from, to, terminal = false }) {
  if (to === "needs-decision")
    return from === null || from === "merged" || terminal ? null : "needs-decision";
  if (to !== "queued") return null;
  if (terminal || from === "merged") return null;
  if (from === null) return "enter";
  if (from === "needs-decision") return "answer";
  return "restart";
}

/** The words of the allowed moves, for the revert comment. */
export const ALLOWED_MOVES =
  "A person with write access may: add `factory:queued` to an issue with no Factory state; " +
  "add `factory:spec` to enter a spec; add or remove `factory:paused`; set `factory:needs-decision`; swap `factory:needs-decision` " +
  "for `factory:queued` once answered; set `factory:queued` to restart (Attempts start again); " +
  "or remove every factory label to withdraw.";
