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

// A marked issue carries the label now, so the other windows are no spec's.
const MARKED = ORDERED.filter(
  (events) => events.filter((e) => e.label === SPEC).at(-1)?.kind === "labeled",
);

test("taskEndedAt never throws, on any window of label events", () => {
  for (const events of CASES) {
    for (let from = 0; from <= events.length; from += 1) {
      assert.doesNotThrow(() => taskEndedAt(events.slice(from), SPEC), JSON.stringify(events));
    }
  }
});

// A read that starts at an add shows nothing of what was cut before it: a state before that add
// looks like a task's, as a former task's does, so only a cut that shows itself is compared: it
// starts at a removal of the label, or loses no label event. A cut that leaves the last mark made
// with a state shows an ignored add, as a task's does, and is left out too.
const shows = (cut) => {
  const first = cut.find((e) => e.label === SPEC);
  return first === undefined || first.kind === "unlabeled";
};

test("cutting more history off the front never moves the task's end later", () => {
  for (const events of MARKED) {
    const full = taskEndedAt(events, SPEC);
    for (let from = 1; from < events.length; from += 1) {
      const keptSpec = events.slice(0, from).every((e) => e.label !== SPEC);
      if (
        !(keptSpec || shows(events.slice(from))) ||
        !markedWithNoState(events.slice(from), SPEC)
      ) {
        continue;
      }
      const cut = taskEndedAt(events.slice(from), SPEC);
      assert.ok(cut <= full, `${from}: ${cut} > ${full} in ${JSON.stringify(events)}`);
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
