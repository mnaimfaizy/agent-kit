// The Caller's text on the page: what it listens to, what it may do and what
// it calls, and that the check judges it as its own Caller.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import {
  CALLER,
  KIT,
  SKIP,
  WORKFLOW,
  makeWorld,
  pageCaller,
  passesAs,
  propose,
  refusedAs,
} from "./release-approval-compare-fixtures.mjs";

const TEXT = pageCaller();
const PARSED = parseYamlSubset(TEXT);
const cli = fileURLToPath(new URL("../cli/package.json", import.meta.url));
const { version } = JSON.parse(readFileSync(cli, "utf8"));

// The parser leaves a list in one line as its text.
test("it listens to pull_request_target alone, for the default branch", () => {
  assert.deepEqual(PARSED.on, {
    pull_request_target: {
      types: "[opened, reopened, synchronize, edited]",
      branches: "[main]",
    },
  });
  assert.match(
    TEXT,
    /^ {4}# This must be the repository's default branch\.\n {4}branches: \[main\]$/m,
  );
});

test("it may read contents, runs once for a pull request, and has nothing else", () => {
  assert.deepEqual(Object.keys(PARSED), ["name", "on", "permissions", "concurrency", "jobs"]);
  assert.deepEqual(PARSED.permissions, { contents: "read" });
  const group = "release-approval-check-${{ github.event.pull_request.number }}";
  assert.equal(PARSED.concurrency.group, group);
  assert.equal(String(PARSED.concurrency["cancel-in-progress"]), "true");
  assert.deepEqual(TEXT.match(/\$\{\{.*?\}\}/g), ["${{ github.event.pull_request.number }}"]);
});

test("its one job calls the workflow by the current release tag, with no secret or input", () => {
  assert.deepEqual(PARSED.jobs, { check: { uses: `${KIT}/${WORKFLOW}@v${version}` } });
  assert.doesNotMatch(TEXT, /secrets|with:/);
});

test("the check takes a move of its tag, and no other change of it", { skip: SKIP }, async () => {
  const world = makeWorld();
  const before = { [CALLER]: TEXT };
  const moved = pageCaller("v9.0.0");
  const run = await passesAs(world, ["check", "same"], propose(world, before, { [CALLER]: moved }));
  assert.deepEqual(run.values[0], [version, "9.0.0"]);
  for (const [from, to] of [
    ["pull_request_target:", "pull_request:"],
    ["branches: [main]", "branches: [other]"],
    ["contents: read", "contents: write"],
  ]) {
    assert.ok(moved.includes(from));
    const after = { [CALLER]: moved.replace(from, to) };
    await refusedAs(world, "caller", propose(world, before, after));
  }
});
