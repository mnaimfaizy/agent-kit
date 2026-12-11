// The seven Human moves. A person with write access may move a Factory
// label in exactly these ways; every other move is reverted. Pure.
//
// See ADR 0038.

/**
 * Moves a person may make to a state label, by the state they came from. All the Human moves:
 *
 *   enter               add `factory:queued` to an issue with no Factory state
 *   enter a spec        add `factory:spec` (the sweep queues its sub-issues)
 *   pause / unpause     add or remove `factory:paused`
 *   needs-decision      set `factory:needs-decision` from any state (Claim released)
 *   answer              `factory:needs-decision` -> `factory:queued`
 *   restart             `factory:queued` from any non-terminal state
 *                       (Claim released, Attempts reset)
 *   withdraw            remove every factory label. No label read finds the issue
 *                       afterwards, so its Claim is released when the task is entered
 *                       again (docs/factory/labels.md, Limits)
 *
 * No forward jump is a Human move: a person who wants to merge merges.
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
