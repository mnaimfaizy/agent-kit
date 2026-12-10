// The Factory's Run Event (#827): one timestamped, structured entry for one step of the
// sweep's run. Today there is one kind, `conflict`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkRunEvent, conflictEvent, renderRunEvent } from "../cli/src/factory/records/event.mjs";

const input = {
  at: Date.parse("2026-12-02T10:00:00.250Z"),
  task: 7,
  pr: 9,
  head: "a".repeat(40),
  base: "b".repeat(40),
};

test("a conflict Run Event names its time, task, pull request, head and base tip", () => {
  assert.deepEqual(conflictEvent(input), {
    at: "2026-12-02T10:00:00Z",
    kind: "conflict",
    actor: "factory",
    task: 7,
    pr: 9,
    head: "a".repeat(40),
    base: "b".repeat(40),
  });
  assert.ok(renderRunEvent(conflictEvent(input)).startsWith('run-event: {"at":'));
});

test("a conflict Run Event holds only its fields: no text, no other kind, no bad value", () => {
  const good = conflictEvent(input);
  assert.deepEqual(checkRunEvent(good), []);
  assert.deepEqual(checkRunEvent({ ...good, title: "secret" }), ["title: not a field"]);
  assert.deepEqual(checkRunEvent({ ...good, kind: "merge" }), ["kind: not valid"]);
  assert.deepEqual(checkRunEvent({ ...good, head: "abc" }), ["head: not valid"]);
  assert.deepEqual(checkRunEvent({ ...good, task: 0 }), ["task: not valid"]);
  assert.deepEqual(checkRunEvent(null), ["event: not an object"]);
  assert.throws(() => renderRunEvent({ ...good, pr: "9" }), /not a Run Event/);
});
