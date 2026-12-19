import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { resolvePolicy } from "../cli/src/ci-recovery/policy.mjs";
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
  resolvePolicy({
    base: `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: ${mode}\n  forks: "off"\njobs:\n  - name: "flaky-e2e"\n    retry: true\n  - name: "unit"\nevidence:\n  access: metadata\n`,
    repo: { defaultBranch: "main", branches: ["main"] },
    env,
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
  const retry = (over = {}) => ({
    jobs: [{ name: "flaky-e2e", dependants: [{ name: "report", safe: true }], ...over }],
  });
  it("retries when recovery is enabled, retry is permitted and every dependant is safe", () => {
    const plan = planRecovery(input({ retry: retry() }));
    assert.deepEqual([plan.action, plan.jobs], ["retry", ["flaky-e2e"]]);
  });
  it("refuses without recovery enablement", () => {
    const plan = planRecovery(input({ retry: retry(), policy: POLICY("repair", {}) }));
    assert.equal(plan.action, "none");
  });
  it("refuses a job with no retry permission", () => {
    const plan = planRecovery(input({ retry: { jobs: [{ name: "unit", dependants: [] }] } }));
    assert.deepEqual([plan.action, plan.code], ["refuse", "retry-not-permitted"]);
  });
  it("refuses unsafe, unknown or unmarked dependants", () => {
    assert.equal(
      planRecovery(input({ retry: retry({ dependants: [{ name: "deploy", safe: false }] }) })).code,
      "dependants-unsafe",
    );
    assert.equal(
      planRecovery(input({ retry: retry({ dependants: [{ name: "x" }] }) })).code,
      "dependants-unsafe",
    );
    assert.equal(
      planRecovery(input({ retry: retry({ dependants: [{ name: "x", safe: "yes" }] }) })).code,
      "dependants-unsafe",
    );
    assert.equal(
      planRecovery(input({ retry: retry({ dependants: undefined }) })).code,
      "dependants-unknown",
    );
  });
  it("is stopped by a stop in force and refuses a damaged job entry", () => {
    const stopped = { ...emptyRecovery(), stop: { reason: "no-progress" } };
    assert.equal(planRecovery(input({ retry: retry(), state: stopped })).action, "stop");
    assert.equal(planRecovery(input({ retry: { jobs: [null] } })).code, "no-job-named");
  });
  it("refuses a request that names no job, and an inherited job name", () => {
    assert.equal(planRecovery(input({ retry: { jobs: [] } })).code, "no-job-named");
    assert.equal(
      planRecovery(input({ retry: { jobs: [{ name: "constructor", dependants: [] }] } })).code,
      "retry-not-permitted",
    );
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
