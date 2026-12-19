import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";
import { planRecovery } from "../cli/src/ci-recovery/recover.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const fixture = (name) => read(`./fixtures/ci-recovery/recover/${name}`);

test("the fixture policy and mixed failure give a repair with the waiting failure kept apart", () => {
  const policy = resolveRecoveryPolicy({
    base: fixture("policy.yml"),
    repo: { defaultBranch: "main", branches: ["main"] },
    env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
  });
  const observed = JSON.parse(fixture("mixed.json"));
  const plan = planRecovery({
    policy,
    workflow: "CI",
    owner: { kind: "implementation", id: "issue-7", source: "trusted-record" },
    target: { pr: null },
    live: { head: observed.head },
    observed,
  });
  assert.equal(plan.action, "repair");
  assert.deepEqual(plan.fixes, ["lint-1"]);
  assert.deepEqual(plan.waiting, ["base-1"]);
});

test("the implement workflow does not mention recovery, so an installation behaves as it did", () => {
  const workflow = read("../.github/workflows/agent-implement-reusable.yml");
  assert.doesNotMatch(workflow, /ci-recovery|CI_RECOVERY|recover\.mjs/i);
});

test("no module here writes, spawns or reaches the network: every effect is an injected step", () => {
  for (const path of [
    "../cli/src/ci-recovery/recover.mjs",
    "../cli/src/ci-recovery/recover-implement.mjs",
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /node:(child_process|fs|net|http|https)|\bfetch\(|\bgh\b/, path);
  }
});

test("the Stage adapter has no caller in the Stage yet, so nothing runs it", () => {
  const callers = ["../cli/src/stage.mjs", "../cli/src/stage/implement.mjs"].map(read).join("\n");
  assert.doesNotMatch(callers, /recover-implement\.mjs|implementRecoveryPlan/);
});
