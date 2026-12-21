import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { buildPlanReport, planMarker } from "../cli/src/ci-recovery/plan-report.mjs";

const policyText = readFileSync(
  new URL("./fixtures/ci-recovery/plan/policy-ci.yml", import.meta.url),
  "utf8",
);
const HEAD = "a".repeat(40);
const base = {
  env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
  policyText,
  repo: { defaultBranch: "main", branches: ["main"] },
  workflow: "plan-implement-review",
  runKind: "implementation",
  issue: 12,
  head: HEAD,
};

test("the marker names the issue and the failed head, and opens the report", () => {
  const { body, marker } = buildPlanReport(base);
  assert.equal(marker, planMarker({ issue: 12, head: HEAD }));
  assert.equal(marker, `<!-- ci-recovery:plan v=1 issue=12 head=${HEAD} -->`);
  assert.ok(body.startsWith(`${marker}\n`));
});

test("an enabled run with a valid policy says what could run and that the failure is unknown", () => {
  const { body, plan, post } = buildPlanReport(base);
  assert.equal(post, true);
  assert.equal(plan.action, "blocked");
  assert.equal(plan.code, "no-separable-fix");
  for (const line of [
    "Recovery enabled: yes",
    "Policy: valid",
    "Workflow plan-implement-review selected: yes",
    "Run kind: implementation, accepted",
    "Owner: implementation issue-12",
    "Rounds left: 1 per push, 3 per pull request",
    "Stop state: none",
    "Adapter answer for the failed verify: blocked (no-separable-fix)",
  ])
    assert.ok(body.includes(line), line);
  assert.match(body, /category, origin and paths are unknown/i);
  assert.doesNotMatch(body, /would (run|start|push|repair)/i);
});

test("a policy that does not select the workflow says so", () => {
  const { body } = buildPlanReport({ ...base, workflow: "other" });
  assert.ok(body.includes("Workflow other selected: no"));
});

test("no policy file reports it absent, and a broken one reports a bounded reason", () => {
  assert.ok(buildPlanReport({ ...base, policyText: null }).body.includes("Policy: absent"));
  const broken = buildPlanReport({ ...base, policyText: "version: 1\nbogus: x\n" });
  assert.match(broken.body, /Policy: invalid/);
  assert.ok(broken.body.split("\n").every((line) => line.length <= 300));
});

test("a run where recovery is not enabled yields no report to post", () => {
  const { plan, post } = buildPlanReport({ ...base, env: {} });
  assert.equal(plan.code, "recovery-not-enabled");
  assert.equal(post, false);
});

test("a run kind other than implementation is refused and posts nothing", () => {
  for (const runKind of ["factory", "pull-request", undefined, 7, ""]) {
    const result = buildPlanReport({ ...base, runKind });
    assert.equal(result.post, false, String(runKind));
    assert.equal(result.body, null);
    assert.notEqual(result.plan.action, "blocked");
  }
});

test("the report carries nothing a log could, whatever the policy file says", () => {
  const { body } = buildPlanReport({
    ...base,
    policyText: `version: 1\nworkflows:\n  - "x"\nbranches:\n  default: main\n${"y".repeat(500)}: z\n`,
  });
  assert.ok(body.length < 2000);
  assert.doesNotMatch(body, /```|<script|\r/);
});
