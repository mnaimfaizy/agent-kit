// Entering a spec that has sub-issues: the markers, the comments and the rules the
// sweep and its shell share. Pure: no IO.
//
// See ADR 0056.

import { restartsOf } from "../labels/revert.mjs";
import { stateMoves } from "../labels/timeline.mjs";
import { applyVoid } from "../labels/voided.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";
import { hasNote, noteMarker } from "./markers.mjs";
import { PAUSED_LABEL, SPEC_LABEL, stateLabel, stateOfLabel } from "./states.mjs";

const SPEC_ENTERED_RE = new RegExp(
  `^<!-- factory:note${VERSION_PATTERN} reason=spec-entered children=((?:[0-9]+(?:,[0-9]+)*)?) -->`,
);

const SPEC_ON_TASK_REASON = "spec-label-on-task";

export const SPEC_ON_TASK_MESSAGE = `${SPEC_LABEL} is ignored while this issue has a Factory state: the task goes on as it was.`;

const hasState = (labels) => (labels ?? []).some((l) => stateOfLabel(l) !== null);

/** Whether a person marked the issue as a spec and it is no task: the mark takes effect then. */
export const isMarkedSpec = (issue) =>
  (issue.labels ?? []).includes(SPEC_LABEL) && !hasState(issue.labels);

/** The one list the engine leaves on a spec it entered, naming the sub-issues it queued. */
export function renderSpecEnteredComment(children) {
  const queued = children.length
    ? [
        `The Factory took on this spec and queued ${children.length} sub-issue${children.length === 1 ? "" : "s"}:`,
        "",
        ...children.map((n) => `- #${n}`),
      ]
    : ["The Factory took on this spec. No sub-issue was left to queue."];
  return [
    `<!-- factory:note${VERSION_TOKEN} reason=spec-entered children=${children.join(",")} -->`,
    ...queued,
    "",
    `A sub-issue added from now on is not queued: add \`${stateLabel("queued")}\` to it yourself.`,
  ].join("\n");
}

/** What a spec's list names, or null when the body is none: `{ children: number[] }`. */
export function parseSpecEntered(body) {
  const match = SPEC_ENTERED_RE.exec(String(body ?? ""));
  if (!match) return null;
  return { children: match[1] ? match[1].split(",").map(Number) : [] };
}

/** The engine's own, unedited list on an issue, or null when the spec was not entered. */
export function specEntry(comments, isEngine) {
  return (
    applyVoid({ comments }, isEngine)
      .comments.filter((c) => isEngine(c.author))
      .map((c) => parseSpecEntered(c.body))
      .find(Boolean) ?? null
  );
}

/** Whether the sweep has yet to enter this spec, so its sub-issues must be read. */
export const awaitsEntry = (issue, isEngine) =>
  isMarkedSpec(issue) &&
  issue.state !== "CLOSED" &&
  !issue.labels.includes(PAUSED_LABEL) &&
  (issue.subIssueCount ?? 0) > 0 &&
  specEntry(issue.comments, isEngine) === null;

/**
 * The engine's own `factory:queued` on a sub-issue, not yet taken as a move: the move,
 * or null. It needs the parent's evidence, since nothing on the sub-issue supports it.
 */
export function engineQueued(issue, isEngine) {
  if (issue.parent === undefined || !(issue.labels ?? []).includes(stateLabel("queued")))
    return null;
  const move = stateMoves(issue.timeline).get(stateLabel("queued"));
  if (!move || move.from !== null || !isEngine(move.actor)) return null;
  return move;
}

/**
 * Whether the engine's `factory:queued` on a sub-issue is its spec's entry: the sweep took
 * it as one already, the parent's list names the sub-issue, or the parent is marked and
 * not listed yet (a sweep that stopped half way). A parent that could not be read counts,
 * so a failed read never undoes an entry.
 */
export function queuedByEntry(issue, { parent, isEngine }) {
  const move = engineQueued(issue, isEngine);
  if (!move) return false;
  if (restartsOf(issue.comments, isEngine).some((r) => r.at === move.at)) return true;
  if (parent === undefined) return false;
  if (parent.error) return true;
  const entry = specEntry(parent.comments, isEngine);
  return entry ? entry.children.includes(issue.number) : isMarkedSpec(parent);
}

/** The note a task carrying `factory:spec` gets, once. */
export const renderSpecOnTaskNote = () =>
  `${noteMarker(SPEC_ON_TASK_REASON)}\n\`${SPEC_LABEL}\` is ignored while this issue has a Factory state: the task goes on as it was. To make it a spec, remove its Factory state label first.`;

export const saidSpecOnTask = (comments, isEngine) =>
  (comments ?? []).some((c) => isEngine(c.author) && hasNote(c.body, SPEC_ON_TASK_REASON));
