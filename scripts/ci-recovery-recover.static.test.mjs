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

const WORKFLOW = "../.github/workflows/agent-implement-reusable.yml";

/** Where a workflow text mentions recovery beyond what the report job is allowed to. */
function recoveryMentions(workflow) {
  const start = workflow.indexOf("\n  recovery-plan:\n");
  if (start === -1) return ["no recovery-plan job"];
  const next = /\n {2}[a-z][a-z-]*:\n/g;
  next.lastIndex = start + 1;
  const end = next.exec(workflow)?.index ?? workflow.length;
  const outside = workflow.slice(0, start) + workflow.slice(end);
  const inside = workflow
    .slice(start, end)
    .replaceAll("AGENT_KIT_CI_RECOVERY_ENABLED", "")
    .replaceAll("ci-recovery.config.yml", "")
    .replaceAll("recovery plan", "");
  const pattern = /ci-recovery|CI_RECOVERY|recover\.mjs|recovery plan/i;
  return [
    ...(pattern.test(outside) ? ["outside the report job"] : []),
    ...(/ci-recovery|CI_RECOVERY|recover\.mjs/i.test(inside)
      ? ["other text in the report job"]
      : []),
  ];
}

test("the implement workflow mentions recovery only in the report job: the switch, the policy file and the one command", () => {
  assert.deepEqual(recoveryMentions(read(WORKFLOW)), []);
});

test("a mention anywhere else in the implement workflow still fails the guard", () => {
  const workflow = read(WORKFLOW);
  for (const extra of [
    "      - run: echo $AGENT_KIT_CI_RECOVERY_ENABLED",
    "      - run: node cli/src/ci-recovery/recover.mjs",
    "      - run: agent-kit recovery plan",
  ]) {
    const outside = workflow.replace(
      "\n  report:\n",
      `\n  stray:\n    steps:\n${extra}\n\n  report:\n`,
    );
    assert.deepEqual(recoveryMentions(outside), ["outside the report job"], extra);
  }
  const inside = workflow.replace(
    "      - name: Report what recovery would do",
    "      # see ci-recovery/budget\n      - name: Report what recovery would do",
  );
  assert.deepEqual(recoveryMentions(inside), ["other text in the report job"]);
});

test("no module here writes, spawns or reaches the network: every effect is an injected step", () => {
  for (const path of [
    "../cli/src/ci-recovery/recover.mjs",
    "../cli/src/ci-recovery/recover-implement.mjs",
    "../cli/src/ci-recovery/plan-report.mjs",
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /node:(child_process|fs|net|http|https)|\bfetch\(|\bgh\b/, path);
  }
});

test("the Stage adapter has no caller in the Stage yet, so nothing runs it", () => {
  const callers = ["../cli/src/stage.mjs", "../cli/src/stage/implement.mjs"].map(read).join("\n");
  assert.doesNotMatch(callers, /recover-implement\.mjs|implementRecoveryPlan/);
});
