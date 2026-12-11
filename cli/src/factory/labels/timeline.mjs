// Who moved a label, read from the issue timeline (ADR 0038): never from the
// waking event's sender. The read gives each issue `timeline`, its labeled and
// unlabeled events, oldest first: `{ kind: "labeled" | "unlabeled", label,
// actor, at }`. Pure.

import { MARKER_LABELS, stateOfLabel } from "../sweep/states.mjs";

const BURST_MS = 120_000;

const byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at);

/**
 * The latest move of each state label now on the issue: who added it, when, and
 * the state label that was in force just before (`from`, or null when there was
 * none: a person who removes the old label in the web UI and then adds the new
 * one, within two minutes, still moved from the old).
 * @returns {Map<string, { actor: string, at: string, from: string | null }>}
 */
export function stateMoves(timeline) {
  const events = [...(timeline ?? [])].sort(byTime);
  const inForce = new Set();
  const moves = new Map();
  const removed = [];
  for (const event of events) {
    if (stateOfLabel(event.label) === null) continue;
    if (event.kind === "unlabeled") {
      inForce.delete(event.label);
      removed.push(event);
      continue;
    }
    const others = [...inForce].filter((l) => l !== event.label);
    let from = others.length ? others[others.length - 1] : null;
    if (from === null) {
      const recent = removed
        .filter(
          (r) =>
            r.label !== event.label &&
            r.actor === event.actor &&
            Date.parse(event.at) - Date.parse(r.at) <= BURST_MS &&
            Date.parse(event.at) >= Date.parse(r.at),
        )
        .at(-1);
      from = recent?.label ?? null;
    }
    inForce.add(event.label);
    moves.set(event.label, { actor: event.actor, at: event.at, from });
  }
  return moves;
}

/** The latest event of one marker label: `{ kind, actor, at }`, or null. */
export function markerMove(timeline, label) {
  return (
    [...(timeline ?? [])]
      .filter((e) => e.label === label)
      .sort(byTime)
      .at(-1) ?? null
  );
}

/**
 * Whether a person's latest add of a marker label came while the issue had no Factory state.
 * A label put on a task that already had a state is not that: the task goes on as it was.
 */
export function markedWithNoState(timeline, label) {
  const marked = markerMove(timeline, label);
  if (marked?.kind !== "labeled") return false;
  const inForce = new Set();
  for (const event of [...(timeline ?? [])].sort(byTime)) {
    if (stateOfLabel(event.label) === null || Date.parse(event.at) >= Date.parse(marked.at)) {
      continue;
    }
    if (event.kind === "labeled") inForce.add(event.label);
    else inForce.delete(event.label);
  }
  return inForce.size === 0;
}

/** The distinct logins of the people whose permission a sweep must read for this issue. */
export function moverLogins(issue) {
  const logins = new Set();
  const moves = stateMoves(issue.timeline);
  for (const label of issue.labels ?? []) {
    const move = moves.get(label);
    if (move?.actor) logins.add(move.actor);
  }
  for (const label of MARKER_LABELS) {
    const marked = markerMove(issue.timeline, label);
    if (marked?.actor) logins.add(marked.actor);
  }
  return [...logins];
}
