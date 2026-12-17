// A changed file on the forbidden list (`DEFAULT_FORBIDDEN_PATHS`) is outside
// whatever an Allowed path's wildcard covers: the plan's eligibility check does
// not make `docs/**` name `docs/.env`, so this check of the files actually
// changed has to. Both copies of the check answer every fixture of
// scripts/fixtures/allowed-paths/ alike.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { checkAllowedPaths as carried } from "../.github/agent-runtime/allowed-paths.mjs";
import {
  checkAllowedPaths as factory,
  FORBIDDEN_PATHS,
} from "../cli/src/factory/checks/allowed-paths.mjs";
import { DEFAULT_FORBIDDEN_PATHS } from "../cli/src/plan/eligibility.mjs";

const DIR = new URL("./fixtures/allowed-paths/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

for (const fixture of fixtures) {
  test(`both checks answer fixture ${fixture.file.replace(/\.json$/, "").replaceAll("-", " ")}`, () => {
    const input = { allowedPaths: fixture.allowed, changedPaths: fixture.changed };
    assert.deepEqual(factory(input), fixture.expect);
    assert.deepEqual(carried(input), fixture.expect);
  });
}

test("the Factory check holds the same forbidden list as the eligibility check", () => {
  assert.deepEqual([...FORBIDDEN_PATHS], [...DEFAULT_FORBIDDEN_PATHS]);
});

test("the carried check holds the same forbidden list as the eligibility check", () => {
  const text = readFileSync(
    new URL("../.github/agent-runtime/allowed-paths.mjs", import.meta.url),
    "utf8",
  );
  const listed = /const FORBIDDEN_PATHS = (\[[^\]]*\])/.exec(text);
  assert.ok(listed, "the carried check names its forbidden list");
  assert.deepEqual(JSON.parse(listed[1].replace(/,\s*\]/, "]")), [...DEFAULT_FORBIDDEN_PATHS]);
});

test("a policy's own forbidden list replaces the default in the Factory's check", () => {
  const input = { allowedPaths: ["docs/**"], changedPaths: ["docs/secret.txt", "docs/.env"] };
  assert.deepEqual(factory({ ...input, forbiddenPaths: ["docs/secret.txt"] }), {
    ok: false,
    outside: ["docs/secret.txt"],
  });
});
