// A spec that has sub-issues, entered and closed out: the markers, the comments and the
// rules the sweep and its shell share. Pure: no IO.
//
// See ADR 0056.

import { checkPlanHeader } from "../checks/plan-header.mjs";
import { restartsOf } from "../labels/revert.mjs";
import { markerMove, stateMoves } from "../labels/timeline.mjs";
import { applyVoid, editedByOther } from "../labels/voided.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";
import { hasNote, noteMarker } from "./markers.mjs";
import { parseChildMarker, parseSplitComment } from "./split.mjs";
import { PAUSED_LABEL, SPEC_LABEL, stateLabel, stateOfLabel } from "./states.mjs";

const SPEC_ENTERED_RE = new RegExp(
  `^<!-- factory:note${VERSION_PATTERN} reason=spec-entered children=((?:[0-9]+(?:,[0-9]+)*)?) -->`,
);

export const SPEC_ON_TASK_REASON = "spec-label-on-task";
const INCOMPLETE_REASON = "spec-incomplete";

const IGNORED = "is ignored while this issue has a Factory state: the task goes on as it was.";

export const SPEC_ON_TASK_MESSAGE = `${SPEC_LABEL} ${IGNORED}`;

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

/**
 * The engine's own, unedited list on an issue, or null when the spec was not entered. A split's
 * list counts as an entry: it names the sub-issues the engine queued, so the parent of a Spec
 * plan is never entered again over children that may since have been withdrawn.
 */
export function specEntry(comments, isEngine) {
  const lists = applyVoid({ comments }, isEngine).comments.filter((c) => isEngine(c.author));
  return (
    lists.map((c) => parseSpecEntered(c.body)).find(Boolean) ??
    lists.map((c) => parseSplitComment(c.body)).find(Boolean) ??
    null
  );
}

/**
 * Whether an issue is in a Spec plan: it carries `factory:spec` with no sub-issues (or the
 * split of its plan, left half done), is no sub-issue itself, and is in `planning` or `queued`
 * since the label was added. A task a person marked later is left running: the label is ignored.
 */
export function isSpecPlan(issue, isEngine) {
  const labels = issue.labels ?? [];
  if (!labels.includes(SPEC_LABEL) || issue.parent !== undefined) return false;
  if (issue.subIssueCount !== 0) {
    const split = (issue.comments ?? []).some(
      (c) => isEngine(c.author) && parseSplitComment(c.body) !== null,
    );
    if (!split) return false;
  }
  const states = labels.filter((l) => stateOfLabel(l) !== null);
  if (states.length !== 1 || !["planning", "queued"].includes(stateOfLabel(states[0]))) {
    return false;
  }
  const marked = markerMove(issue.timeline, SPEC_LABEL);
  const moved = stateMoves(issue.timeline).get(states[0]);
  return (
    marked?.kind === "labeled" && Boolean(moved) && Date.parse(marked.at) <= Date.parse(moved.at)
  );
}

/** Whether the sweep starts a Spec plan for this issue: marked, open, running, no sub-issues. */
export const needsSpecPlan = (issue, isEngine) =>
  isMarkedSpec(issue) &&
  issue.state !== "CLOSED" &&
  !issue.labels.includes(PAUSED_LABEL) &&
  issue.subIssueCount === 0 &&
  issue.parent === undefined &&
  // A split whose children are gone is still a split: the spec is not planned again.
  specEntry(issue.comments, isEngine) === null;

/** Whether the sweep enters or closes out this spec, so its sub-issues must be read. */
export const isTendedSpec = (issue) =>
  isMarkedSpec(issue) &&
  issue.state !== "CLOSED" &&
  !issue.labels.includes(PAUSED_LABEL) &&
  (issue.subIssueCount ?? 0) > 0;

/**
 * Whether the sweep must know if a sub-issue's parent is a Spec issue: the sub-issue is
 * marked as a spec itself, or a plan of it splits. One with the child marker needs no read.
 */
