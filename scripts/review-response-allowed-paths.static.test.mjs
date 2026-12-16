// The Review response publish step carries a copy of the Factory's Allowed
// paths check (.github/agent-runtime/allowed-paths.mjs), because it runs from
// the trusted commit and imports nothing from the CLI. Both copies answer every
// fixture of scripts/fixtures/factory/allowed-paths/ the same way.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { checkAllowedPaths as carried } from "../.github/agent-runtime/allowed-paths.mjs";
import { checkAllowedPaths as factory } from "../cli/src/factory/checks/allowed-paths.mjs";

const DIR = new URL("./fixtures/factory/allowed-paths/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

for (const fixture of fixtures) {
  test(`the carried check answers fixture ${fixture.file.replace(/\.json$/, "").replaceAll("-", " ")} as the Factory's does`, () => {
    const input = { allowedPaths: fixture.allowed, changedPaths: fixture.changed };
    assert.deepEqual(carried(input), fixture.expect);
    assert.deepEqual(carried(input), factory(input));
  });
}

test("the carried check refuses what is not a list of strings", () => {
  assert.throws(() => carried({ allowedPaths: "a/**", changedPaths: [] }), /allowedPaths/);
  assert.throws(() => carried({ allowedPaths: [], changedPaths: [1] }), /changedPaths/);
});
