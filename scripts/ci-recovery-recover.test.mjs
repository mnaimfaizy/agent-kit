import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";
import {
  clearStop,
  emptyRecovery,
  limitsLeft,
  planRecovery,
  startRound,
} from "../cli/src/ci-recovery/recover.mjs";

const H1 = "1".repeat(40);
const H2 = "2".repeat(40);
const H3 = "3".repeat(40);
const POLICY = (mode = "repair", env = { AGENT_KIT_CI_RECOVERY_ENABLED: "true" }) =>
  resolveRecoveryPolicy({
    base: `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: ${mode}\n  forks: "off"\njobs:\n  - name: "flaky-e2e"\n    retry: true\n  - name: "unit"\nevidence:\n  access: metadata\n`,
    repo: { defaultBranch: "main", branches: ["main"] },
    env,
  });
const POLICY_JOBS = (jobs, forks = "off") =>
  resolveRecoveryPolicy({
    base: `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: repair\n  forks: "${forks}"\njobs:\n${jobs}evidence:\n  access: metadata\n`,
    repo: { defaultBranch: "main", branches: ["main"] },
    env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
  });
const OWNER = { kind: "implementation", id: "issue-7", source: "trusted-record" };
const lint = {
  id: "lint-1",
  check: "Lint",
  category: "lint",
  origin: "introduced",
  paths: ["cli/src/a.mjs"],
};
const inherited = {
  id: "base-1",
  check: "Contract",
  category: "contract",
  origin: "inherited",
  paths: ["cli/src/b.mjs"],
};
const input = (over = {}) => ({
  policy: POLICY(),
  workflow: "CI",
  owner: OWNER,
  target: { pr: null },
  live: { head: H1 },
  observed: { head: H1, ci: "failed", failures: [lint] },
  ...over,
});

describe("off by default", () => {
  it("does nothing while recovery is not enabled, whatever else is set", () => {
    for (const env of [
      {},
      { AGENT_KIT_CI_RECOVERY_ENABLED: "false" },
      { AGENT_KIT_CI_RECOVERY_ENABLED: "1" },
    ]) {
      const plan = planRecovery(input({ policy: POLICY("repair", env) }));
      assert.equal(plan.action, "none");
      assert.equal(plan.code, "recovery-not-enabled");
    }
  });
});

describe("ownership", () => {
  it("refuses a Factory task and an Orchestrate Delegation from trusted records", () => {
    const factory = planRecovery(
      input({ owner: { kind: "factory-task", id: "t1", source: "trusted-record" } }),
    );
    const builder = planRecovery(
      input({ owner: { kind: "orchestrate-delegation", id: "d1", source: "trusted-record" } }),
    );
    assert.deepEqual([factory.action, factory.code], ["refuse", "owned-by-dispatcher"]);
    assert.deepEqual([builder.action, builder.code], ["refuse", "owned-by-builder"]);
  });

  it("refuses an owner that is not a trusted record, such as one named by a branch", () => {
    const plan = planRecovery(
      input({ owner: { kind: "implementation", id: "x", source: "branch-name" } }),
    );
    assert.equal(plan.code, "untrusted-owner");
  });

  it("refuses a damaged state and damaged input with its own code", () => {
    for (const state of [null, [], { version: 2 }]) {
      assert.equal(planRecovery(input({ state })).code, "damaged-state");
    }
    assert.equal(planRecovery(null).code, "bad-input");
  });
});

describe("before a pull request exists, and on an ordinary one", () => {
  it("repairs a separable failure on the implementation branch and keeps the pull request a draft", () => {
    const plan = planRecovery(input());
    assert.equal(plan.action, "repair");
    assert.deepEqual(plan.fixes, ["lint-1"]);
    assert.deepEqual(plan.allowedPaths, ["cli/src/a.mjs"]);
    assert.equal(plan.draft, "stays");
    assert.equal(plan.blocked, true);
  });

  it("repairs on an ordinary pull request too", () => {
    const plan = planRecovery(
      input({
        target: { pr: 12 },
        owner: { kind: "pull-request", id: "pull-request-12", source: "trusted-record" },
      }),
    );
    assert.equal(plan.action, "repair");
  });

  it("offers only a suggestion when the policy allows no repair", () => {
    const plan = planRecovery(input({ policy: POLICY("suggest") }));
    assert.equal(plan.action, "suggest");
    assert.ok(plan.reasons.length > 0);
  });

  it("refuses a fork", () => {
    assert.equal(planRecovery(input({ target: { pr: 3, fork: true } })).action, "refuse");
  });
});

