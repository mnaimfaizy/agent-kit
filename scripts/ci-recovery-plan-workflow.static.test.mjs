import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const text = read("../.github/workflows/agent-implement-reusable.yml");
const workflow = parseYamlSubset(text);
const JOB = "recovery-plan";
const job = workflow.jobs[JOB];
const before = JSON.parse(read("./fixtures/ci-recovery/plan/existing-jobs.json"));

/** The job's own lines, from its key to the next job's. */
const jobText = () => {
  const start = text.indexOf(`\n  ${JOB}:\n`);
  assert.notEqual(start, -1, "the job is in the workflow");
  const next = /\n {2}[a-z][a-z-]*:\n/g;
  next.lastIndex = start + 1 + JOB.length + 3;
  const end = next.exec(text)?.index ?? text.length;
  return text.slice(start, end);
};

test("the job runs after verify, only when verify failed and the repository variable is true", () => {
  assert.ok(job, "the workflow has the job");
  assert.equal(String(job.needs).replace(/[\[\]\s]/g, ""), "prepare,publish,verify");
  const condition = String(job.if);
  assert.match(condition, /vars\.AGENT_KIT_CI_RECOVERY_ENABLED == 'true'/);
  assert.match(condition, /needs\.verify\.result == 'failure'/);
  assert.match(condition, /!inputs\.kill_switch/);
  assert.match(condition, /!inputs\.factory/);
});

test("the job reads, and writes only issue comments, and holds no App token or secret", () => {
  assert.deepEqual(job.permissions, { contents: "read", issues: "write" });
  const own = jobText();
  assert.doesNotMatch(own, /contents: write|create-github-app-token|secrets\.|app_token/);
  assert.doesNotMatch(own, /stage (implement|plan|review)|--harness|git push|git commit/);
});

test("the job runs the one command, for run kind implementation and no other", () => {
  const own = jobText();
  assert.equal(own.match(/\brecovery plan\b/g)?.length, 1);
  assert.equal(own.match(/--run-kind implementation\b/g)?.length, 1);
  assert.doesNotMatch(own, /--run-kind (?!implementation)/);
});

test("one report at a time per issue, never cancelled midway", () => {
  assert.match(String(job.concurrency.group), /agent-implement-recovery-plan-.*issue_number/);
  assert.equal(String(job.concurrency["cancel-in-progress"]), "false");
});

test("every other job keeps its needs, if and permissions, and none waits on the new job", () => {
  assert.deepEqual(workflow.permissions, before.topLevelPermissions);
  const others = Object.fromEntries(
    Object.entries(workflow.jobs)
      .filter(([name]) => name !== JOB)
      .map(([name, j]) => [
        name,
        { needs: j.needs ?? null, if: j.if ?? null, permissions: j.permissions ?? null },
      ]),
  );
  assert.deepEqual(others, before.jobs);
  for (const [name, { needs }] of Object.entries(others))
    assert.doesNotMatch(String(needs), new RegExp(JOB), name);
});
