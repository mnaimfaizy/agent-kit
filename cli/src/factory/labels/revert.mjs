// The comments the label reconciliation leaves, and the markers that find them
// again. Every one is the engine's own comment, found by marker, and a marker in
// anyone else's comment is nothing. Pure.
//
//   <!-- factory:revert v=1 label=<label> count=<n> actor=<login> at=<ISO> -->
//       one comment per issue per wrong label, edited in place: the count of
//       reverts and the latest actor. `at` is the offending event's time, so a
//       revert that is retried is not counted twice.
//   <!-- factory:restart v=1 at=<ISO> kind=<move> actor=<login> -->
//       a Human move that starts the Attempts again: only Claims written after
//       this comment count.
//   <!-- factory:trigger-refused v=1 -->
//       an `agent:*` Trigger label taken off a Factory issue, said once.

import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";
import { ALLOWED_MOVES } from "./moves.mjs";

const MARKER_VALUE = "[A-Za-z0-9._:+-]+";
const REVERT = new RegExp(
  `^<!-- factory:revert${VERSION_PATTERN} label=(${MARKER_VALUE}) count=([1-9][0-9]*) actor=(${MARKER_VALUE}) at=(${MARKER_VALUE}) -->`,
);
const RESTART = new RegExp(
  `^<!-- factory:restart${VERSION_PATTERN} at=(${MARKER_VALUE}) kind=(${MARKER_VALUE}) actor=(${MARKER_VALUE}) -->`,
);

/** What a Trigger-refused comment starts with: this version's marker. The previous one has no `v`. */
export const TRIGGER_REFUSED_MARKER = `<!-- factory:trigger-refused${VERSION_TOKEN} -->`;
const PREVIOUS_TRIGGER_REFUSED_MARKER = "<!-- factory:trigger-refused -->";

/** Whether a comment body is a Trigger-refused note, of this version or the previous one. */
export const isTriggerRefused = (body) =>
  [TRIGGER_REFUSED_MARKER, PREVIOUS_TRIGGER_REFUSED_MARKER].some((m) =>
    String(body ?? "").startsWith(m),
  );

/** A login as one plain marker value: anything else becomes `_`. */
export function plain(login) {
  return String(login ?? "unknown").replace(/[^A-Za-z0-9._:+-]/g, "_") || "unknown";
}

/** The revert comment, for `label` reverted `count` times, the latest by `actor` at `at`. */
export function renderRevert({ label, count, actor, at, target }) {
  const back = target ? `back to \`${target}\`` : "off the issue: the evidence supports no state";
  return [
    `<!-- factory:revert${VERSION_TOKEN} label=${label} count=${count} actor=${plain(actor)} at=${at} -->`,
    `The Factory reverted a label move: \`${label}\` was set by ${plain(actor)} and the evidence on this issue does not support it, so it was moved ${back}. ` +
      `Reverted ${count} time${count === 1 ? "" : "s"}; this comment shows the latest actor.`,
    "",
    ALLOWED_MOVES,
  ].join("\n");
}

/** `{ label, count, actor, at }` of a revert comment, or null. */
export function parseRevert(body) {
  const m = REVERT.exec(String(body ?? ""));
  return m ? { label: m[1], count: Number(m[2]), actor: m[3], at: m[4] } : null;
}

/** The revert comment the engine left for `label`, or null: `{ commentId, label, count, actor, at }`. */
export function findRevert(comments, isEngine, label) {
  let best = null;
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const revert = parseRevert(comment.body);
    if (revert?.label === label) best = { ...revert, commentId: comment.id };
  }
  return best;
}

export const renderRestart = ({ at, kind, actor }) =>
  `<!-- factory:restart${VERSION_TOKEN} at=${at} kind=${kind} actor=${plain(actor)} -->\nThe Factory took a ${kind} by ${plain(actor)} as a Human move: its Claims are released and its Attempts start again.`;

/** The restart markers the engine wrote: `[{ commentId, at, kind }]`, oldest first. */
export function restartsOf(comments, isEngine) {
  const out = [];
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const m = RESTART.exec(String(comment.body ?? ""));
    if (m) out.push({ commentId: comment.id, at: m[1], kind: m[2] });
  }
  return out;
}

/** The refusal of Trigger labels, naming them. */
export const renderTriggerRefused = (labels) =>
  `${TRIGGER_REFUSED_MARKER}\nThis issue carries a Factory label, so the Factory runs its Stages itself and takes a pipeline Trigger label off: ${labels.map((l) => `\`${l}\``).join(", ")} was removed and started nothing here. ` +
  "To run a pipeline flow by hand, use an issue without a `factory:*` label.";
