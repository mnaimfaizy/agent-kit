// The Allowed paths check (#506): a pure function over the plan's Allowed paths
// and the paths a build changed, driven through its public input with one
// fixture per case. A new surprise in the field becomes a new fixture in
// scripts/fixtures/factory/allowed-paths/, not a new `if`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { checkAllowedPaths } from "../cli/src/factory/checks/allowed-paths.mjs";

const DIR = new URL("./fixtures/factory/allowed-paths/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

test("there are fixtures for inside, outside and the glob edges", () => {
  assert.ok(fixtures.length >= 12);
  assert.ok(fixtures.some((f) => f.expect.ok));
  assert.ok(fixtures.some((f) => !f.expect.ok));
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file.replace(/\.json$/, "").replaceAll("-", " ")}`, () => {
    const input = { allowedPaths: fixture.allowed, changedPaths: fixture.changed };
    const before = JSON.stringify(input);
    assert.deepEqual(checkAllowedPaths(input), fixture.expect);
    assert.equal(JSON.stringify(input), before, "the check must not change its input");
  });
}

test("the check refuses what is not a list of strings", () => {
  assert.throws(
    () => checkAllowedPaths({ allowedPaths: "a/**", changedPaths: [] }),
    /allowedPaths/,
  );
  assert.throws(() => checkAllowedPaths({ allowedPaths: [], changedPaths: [1] }), /changedPaths/);
});
