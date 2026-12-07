// This repository's own pull request files, held to the runner's rules (ADR
// 0050): the template's sections, the config and the shipped example, the
// Maintainer skill and the Orchestrate route.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PR_SECTIONS, checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import { PR_CONFIG_PATH, parsePullRequestConfig } from "../cli/src/pull-request/config.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const TEMPLATE = ".github/pull_request_template.md";
const SKILL = ".agents/skills/create-pull-request/SKILL.md";

test("the template holds every section in order, with the checklist under Test plan", () => {
  const template = read(TEMPLATE);
  const headings = [...template.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(
    headings,
    PR_SECTIONS.map((s) => s.title),
  );
  const testPlan = template.split("## Test plan")[1].split("## Merge risk")[0];
  assert.match(testPlan, /- \[ \] `uv run pytest`/);
});

test("an unfilled template is refused", () => {
  const problems = checkPullRequestBody(read(TEMPLATE)).join("\n");
  assert.match(problems, /"## Why" is empty/);
  assert.match(problems, /\*\*Reversible:\*\*/);
});

test("this repository's config and the shipped example both parse", () => {
  for (const path of [PR_CONFIG_PATH, "examples/agent-kit/pull-request.yml"]) {
    const config = parsePullRequestConfig(read(path));
    assert.ok(config.labels.length > 0, path);
    assert.ok(config.irreversible.length > 0, path);
  }
  const own = parsePullRequestConfig(read(PR_CONFIG_PATH));
  assert.ok(!own.labels.some((label) => label.startsWith("agent:")), "no label that starts a flow");
});

test("the Maintainer skill is internal, finished and opens through the runner", () => {
  const skill = read(SKILL);
  assert.match(skill, /^metadata:\n {2}internal: true$/m);
  assert.match(skill, /node cli\/bin\/agent-kit\.mjs pr open /);
  assert.doesNotMatch(skill, /TODO\(adopt\)|<your |<runner command>|<pr-drafter>/);
});

test("the Orchestrate route names the skill and the runner", () => {
  const route = /^ {2}pull_request: "(.*)"$/m.exec(read("orchestrate.config.yml"))?.[1] ?? "";
  assert.match(route, /create-pull-request/);
  assert.match(route, /agent-kit\.mjs pr open/);
  assert.doesNotMatch(route, /gh pr create/);
});
