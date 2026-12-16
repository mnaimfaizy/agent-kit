// The merge gate core's contract suite: each fixture in
// scripts/fixtures/factory/gate/ is a patch over _green.json (every fact holding,
// in shadow) and the decision it must give. `null` in a patch is an unreadable
// fact. Facts are replaced by key, never merged deeper.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { decideGate, stripCarried } from "../cli/src/factory/gate/gate-core.mjs";

const DIR = new URL("./fixtures/factory/gate/", import.meta.url);
const green = JSON.parse(readFileSync(new URL("_green.json", DIR), "utf8"));
const isEngine = (login) => login === "github-actions[bot]";
const files = readdirSync(DIR)
  .filter((f) => f.endsWith(".json") && !f.startsWith("_"))
  .sort();

test("there is a fixture for every fact", () => assert.ok(files.length >= 45));

for (const file of files) {
  const fixture = JSON.parse(readFileSync(new URL(file, DIR), "utf8"));
  test(fixture.note, () => {
    const facts = { ...green, ...fixture.facts, isEngine };
    const before = JSON.stringify(facts);
    const got = decideGate(facts);
    for (const [key, want] of Object.entries(fixture.expect)) {
      assert.deepEqual(got[key], want, `${key}: ${JSON.stringify(got)}`);
    }
    assert.equal(JSON.stringify(facts), before, "the core must not change its facts");
  });
}

test("a hold lists every reason, none of them a guess", () => {
  const got = decideGate({ ...green, isEngine, baseGreen: false, paused: true, required: null });
  assert.deepEqual(got.reasons, ["required CI unreadable", "base not green", "paused"]);
});

test("the carried suffix is stripped only for the head the gate updated from", () => {
  const old = "b".repeat(40);
  assert.equal(stripCarried("passed (carried from bbbbbbb)", old), "passed");
  assert.equal(stripCarried("passed (carried from ccccccc)", old), "passed (carried from ccccccc)");
  assert.equal(
    stripCarried("passed (carried from bbbbbbb)", null),
    "passed (carried from bbbbbbb)",
  );
  assert.equal(
    stripCarried("passed (carried from bbbbbbb) (carried from bbbbbbb)", old),
    "passed (carried from bbbbbbb)",
  );
});
