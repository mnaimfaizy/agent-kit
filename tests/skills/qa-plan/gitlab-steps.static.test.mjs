/**
 * The steps of `qa-plan` name tracker operations, not a tracker's commands,
 * and on GitLab run the quick-action check before anything is sent.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "skills", "qa-plan");
const text = readFileSync(join(SKILL, "SKILL.md"), "utf8");
const steps = text.slice(text.indexOf("\n## Workflow"), text.indexOf("\n## Tracker operations"));
const step = (n) => steps.split(/\n### /).find((part) => part.startsWith(`${n}. `));

test("step 1 finds the pull request by operation, for either tracker, with no gh command", () => {
  const one = step(1);
  assert.match(one, /operation `find-pull-request`/);
  assert.doesNotMatch(one, /`gh /);
  assert.match(one, /On GitLab it is a merge request, with `glab` alone: it needs no question/);
});

test("step 1 says how a GitLab host is told: the config, the host name, then the signed-in CLI", () => {
  assert.match(
    step(1),
    /effective\.plan\.tracker[\s\S]*`github\.com`[\s\S]*auth status --hostname/,
  );
});

test("trackers/gitlab.md points at no other skill", () => {
  assert.doesNotMatch(readFileSync(join(SKILL, "trackers", "gitlab.md"), "utf8"), /orchestrate/);
});

test("step 1 stops on no open merge request and a head that differs, naming a glab next step", () => {
  const one = step(1);
  assert.match(one, /no open pull request[\s\S]*`open-pull-request`, a `glab` call/);
  assert.match(one, /not the pull request's head commit[\s\S]*On GitLab, `git push`/);
});

test("step 3 reads the description when GitLab lists no closed issue, and takes the commits without child items", () => {
  const three = step(3);
  assert.match(three, /can be empty for a target branch other than the default one/);
  assert.match(three, /GitLab Free, which has no sub-issues/);
});

test("steps 7 and 8 run note.mjs check before GitLab text is shown or sent", () => {
  assert.match(step(7), /tracker: gitlab`, run `node "<skill>\/note\.mjs" check <file>`/);
  assert.match(
    step(8),
    /tracker: gitlab`, run `node "<skill>\/note\.mjs" check <file>` on every file this step sends/,
  );
});

test("step 8 edits the marker note and never adds a second", () => {
  const eight = step(8);
  assert.match(
    eight,
    /operation `edit-comment`\); post a new one \(operation `post-comment`\) only when there is none/,
  );
});

test("the only gh command left in the steps is the PATCH a contract test pins", () => {
  const found = [...steps.matchAll(/`(gh [^`]*)`/g)].map((m) => m[1]);
  assert.deepEqual(found, ["gh api -X PATCH repos/{owner}/{repo}/issues/<m> -F body=@<plan>"]);
});

test("no tracker file leaves a part to #1230", () => {
  for (const tracker of ["github", "gitlab"])
    assert.doesNotMatch(readFileSync(join(SKILL, "trackers", `${tracker}.md`), "utf8"), /#1230/);
  assert.doesNotMatch(text, /#1230/);
});

test("the tracker file is chosen once, by step 1's rule, for every step: none or no tracker decides nothing", () => {
  assert.doesNotMatch(text, /with `none` or no `tracker`, \[trackers\/github\.md\]/);
  assert.match(text, /The file step 1 chose is the file for every operation of every step/);
  assert.match(text, /a repository on GitLab never goes back to `gh`/);
  assert.match(step(1), /\(`none` and no `tracker` decide nothing\)/);
});

test("a failed `pull-checks` read is no list of checks, and the plan says so", () => {
  assert.match(text, /A read of `pull-checks` that fails is no list of checks: say so in the plan/);
});