export function needsSpecParent(issue, isEngine) {
  if (issue.parent === undefined || parseChildMarker(issue.body)) return false;
  const labels = issue.labels ?? [];
  if (labels.includes(SPEC_LABEL)) return true;
  if (!["planning", "queued"].some((s) => labels.includes(stateLabel(s)))) return false;
  const plan = latestPlan(applyVoid(issue, isEngine).comments, isEngine);
  const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
  return Boolean(checked?.ok && checked.header.split?.length);
}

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
  `${noteMarker(SPEC_ON_TASK_REASON)}\n\`${SPEC_LABEL}\` ${IGNORED} To make it a spec, remove its Factory state label first.`;

const saidNote = (comments, isEngine, reason) =>
  (comments ?? []).some((c) => isEngine(c.author) && hasNote(c.body, reason));

export function saidSpecOnTask(comments, isEngine) {
  return saidNote(comments, isEngine, SPEC_ON_TASK_REASON);
}

const parseList = (body) => parseSpecEntered(body) ?? parseSplitComment(body);

/** The sub-issues the engine's own, unedited lists on a spec name: its entry's and a split's. */
function listedOn(comments, isEngine) {
  return applyVoid({ comments }, isEngine)
    .comments.filter((c) => isEngine(c.author))
    .flatMap((c) => parseList(c.body)?.children ?? []);
}

/**
 * Whether someone else edited one of the engine's lists. The spec is then listed again, so
 * the new list alone must not close it.
 */
export const editedList = (comments, isEngine) =>
  comments.some((c) => isEngine(c.author) && editedByOther(c) && parseList(c.body) !== null);

/**
 * Whether a closed sub-issue may be merged with that not yet recorded: it is in
 * `ready-to-merge`, and the sweep's own read does not show it closed with no merged pull
 * request on its own branch, the only kind the gate records.
 */
const awaitsRecord = (child, read) =>
  (child.labels ?? []).includes(stateLabel("ready-to-merge")) &&
  (read?.state !== "CLOSED" ||
    (read.pulls ?? []).some(
      (p) => p.state === "MERGED" && p.branch.startsWith(`factory/${child.number}/attempt-`),
    ));

/**
 * Where a spec's sub-issues stand: `{ complete, merged, unmerged }`, `unmerged` naming those
 * closed that still need a merge. `recorded` holds the ones this sweep records as merged.
 */
export function specProgress({ children, comments, isEngine, recorded, readByNumber }) {
  const listed = new Set(listedOn(comments, isEngine));
  const merged = [];
  const unmerged = [];
  let waiting = 0;
  for (const child of children) {
    if (child.state !== "CLOSED") waiting += 1;
    else if (child.merged || recorded.has(child.number)) merged.push(child.number);
    else if (!hasState(child.labels) && !child.carriedState && !listed.has(child.number)) continue;
    else if (awaitsRecord(child, readByNumber.get(child.number))) waiting += 1;
    else unmerged.push(child.number);
  }
  return {
    complete: children.length > 0 && waiting === 0 && unmerged.length === 0,
    merged: merged.sort((a, b) => a - b),
    unmerged: unmerged.sort((a, b) => a - b),
  };
}

/** The note a spec gets, once, when a sub-issue was closed without a merge. */
export const renderSpecIncompleteNote = (unmerged) =>
  `${noteMarker(INCOMPLETE_REASON)}\nClosed with no merge the Factory recorded: ${unmerged.map((n) => `#${n}`).join(", ")}. The Factory leaves this spec open for a person to decide: close it if the spec is done, or reopen the sub-issue and have its work merged.`;

export function saidSpecIncomplete(comments, isEngine) {
  return saidNote(comments, isEngine, INCOMPLETE_REASON);
}

/** The comment the engine leaves when it closes a spec. */
export function renderSpecDoneComment(merged) {
  const ran = merged.length ? ` (merged: ${merged.map((n) => `#${n}`).join(", ")})` : "";
  return `${noteMarker("split-done")}\nEvery sub-issue of this spec is closed, and every one the Factory ran is merged${ran}, so the Factory closes it.`;
}
