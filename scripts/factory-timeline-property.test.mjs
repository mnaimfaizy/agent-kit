import assert from "node:assert/strict";
import test from "node:test";

import { markEvent, markedWithNoState, taskEndedAt } from "../cli/src/factory/labels/timeline.mjs";

const SPEC = "factory:spec";
const STATES = ["factory:planning", "factory:needs-decision", "factory:queued", "factory:building"];
const START = Date.parse("2026-11-01T00:00:00Z");

// A fixed-seed generator, so a failure names a case that runs the same every time.
function rng(seed) {
  let x = seed;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

/** A window of label events that toggles each label on and off, two seconds apart, some in one second when `ties`. */
function window(random, ties) {
  const on = new Set();
  const events = [];
  let t = 0;
  for (let n = 3 + Math.floor(random() * 12); n > 0; n -= 1) {
    const label = random() < 0.4 ? SPEC : STATES[Math.floor(random() * STATES.length)];
    if (!ties || random() < 0.7) t += 2;
    const kind = on.has(label) ? "unlabeled" : "labeled";
    if (kind === "labeled") on.add(label);
    else on.delete(label);
    events.push({ kind, label, actor: "p", at: new Date(START + t * 1000).toISOString() });
  }
  return events;
}

const CASES = Array.from({ length: 3000 }, (_, i) => window(rng(i + 1), true));
const ORDERED = Array.from({ length: 3000 }, (_, i) => window(rng(i + 1), false));

// A marked issue carries the label and holds no state now, so other windows are no spec's.
const standing = (events, upTo = events.length) => {
  const on = new Set();
  for (const e of events.slice(0, upTo)) {
    if (e.kind === "labeled") on.add(e.label);
    else on.delete(e.label);
  }
  return on;
};
const MARKED = ORDERED.filter((events) => {
  const on = standing(events);
  return on.has(SPEC) && on.size === 1 && markedWithNoState(events, SPEC);
});

test("taskEndedAt never throws, on any window of label events", () => {
  for (const events of CASES) {
    for (let from = 0; from <= events.length; from += 1) {
      assert.doesNotThrow(() => taskEndedAt(events.slice(from), SPEC), JSON.stringify(events));
    }
  }
});

test("a cut that shows itself changes the task's end in neither direction", () => {
  for (const events of MARKED) {
    const full = taskEndedAt(events, SPEC);
    for (let from = 1; from < events.length; from += 1) {
      // A cut at a removal of the label, with no state on, shows every state add after it.
      if (
        events[from].label !== SPEC ||
        events[from].kind !== "unlabeled" ||
        [...standing(events, from)].some((l) => l !== SPEC)
      )
        continue;
      if (!markedWithNoState(events.slice(from), SPEC)) continue;
      // An end before the cut belonged to a state the cut took away, and the rest is the spec's.
      const want = full >= Date.parse(events[from].at) ? full : Number.NEGATIVE_INFINITY;
      const cut = taskEndedAt(events.slice(from), SPEC);
      assert.equal(cut, want, `${from}: ${cut} != ${want} in ${JSON.stringify(events)}`);
    }
  }
});

test("a removal and re-add of the label while a state is on changes nothing", () => {
  for (const events of MARKED) {
    const full = taskEndedAt(events, SPEC);
    for (let at = 1; at < events.length; at += 1) {
      const on = new Set();
      for (const e of events.slice(0, at)) {
        if (e.kind === "labeled") on.add(e.label);
        else on.delete(e.label);
      }
      const gap = Date.parse(events[at - 1].at) + 500;
      const apart = Date.parse(events[at].at) - Date.parse(events[at - 1].at) >= 1000;
      if (!on.has(SPEC) || !STATES.some((s) => on.has(s)) || !apart) continue;
      const pair = [
        { kind: "unlabeled", label: SPEC, actor: "p", at: new Date(gap).toISOString() },
        { kind: "labeled", label: SPEC, actor: "p", at: new Date(gap + 1).toISOString() },
      ];
      const padded = [...events.slice(0, at), ...pair, ...events.slice(at)];
      assert.equal(
        markEvent(padded, SPEC)?.at,
        markEvent(events, SPEC)?.at,
        `the mark moved in ${JSON.stringify(padded)}`,
      );
      assert.equal(taskEndedAt(padded, SPEC), full, JSON.stringify(padded));
    }
  }
});

test("with no state label in the window nothing of the issue is a task's", () => {
  for (const events of ORDERED) {
    const bare = events.filter((e) => e.label === SPEC);
    assert.equal(taskEndedAt(bare, SPEC), Number.NEGATIVE_INFINITY);
  }
});
