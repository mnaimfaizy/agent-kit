// Who moved a label, read from the issue timeline (ADR 0038): never from the
// waking event's sender. The read gives each issue `timeline`, its labeled and
// unlabeled events, oldest first: `{ kind: "labeled" | "unlabeled", label,
// actor, at }`. Pure.

import { MODIFIER_LABELS, stateOfLabel } from "../sweep/states.mjs";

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

export function modifierMove(timeline, label) {
  return (
    [...(timeline ?? [])]
      .filter((e) => e.label === label)
      .sort(byTime)
      .at(-1) ?? null
  );
}

/**
 * The add of a modifier label that still stands as the mark, or null: a re-add is the sweep's
 * put-back, not a new mark, only when a state was on at the removal as well as at the re-add.
 * Actors are not read, since the Orchestrate engine's login is its operator's own.
 */
export function markEvent(timeline, label) {
  const events = [...(timeline ?? [])].sort(byTime);
  const inForce = new Set();
  let marked = null;
  let previous = null;
  let removedWithState = false;
  for (const event of events) {
    if (event.label === label) {
      const putBack =
        event.kind === "labeled" &&
        previous === "unlabeled" &&
        removedWithState &&
        inForce.size > 0;
      if (event.kind === "labeled" && !putBack) marked = event;
      if (event.kind === "unlabeled") removedWithState = inForce.size > 0;
      previous = event.kind;
    } else if (stateOfLabel(event.label) !== null) {
      if (event.kind === "labeled") inForce.add(event.label);
      else inForce.delete(event.label);
    }
  }
  return marked;
}

/**
 * Whether the latest mark of a modifier label came while the issue had no Factory state: a label
 * put on a task that had one changes nothing. A state label of the same second counts as present,
 * as events carry no order within a second.
 */
export function markedWithNoState(timeline, label) {
  const marked = markEvent(timeline, label);
  if (!marked) return false;
  const at = Date.parse(marked.at);
  const present = new Set();
  for (const event of [...(timeline ?? [])].sort(byTime)) {
    if (stateOfLabel(event.label) === null || Date.parse(event.at) > at) continue;
    if (event.kind === "labeled") present.add(event.label);
    else if (Date.parse(event.at) < at) present.delete(event.label);
  }
  return present.size === 0;
}

// A removal read together with the next add is a put-back or not as `markEvent` says, so the gap stands the same way.
function standsAt(events, i, label) {
  const at = Date.parse(events[i].at);
  const upTo = events.filter((e) => Date.parse(e.at) <= at);
  const last = upTo.filter((e) => e.label === label).at(-1);
  if (last?.kind === "labeled") {
    return markEvent(upTo, label) === null || markedWithNoState(upTo, label);
  }
  const readd = events.findIndex((e, j) => j > i && e.label === label && e.kind === "labeled");
  if (last === undefined) return events.find((e) => e.label === label)?.kind === "unlabeled";
  if (readd === -1) return false;
  const through = events.slice(0, readd + 1);
  const mark = markEvent(through, label);
  if (mark === null) return true;
  return Date.parse(mark.at) <= at && markedWithNoState(through, label);
}

/**
 * When a task's own life ended on an issue now marked, in milliseconds, or -Infinity. A Spec
 * plan's states come on under the mark and are the spec's, so a removal of one at its split must
 * not hide the spec's evidence. The mark is the one `markEvent` keeps once the label's next add
 * after the state is read, so a put-back gap stands, as it does for the sweep. A state whose mark
 * the read cut (no mark to read, or no label event before it and the read opens on a removal) is
 * the spec's, since dropping a spec's evidence is the worse error; events of one second carry no order.
 */
export function taskEndedAt(timeline, label) {
  const read = [...(timeline ?? [])].sort(byTime);
  const seen = new Set();
  const earlier = [];
  read.forEach((e, i) => {
    if (stateOfLabel(e.label) === null || seen.has(e.label)) return;
    seen.add(e.label);
    const addBefore = read.slice(0, i).some((p) => p.label === label && p.kind === "labeled");
    if (e.kind === "unlabeled" && !addBefore) {
      earlier.push({ ...e, kind: "labeled", at: new Date(0).toISOString() });
    }
  });
  const events = [...earlier, ...read];
  if (!markEvent(events, label)) return Number.NEGATIVE_INFINITY;
  const own = new Map();
  let end = Number.NEGATIVE_INFINITY;
  events.forEach((event, i) => {
    if (stateOfLabel(event.label) === null) return;
    if (event.kind === "labeled") {
      own.set(event.label, standsAt(events, i, label));
    } else if (own.get(event.label) === false) {
      end = Math.max(end, Date.parse(event.at));
    }
  });
  return end;
}

/** The distinct logins of the people whose permission a sweep must read for this issue. */
export function moverLogins(issue) {
  const logins = new Set();
  const moves = stateMoves(issue.timeline);
  for (const label of issue.labels ?? []) {
    const move = moves.get(label);
    if (move?.actor) logins.add(move.actor);
  }
  for (const label of MODIFIER_LABELS) {
    const marked = modifierMove(issue.timeline, label);
    if (marked?.actor) logins.add(marked.actor);
  }
  return [...logins];
}
