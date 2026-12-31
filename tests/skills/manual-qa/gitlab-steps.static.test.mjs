/**
 * The steps of `manual-qa` name tracker operations, say what changes on GitLab,
 * and run the quick-action check before anything is sent there.
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runReadiness } from "../../../skills/manual-qa/adapter.mjs";

const SKILL = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "skills",
  "manual-qa",
);
const text = readFileSync(join(SKILL, "SKILL.md"), "utf8");
const steps = text.slice(text.indexOf("\n## Workflow"), text.indexOf("\n## Tracker operations"));
const step = (n) => steps.split(/\n### /).find((part) => part.startsWith(`${n}. `));

test("step 3 checks the head with `glab` on GitLab, and a failed read is no check", () => {
  const three = step(3);
  assert.match(three, /\(on GitLab: with `glab` signed in\) operation `find-pull-request`/);
  assert.match(three, /`state` is not `opened`/);
  assert.match(three, /A read that fails, or prints nothing or no head commit, is no check/);
});

test("step 6 reads the Before pass's base from the target branch, and has a `glab` wording", () => {
  assert.match(text, /On GitLab, `<base>` is the merge request's target branch, whichever branch/);
  assert.match(text, /not observed: without glab, the merge-base cannot be checked/);
});

test("step 9 stops without `glab`, never edits another's note, and reads no failed list as empty", () => {
  const nine = step(9);
  assert.match(nine, /on GitLab without `glab` signed in \(`glab auth status` fails\)/);
  assert.match(nine, /only the person's own note is edited/);
  assert.match(nine, /A read that fails is no list/);
});

test("step 10 says uploads are not supported on GitLab", () => {
  assert.match(
    step(10),
    /uploads are not supported on GitLab: the evidence stays in `working_dir`/,
  );
});

test("step 11 checks every file it sends with note.mjs, the plan issue's new body included", () => {
  const eleven = step(11);
  assert.match(eleven, /`plan\.tracker: gitlab`, run `node "<skill>\/note\.mjs" check <file>`/);
  assert.match(
    eleven,
    /`<tmp>\/comment\.md`, and the plan issue's new body `<tmp>\/issue-new\.md`/,
  );
  assert.match(eleven, /right before the command that sends it/);
  assert.match(eleven, /Exit 1: send nothing/);
});

test("the report's Build check names `glab`", () => {
  assert.match(text, /\*\*Build check:\*\* verified by `gh` \| verified by `glab` \|/);
});

test("the tracker file is chosen as `qa-plan` does, and the GitLab file points at no other skill", () => {
  assert.match(
    text,
    /effective\.plan\.tracker[\s\S]*`github\.com`[\s\S]*a host with `gitlab` in its name[\s\S]*auth status --hostname <host>/,
  );
  assert.doesNotMatch(text, /any other host/);
  assert.match(
    text,
    /When none decides, there is no tracker file: step 3 goes on to its next check, and nothing is asked/,
  );
  assert.doesNotMatch(readFileSync(join(SKILL, "trackers", "gitlab.md"), "utf8"), /orchestrate/);
});

test("no ticket number is left in the skill", () => {
  for (const file of readdirSync(SKILL, { recursive: true }))
    if (/\.(md|mjs)$/.test(file))
      assert.doesNotMatch(readFileSync(join(SKILL, file), "utf8"), /#1231/, file);
});

test("a build-check note says `glab` on GitLab, and keeps its words for GitHub and none", () => {
  const notes = (tracker) =>
    runReadiness({ path: null, config: tracker ? { plan: { tracker } } : {} }, { scenarios: [] })
      .notes;
  const github =
    "a plan with no scenarios reads no version endpoint: without `gh` access the build cannot be " +
    "checked against the plan's head, and the report opens with **build not verified against plan**";
  assert.ok(notes("github").includes(github));
  assert.ok(notes("none").includes(github));
  assert.ok(notes(null).includes(github));
  assert.ok(notes("gitlab").includes(github.replace("`gh`", "`glab`")));
});

test("the no-endpoint note says `glab` on GitLab, and keeps its words otherwise", () => {
  const plan = {
    brief: { target: "stack", surface: "web", roles: [] },
    scenarios: [{ id: "S1", surface: "web" }],
  };
  const notes = (tracker) =>
    runReadiness({ path: null, config: tracker ? { plan: { tracker } } : {} }, plan).notes;
  const github =
    "no `run.version_endpoint`: without `gh` access the build cannot be checked against the plan's head";
  assert.ok(notes("github").includes(github));
  assert.ok(notes(null).includes(github));
  assert.ok(notes("gitlab").includes(github.replace("`gh`", "`glab`")));
});
