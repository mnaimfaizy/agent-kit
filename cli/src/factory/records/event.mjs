// The Factory's Run Event (#827): one timestamped, structured entry for one step of the
// sweep's run, written as it happens by the sweep (`GLOSSARY.md`, Run Event). Today there is
// one kind, `conflict`: the sweep noted that a pull request head conflicts with its base.
// It holds only ids, SHAs, numbers and a time, never text from the tracker. The sweep writes
// it to its own output as `run-event: <JSON>`; `factory report` does not read it, and counts
// conflicts from the note on the issue (ADR 0044). docs/factory/records.md.

import { STAGE_SHA } from "../checks/stage-check.mjs";

const EVENT_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const commit = (value) => STAGE_SHA.test(String(value));

const CONFLICT_FIELDS = Object.freeze({
  at: (value) => EVENT_TIME.test(String(value)),
  kind: (value) => value === "conflict",
  actor: (value) => value === "factory",
  task: positive,
  pr: positive,
  head: commit,
  base: commit,
});

/** What is wrong with a Run Event, one line per field; none for a good one. */
export function checkRunEvent(event) {
  if (event === null || typeof event !== "object") return ["event: not an object"];
  const unknown = Object.keys(event)
    .filter((name) => !Object.hasOwn(CONFLICT_FIELDS, name))
    .map((name) => `${name}: not a field`);
  const invalid = Object.entries(CONFLICT_FIELDS)
    .filter(([name, ok]) => !ok(event[name]))
    .map(([name]) => `${name}: not valid`);
  return [...unknown, ...invalid];
}

/** The `conflict` Run Event: pull request `pr` of task `task` conflicts at `head` with `base`. */
export function conflictEvent({ at, task, pr, head, base }) {
  return {
    at: new Date(at).toISOString().replace(/\.\d+Z$/, "Z"),
    kind: "conflict",
    actor: "factory",
    task,
    pr,
    head,
    base,
  };
}

/** The Run Event as the sweep writes it. An event that does not check out is not written. */
export function renderRunEvent(event) {
  const problems = checkRunEvent(event);
  if (problems.length) throw new Error(`not a Run Event: ${problems.join("; ")}`);
  return `run-event: ${JSON.stringify(event)}`;
}