describe("mixed blockers", () => {
  it("goes ahead with the separable fix while the inherited failure waits for a person", () => {
    const plan = planRecovery(
      input({ observed: { head: H1, ci: "failed", failures: [lint, inherited] } }),
    );
    assert.equal(plan.action, "repair");
    assert.deepEqual(plan.fixes, ["lint-1"]);
    assert.deepEqual(plan.waiting, ["base-1"]);
    assert.equal(plan.blocked, true);
  });

  it("leaves a failure of a job excluded from recovery waiting, not repaired", () => {
    const policy = POLICY_JOBS('  - name: "release-notes"\n    recover: false\n');
    const skipped = { ...lint, id: "lint-2", job: "release-notes" };
    const plan = planRecovery(
      input({ policy, observed: { head: H1, ci: "failed", failures: [lint, skipped] } }),
    );
    assert.deepEqual([plan.action, plan.fixes, plan.waiting], ["repair", ["lint-1"], ["lint-2"]]);
    const only = planRecovery(
      input({ policy, observed: { head: H1, ci: "failed", failures: [skipped] } }),
    );
    assert.deepEqual([only.action, only.code], ["blocked", "no-separable-fix"]);
  });
  it("holds when no failure is separable", () => {
    const plan = planRecovery(
      input({ observed: { head: H1, ci: "failed", failures: [inherited] } }),
    );
    assert.deepEqual([plan.action, plan.code], ["blocked", "no-separable-fix"]);
  });

  it("does not call a failure with an unknown origin or no named paths separable", () => {
    const unknown = { ...lint, origin: "unknown" };
    const unscoped = { ...lint, paths: [] };
    for (const f of [unknown, unscoped, { ...lint, category: "security" }]) {
      assert.equal(
        planRecovery(input({ observed: { head: H1, ci: "failed", failures: [f] } })).action,
        "blocked",
      );
    }
  });
});

describe("author pushes", () => {
  it("abandons an unpublished correction when the author pushes, and keeps the author's commits", () => {
    for (const phase of ["repair", "verifying", "verified"]) {
      const plan = planRecovery(input({ live: { head: H2 }, inFlight: { head: H1, phase } }));
      assert.equal(plan.action, "abandon");
      assert.equal(plan.during, phase);
      assert.equal(plan.preserve, "author-commits");
      assert.equal(plan.discard, "unpublished-correction");
    }
  });

  it("does not take the repair's own published commit for an author's push", () => {
    const state = { ...emptyRecovery(), ownHeads: [H2] };
    const plan = planRecovery(
      input({
        state,
        live: { head: H2 },
        observed: { head: H2, ci: "pending", failures: [] },
        inFlight: { head: H1, phase: "published" },
      }),
    );
    assert.notEqual(plan.action, "abandon");
  });
});

describe("fresh CI", () => {
  it("waits on a result for an older commit and never counts it", () => {
    const plan = planRecovery(
      input({ live: { head: H2 }, observed: { head: H1, ci: "passed", failures: [] } }),
    );
    assert.deepEqual([plan.action, plan.code], ["wait", "stale-ci"]);
  });

  it("waits while CI is pending or unreadable", () => {
    assert.equal(
      planRecovery(input({ observed: { head: H1, ci: "pending", failures: [] } })).code,
      "ci-pending",
    );
    assert.equal(
      planRecovery(input({ observed: { head: H1, ci: "weird", failures: [] } })).code,
      "ci-unknown",
    );
  });

  it("is done only when the current head passes, recovered only on the repair's own commit", () => {
    const own = { ...emptyRecovery(), ownHeads: [H2] };
    const passed = (head) => ({ live: { head }, observed: { head, ci: "passed", failures: [] } });
    assert.equal(planRecovery(input({ state: own, ...passed(H2) })).recovered, true);
    assert.equal(planRecovery(input({ ...passed(H1) })).recovered, false);
  });
});

