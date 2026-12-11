// The Factory dashboard's "Specs" panel, pure: each open spec parent with how many of its
// sub-issues are queued, running, merged or closed. The tracker alone decides what a spec parent
// is (`isMarkedSpec()` and `isSpecPlan()`, the sweep's own predicates) and what state a sub-issue
// is in (its Factory label, and whether it is open or closed); nothing here counts a spec's
// comments or reads the Sink. The sub-issues themselves are read by `readSplitParent()`, the
// sweep's own read of a spec, so the shell (`read.mjs`) asks for them and this file only counts.

import { isMarkedSpec, isSpecPlan } from "../sweep/spec.mjs";
import { RUNNING_STATES, stateLabel } from "../sweep/states.mjs";

const RUNNING = RUNNING_STATES.map(stateLabel);
const QUEUED = stateLabel("queued");
const MERGED = stateLabel("merged");

/**
 * The open issues the panel lists: marked as a spec with no Factory state, or in its Spec plan.
 * A task that merely carries the label is no spec: the sweep leaves it running, so it is not shown.
 * @param {object[]} issues the tracker's open issues
 * @param {(login: string) => boolean} isEngine
 */
export function specParentsOf(issues, isEngine) {
  return issues
    .filter(
      (i) =>
        i.state !== "CLOSED" &&
        (i.labels ?? []).includes("factory:spec") &&
        (isMarkedSpec(i) || isSpecPlan(i, isEngine)),
    )
    .sort((a, b) => a.number - b.number);
}

/** One sub-issue's bucket: merged and closed are final; an open one is queued, running or neither. */
function bucketOf(child) {
  const labels = child.labels ?? [];
  if (child.state === "CLOSED")
    return child.merged || labels.includes(MERGED) ? "merged" : "closed";
  if (labels.includes(QUEUED)) return "queued";
  if (RUNNING.some((l) => labels.includes(l))) return "running";
  // Open with no Factory state, or between Stages (planned, ready to merge) or waiting on a person.
  return "other";
}

/**
 * @param {{ parents: object[], read: Record<number, { children: object[] } | { error: string }> }} input
 *   `read` is what the shell read of each parent's sub-issues, keyed by the parent's number
 */
export function specsPanelOf({ parents, read }) {
  return {
    specs: parents.map((parent) => {
      const found = read[parent.number];
      const entry = { issue: parent.number, title: parent.title ?? null };
      if (!found || found.error !== undefined) {
        return {
          ...entry,
          subIssues: parent.subIssueCount ?? 0,
          counts: null,
          unread: found?.error ?? "not read",
        };
      }
      const counts = { queued: 0, running: 0, merged: 0, closed: 0, other: 0 };
      for (const child of found.children) counts[bucketOf(child)] += 1;
      return { ...entry, subIssues: found.children.length, counts, unread: null };
    }),
  };
}
