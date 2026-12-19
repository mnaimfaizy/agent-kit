// The normal workflow never merges: no Kit-owned workflow other than the
// Factory's merge Caller can merge or turn on GitHub's auto-merge, and that
// Caller is dispatched by the gate alone. The Factory's merge job is the only
// place that runs `gh pr merge`, and it never passes `--auto` or `--admin`.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const MERGES =
  /\bgh\s+pr\s+merge\b|enableAutoMerge|enablePullRequestAutoMerge|mergePullRequest|"auto_merge"|\bauto_merge\b|pulls\/[^\s"']*\/merge\b/;

const workflows = readdirSync(new URL(".github/workflows/", root)).filter((f) =>
  f.endsWith(".yml"),
);
const callers = readdirSync(new URL("examples/", root), { recursive: true })
  .filter(
    (f) =>
      String(f).endsWith(".yml") &&
      !String(f).startsWith("patterns") &&
      !String(f).endsWith("config.yml"),
  )
  .map(String);

describe("the normal workflow", () => {
  it("has no step that merges or enables auto-merge, in a reusable workflow or a Caller", () => {
    const merging = [
      ...workflows.map((f) => `.github/workflows/${f}`),
      ...callers.map((f) => `examples/${f}`),
    ].filter((path) => MERGES.test(read(path)));
    assert.deepEqual(
      merging.sort(),
      [".github/workflows/factory-merge.yml", "examples/factory/factory-merge.yml"],
      "only the Factory's merge Caller may merge",
    );
  });

  it("is dispatched by workflow_dispatch alone, never by a review, a label or a schedule", () => {
    for (const path of [
      ".github/workflows/factory-merge.yml",
      "examples/factory/factory-merge.yml",
    ]) {
      const on = read(path).split(/^jobs:/m)[0];
      assert.match(on, /workflow_dispatch:/);
      for (const trigger of [
        "pull_request",
        "pull_request_review",
        "schedule",
        "push",
        "issue_comment",
        "labeled",
      ]) {
        assert.doesNotMatch(
          on,
          new RegExp(`^\\s*${trigger}:`, "m"),
          `${path} must not run on ${trigger}`,
        );
      }
    }
  });

  it("never merges with --auto or --admin, in the Factory's merge job either", () => {
    const merge = read("cli/src/factory/merge/command.mjs");
    assert.doesNotMatch(merge, /["']--auto["']|["']--admin["']/);
    assert.match(merge, /--match-head-commit/);
  });

  it("is the only caller of the merge dispatch: the sweep, on the gate's decision", () => {
    const sources = readdirSync(new URL("cli/src/", root), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".mjs"))
      .filter((f) => /startMerge\(/.test(read(`cli/src/${f}`)))
      .sort();
    assert.deepEqual(sources, [
      "factory/engine/local-engine.mjs",
      "factory/engine/workflow-engine.mjs",
      "factory/sweep/shell.mjs",
    ]);
  });
});