describe("retry", () => {
  const flaky = {
    id: "e2e-1",
    check: "E2E",
    category: "flaky",
    origin: "unknown",
    job: "flaky-e2e",
  };
  const failing = (failures, head = H1) => ({ head, ci: "failed", failures });
  const retry = (over = {}) => ({
    jobs: [{ name: "flaky-e2e", dependants: [{ name: "report", safe: true }], ...over }],
  });
  const ask = (over = {}) => input({ retry: retry(), observed: failing([flaky]), ...over });

  it("retries a transient failure of the named job on the live head, once", () => {
    const first = planRecovery(ask());
    assert.deepEqual([first.action, first.jobs], ["retry", ["flaky-e2e"]]);
    assert.deepEqual(first.state.retries, { [`e2e-1@${H1}`]: 1 });
    const second = planRecovery(ask({ state: first.state }));
    assert.deepEqual([second.action, second.code], ["refuse", "retry-spent"]);
  });
  it("grants a new retry for the same failure on a new head", () => {
    const first = planRecovery(ask());
    const later = ask({
      state: first.state,
      live: { head: H3 },
      observed: failing([flaky], H3),
    });
    assert.equal(planRecovery(later).action, "retry");
  });
  it("refuses without recovery enablement", () => {
    assert.equal(planRecovery(ask({ policy: POLICY("repair", {}) })).action, "none");
  });
  it("applies the policy's own retry check: unselected workflow, fork, excluded job, mode", () => {
    const code = (over) => planRecovery(ask(over));
    assert.equal(code({ workflow: "Deploy" }).action, "refuse");
    assert.equal(code({ target: { pr: 3, fork: true } }).action, "refuse");
    const excluded = POLICY_JOBS('  - name: "flaky-e2e"\n    retry: true\n    recover: false\n');
    assert.equal(code({ policy: excluded }).action, "refuse");
    assert.equal(code({ policy: POLICY("diagnose"), target: { pr: 3 } }).action, "refuse");
  });
  it("refuses a retry of a branch failure under a mode below the retry floor", () => {
    assert.equal(planRecovery(ask({ policy: POLICY("off") })).action, "refuse");
  });
  it("refuses a job with no retry permission", () => {
    const unit = { ...flaky, job: "unit" };
    const plan = planRecovery(
      input({ retry: { jobs: [{ name: "unit", dependants: [] }] }, observed: failing([unit]) }),
    );
    assert.deepEqual([plan.action, plan.code], ["refuse", "retry-not-permitted"]);
  });
  it("refuses unsafe, unknown or unmarked dependants", () => {
    const code = (dependants) => planRecovery(ask({ retry: retry({ dependants }) })).code;
    assert.equal(code([{ name: "deploy", safe: false }]), "dependants-unsafe");
    assert.equal(code([{ name: "x" }]), "dependants-unsafe");
    assert.equal(code([{ name: "x", safe: "yes" }]), "dependants-unsafe");
    assert.equal(code(undefined), "dependants-unknown");
  });
  it("grants nothing for a result on an older commit, a pending, a passing or an unknown CI", () => {
    const code = (observed) => planRecovery(ask({ observed })).code;
    assert.equal(code(failing([flaky], H2)), "stale-ci");
    assert.equal(code({ head: H1, ci: "pending", failures: [] }), "ci-pending");
    assert.equal(
      planRecovery(ask({ observed: { head: H1, ci: "passed", failures: [] } })).action,
      "done",
    );
    assert.equal(code({ head: H1, ci: "weird", failures: [] }), "ci-unknown");
  });
  it("refuses a failure that is not transient and a job that did not fail", () => {
    const lintJob = { ...lint, job: "flaky-e2e" };
    assert.equal(planRecovery(ask({ observed: failing([lintJob]) })).code, "not-transient");
    assert.equal(planRecovery(ask({ observed: failing([lint]) })).code, "job-not-failed");
    const inheritedFlake = { ...flaky, origin: "inherited" };
    assert.equal(planRecovery(ask({ observed: failing([inheritedFlake]) })).code, "not-transient");
  });
  it("is stopped by a stop in force and refuses a damaged job entry", () => {
    const stopped = { ...emptyRecovery(), stop: { reason: "no-progress" } };
    assert.equal(planRecovery(ask({ state: stopped })).action, "stop");
    assert.equal(planRecovery(ask({ retry: { jobs: [null] } })).code, "no-job-named");
  });
  it("refuses a request that names no job, and an inherited job name", () => {
    assert.equal(planRecovery(ask({ retry: { jobs: [] } })).code, "no-job-named");
    const odd = { ...flaky, job: "constructor" };
    const plan = planRecovery(
      input({
        retry: { jobs: [{ name: "constructor", dependants: [] }] },
        observed: failing([odd]),
      }),
    );
    assert.equal(plan.code, "retry-not-permitted");
  });
});

