// The freshness check before implementation: a changed requirement blocks, a
// changed relevant file blocks, a changed unrelated file does not. One fixture
// per case in scripts/fixtures/freshness/; the carried copy the workflow runs
// (.github/agent-runtime/plan-freshness.mjs) answers every one the same way.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { checkFreshness as carried } from "../.github/agent-runtime/plan-freshness.mjs";
import { checkFreshness } from "../cli/src/plan/freshness.mjs";

const DIR = new URL("./fixtures/freshness/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

test("there is a fixture for each of the three separate changes", () => {
  const names = fixtures.map((f) => f.file);
  assert.ok(names.includes("a-changed-requirement-blocks.json"));
  assert.ok(names.includes("a-changed-relevant-file-blocks.json"));
  assert.ok(names.includes("a-changed-unrelated-file-does-not-block.json"));
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file.replace(/\.json$/, "").replaceAll("-", " ")}`, () => {
    const before = JSON.stringify(fixture.input);
    const result = checkFreshness(fixture.input);
    assert.deepEqual({ fresh: result.fresh, reasons: result.reasons }, fixture.expect);
    assert.equal(JSON.stringify(fixture.input), before, "the check must not change its input");
    assert.deepEqual(carried(fixture.input), result);
  });
}

test("a stale plan requires a fresh plan", () => {
  const stale = checkFreshness({
    allowedPaths: ["a/**"],
    requirementsChanged: true,
    changedFiles: [],
    policyChanged: false,
  });
  assert.equal(stale.action, "replan");
  const fresh = checkFreshness({
    allowedPaths: ["a/**"],
    requirementsChanged: false,
    changedFiles: [],
    policyChanged: false,
  });
  assert.equal(fresh.action, "implement");
});

test("the check refuses input that is not the shape it names", () => {
  assert.throws(() => checkFreshness({ allowedPaths: "a/**" }), /allowedPaths/);
  assert.throws(
    () => checkFreshness({ allowedPaths: [], changedFiles: [1], requirementsChanged: false }),
    /changedFiles/,
  );
});

const fence = (json) => `## Agent plan\n\nText.\n\n\`\`\`agent-kit-plan\n${json}\n\`\`\`\n`;

test("the workflow reads Allowed paths from the plan's one Plan header block", async () => {
  const { headerAllowedPaths } = await import("../.github/agent-runtime/plan-freshness.mjs");
  assert.deepEqual(headerAllowedPaths(fence('{"allowed_paths":["a/**","b.md"]}')), [
    "a/**",
    "b.md",
  ]);
});

test("a plan with no readable scope names no Allowed path, so a fresh plan is required", async () => {
  const { headerAllowedPaths } = await import("../.github/agent-runtime/plan-freshness.mjs");
  assert.deepEqual(headerAllowedPaths("## Agent plan\n\nNo header here.\n"), []);
  assert.deepEqual(headerAllowedPaths(fence("not json")), []);
  assert.deepEqual(headerAllowedPaths(fence('{"allowed_paths":[1]}')), []);
  assert.deepEqual(
    headerAllowedPaths(fence('{"allowed_paths":["a"]}') + fence('{"allowed_paths":["b"]}')),
    [],
  );
});

test("a split child's Allowed paths count as paths the plan names", async () => {
  const { headerAllowedPaths } = await import("../.github/agent-runtime/plan-freshness.mjs");
  const header = '{"allowed_paths":["a/**"],"split":[{"allowed_paths":["b/**"]}]}';
  assert.deepEqual(headerAllowedPaths(fence(header)), ["a/**", "b/**"]);
});

test("a scoped package path survives the zero-width space the plan comment puts after an @", async () => {
  const { headerAllowedPaths, checkFreshness: carriedCheck } =
    await import("../.github/agent-runtime/plan-freshness.mjs");
  const allowedPaths = headerAllowedPaths(fence('{"allowed_paths":["packages/@​acme/ui/**"]}'));
  assert.deepEqual(allowedPaths, ["packages/@acme/ui/**"]);
  const result = carriedCheck({
    allowedPaths,
    requirementsChanged: false,
    changedFiles: ["packages/@acme/ui/x.ts"],
  });
  assert.equal(result.fresh, false);
});

test("the workflow dates the plan by its last write, since a rerun edits the comment in place", () => {
  const yml = readFileSync(
    new URL("../.github/workflows/agent-implement-reusable.yml", import.meta.url),
    "utf8",
  );
  assert.match(yml, /\| last \| \(\.updated_at \/\/ \.created_at\) \/\/ empty/);
  assert.doesNotMatch(yml, /\| last \| \.created_at/);
});