describe("round limits", () => {
  it("stops at the strictest limit that applies and names it", () => {
    const state = startRound(emptyRecovery(), { head: H1 });
    const plan = planRecovery(input({ state }));
    assert.deepEqual([plan.action, plan.code], ["stop", "round-limit"]);
    assert.equal(plan.limit.name, "per-push");
    assert.deepEqual(plan.reasons, ["per-push-limit"]);
  });
  it("lets an extra caller limit be the strictest, and an unreadable one is empty", () => {
    assert.equal(planRecovery(input({ limits: { "factory-slot": 0 } })).limit.name, "factory-slot");
    assert.equal(planRecovery(input({ limits: { "factory-slot": "many" } })).code, "round-limit");
  });
  it("lets an extra limit tighten a built-in counter, never loosen it", () => {
    const state = startRound(emptyRecovery(), { head: H1 });
    assert.equal(planRecovery(input({ state, limits: { "per-push": 5 } })).code, "round-limit");
    assert.equal(
      limitsLeft(emptyRecovery(), { head: H1, extra: { "per-push": 0 } })["per-push"],
      0,
    );
  });
  it("reads a damaged limits value as no extra limit rather than throwing", () => {
    assert.equal(planRecovery(input({ limits: null })).action, "repair");
  });
  it("counts a watch only when one is running", () => {
    const left = limitsLeft(emptyRecovery(), { head: H1, watch: true });
    assert.ok("per-watch" in left);
    assert.ok(!("per-watch" in limitsLeft(emptyRecovery(), { head: H1 })));
  });
  it("does not renew a spent budget for a repair push, but does count a new author head", () => {
    let state = startRound(emptyRecovery(), { head: H1 });
    assert.equal(limitsLeft(state, { head: H3 })["per-push"], 1);
    assert.equal(limitsLeft(state, { head: H3 })["per-pull-request"], 2);
  });
  it("a stop clears only when a person resumes it", () => {
    const stopped = { ...emptyRecovery(), stop: { reason: "no-progress" } };
    assert.equal(planRecovery(input({ state: stopped })).action, "stop");
    assert.equal(planRecovery(input({ state: clearStop(stopped) })).action, "repair");
  });
  it("honours a maintainer's stop on the pull request", () => {
    const routeState = { version: 1, repositoryStop: { scope: "repository" }, prs: {} };
    const plan = planRecovery(input({ target: { pr: 4 }, routeState }));
    assert.equal(plan.code, "stopped-by-maintainer");
  });
  it("honours a stop kept under the issue when there is no pull request, and no other", () => {
    const stop = { scope: "pull-request", by: "mia", atMs: 1 };
    const routeState = { version: 1, repositoryStop: null, prs: { "issue-9": { stop } } };
    const plan = planRecovery(input({ target: { pr: null, issue: 9 }, routeState }));
    assert.equal(plan.code, "stopped-by-maintainer");
    assert.notEqual(
      planRecovery(input({ target: { pr: null, issue: 10 }, routeState })).code,
      "stopped-by-maintainer",
    );
    // A pull request opened for the branch since does not lift it.
    assert.equal(
      planRecovery(input({ target: { pr: 4, issue: 9 }, routeState })).code,
      "stopped-by-maintainer",
    );
    assert.notEqual(
      planRecovery(input({ target: { pr: null }, routeState })).code,
      "stopped-by-maintainer",
    );
  });
});

describe("no progress and new regressions", () => {
  const awaiting = { head: H2, fixed: ["lint-1"], before: ["lint-1", "base-1"] };
  const after = (failures) => ({
    state: { ...emptyRecovery(), ownHeads: [H2], awaiting },
    live: { head: H2 },
    observed: { head: H2, ci: "failed", failures },
  });
  it("stops when the fixed failure is still failing", () => {
    const plan = planRecovery(input(after([lint, inherited])));
    assert.deepEqual([plan.action, plan.code], ["stop", "no-progress"]);
    assert.equal(plan.state.stop.reason, "no-progress");
  });
  it("stops on a failure that was not there before, unless it is plainly not ours", () => {
    const fresh = {
      id: "type-1",
      check: "Types",
      category: "type",
      origin: "introduced",
      paths: ["x.mjs"],
    };
    assert.equal(planRecovery(input(after([inherited, fresh]))).code, "new-regression");
    assert.equal(
      planRecovery(input(after([inherited, { ...fresh, origin: "weird" }]))).code,
      "new-regression",
    );
    assert.notEqual(
      planRecovery(input(after([inherited, { ...fresh, origin: "external" }]))).code,
      "new-regression",
    );
  });
  it("carries on when the fix landed and only the waiting failure remains", () => {
    const plan = planRecovery(input(after([inherited])));
    assert.deepEqual([plan.action, plan.code], ["blocked", "no-separable-fix"]);
    assert.equal(plan.state.awaiting, null);
    assert.deepEqual(plan.waiting, ["base-1"]);
  });
});
