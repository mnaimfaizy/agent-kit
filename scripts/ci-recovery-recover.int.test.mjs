// One recovery round end to end with the Stub model for the agent, a real budget ledger and an
// isolated sandbox for the writes. Verification and publication are stubbed here: their own
// suites prove them, and this one proves what recovery does with each answer.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dayOf, usage } from "../cli/src/ci-recovery/budget.mjs";
import { memoryStore } from "../cli/src/ci-recovery/budget-store.mjs";
import { planIsolation, runIsolated } from "../cli/src/ci-recovery/isolate.mjs";
import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";
import { emptyRecovery, planRecovery, runRecovery } from "../cli/src/ci-recovery/recover.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { implementRecoveryPlan } from "../cli/src/ci-recovery/recover-implement.mjs";
import { runCommand } from "./ci-recovery-isolate-exec.mjs";
import { withSandbox } from "./ci-recovery-replay.mjs";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const H1 = "1".repeat(40);
const H2 = "2".repeat(40);
const H3 = "3".repeat(40);
const ENABLED = { AGENT_KIT_CI_RECOVERY_ENABLED: "true" };
const POLICY_TEXT = `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: repair\n  forks: "off"\nevidence:\n  access: metadata\n`;
const REPO = { defaultBranch: "main", branches: ["main"] };
const policy = resolveRecoveryPolicy({ base: POLICY_TEXT, repo: REPO, env: ENABLED });
const OWNER = { kind: "implementation", id: "issue-7", source: "trusted-record" };
const lint = {
  id: "lint-1",
  check: "Lint",
  category: "lint",
  origin: "introduced",
  paths: ["cli/src/a.mjs"],
};
const waits = {
  id: "base-1",
  check: "Contract",
  category: "contract",
  origin: "inherited",
  paths: [],
};
const failed = (failures, head = H1) => ({ head, ci: "failed", failures });
const input = (over = {}) => ({
  policy,
  workflow: "CI",
  owner: OWNER,
  target: { pr: null },
  live: { head: H1 },
  observed: failed([lint]),
  ...over,
});

function stateStore(initial = emptyRecovery()) {
  let current = initial;
  return {
    get: () => current,
    async saveState({ expected, next }) {
      await Promise.resolve();
      if (JSON.stringify(expected) !== JSON.stringify(current)) return false;
      current = structuredClone(next);
      return true;
    },
  };
}

function harness(sandbox, { cap = 5_000_000, heads = [H1, H1], verify, publish } = {}) {
  const store = memoryStore();
  const calls = { repair: 0, verify: 0, publish: 0 };
  const queue = [...heads];
  const states = stateStore();
  const steps = {
    saveState: states.saveState,
    repair: async () => {
      calls.repair += 1;
      return runIsolated({
        plan: planIsolation({
          operation: "repair",
          env: { AGENT_KIT_CI_RECOVERY_HARNESS: "claude-code" },
        }),
        sandboxDir: sandbox.dir,
        store,
        id: `round-${calls.repair}`,
        nowMs: NOW,
        cap,
        commands: ["printf fixed > fix.txt"],
        startModel: startStubModel,
        execute: runCommand,
      });
    },
    verify: async () => {
      calls.verify += 1;
      return verify ?? { status: "verified" };
    },
    liveHead: async () => (queue.length > 1 ? queue.shift() : queue[0]),
    publish: async () => {
      calls.publish += 1;
      return publish ?? { status: "published", commit: H2 };
    },
  };
  return { steps, calls, store, states };
}

const spent = async (store) => usage((await store.read()).ledger, dayOf(NOW));

describe("a failure before the pull request exists", () => {
  it("runs the Stub agent, verifies, publishes and requires fresh CI, charging the budget", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls, store } = harness(sandbox);
      const out = await runRecovery(input(), steps);
      assert.deepEqual([out.action, out.commit, out.requiresFreshCi], ["published", H2, true]);
      assert.deepEqual(calls, { repair: 1, verify: 1, publish: 1 });
      assert.ok((await spent(store)).spent > 0);
      assert.equal(out.state.rounds.total, 1);
      assert.equal(out.state.rounds.byHead[H2], 1);
      assert.deepEqual(out.state.ownHeads, [H2]);

      const older = planRecovery(
        input({ state: out.state, live: { head: H2 }, observed: failed([lint], H1) }),
      );
      assert.equal(older.code, "stale-ci");
      const pending = planRecovery(
        input({
          state: out.state,
          live: { head: H2 },
          observed: { head: H2, ci: "pending", failures: [] },
        }),
      );
      assert.equal(pending.code, "ci-pending");
      const passed = planRecovery(
        input({
          state: out.state,
          live: { head: H2 },
          observed: { head: H2, ci: "passed", failures: [] },
        }),
      );
      assert.deepEqual([passed.action, passed.recovered], ["done", true]);
    });
  });

  it("goes ahead with the separable fix and still reports the pull request as blocked", async () => {
    await withSandbox(async (sandbox) => {
      const { steps } = harness(sandbox);
      const out = await runRecovery(input({ observed: failed([lint, waits]) }), steps);
      assert.equal(out.action, "published");
      assert.deepEqual(out.waiting, ["base-1"]);
      assert.equal(out.blocked, true);
      assert.equal(out.draft, "stays");
    });
  });

  it("never renews the budget with its own push: a second failure on the repair is stopped", async () => {
    await withSandbox(async (sandbox) => {
      const first = await runRecovery(input(), harness(sandbox).steps);
      const again = await runRecovery(
        input({
          state: { ...first.state, awaiting: null },
          live: { head: H2 },
          observed: failed([{ ...lint, id: "lint-2" }], H2),
        }),
        harness(sandbox).steps,
      );
      assert.deepEqual([again.action, again.code], ["stop", "round-limit"]);
      assert.equal(again.limit.name, "per-push");
    });
  });
});

describe("author pushes", () => {
  it("abandons during verification, publishes nothing and still spends the round", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls } = harness(sandbox, { heads: [H1, H3] });
      const out = await runRecovery(input(), steps);
      assert.deepEqual(
        [out.action, out.during, out.preserve],
        ["abandon", "verification", "author-commits"],
      );
      assert.equal(calls.publish, 0);
      assert.equal(out.state.rounds.total, 1);
    });
  });

  it("publishes nothing when the live head cannot be read", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls } = harness(sandbox);
      steps.liveHead = async () => {
        throw new Error("offline");
      };
      assert.equal((await runRecovery(input(), steps)).action, "abandon");
      assert.equal(calls.publish, 0);
    });
  });

  it("abandons when the author pushed while the agent ran", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls } = harness(sandbox, { heads: [H3] });
      const out = await runRecovery(input(), steps);
      assert.deepEqual([out.action, out.during], ["abandon", "repair"]);
      assert.equal(calls.verify + calls.publish, 0);
    });
  });
});

describe("a failed correction", () => {
  for (const status of [
    "still-failing",
    "broader-failed",
    "not-reproduced",
    "inconclusive",
    "refused",
  ]) {
    it(`publishes nothing when verification says ${status}, and stops until a person resumes`, async () => {
      await withSandbox(async (sandbox) => {
        const { steps, calls } = harness(sandbox, { verify: { status } });
        const out = await runRecovery(input(), steps);
        assert.deepEqual([out.action, out.code], ["stop", "failed-correction"]);
        assert.equal(calls.publish, 0);
        assert.equal(planRecovery(input({ state: out.state })).code, "failed-correction");
      });
    });
  }

  it("treats a verification that throws as a failed correction", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls } = harness(sandbox);
      steps.verify = async () => {
        throw new Error("boom");
      };
      assert.equal((await runRecovery(input(), steps)).code, "failed-correction");
      assert.equal(calls.publish, 0);
    });
  });

  it("offers a suggestion, never a publication, when verification needs a person's approval", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls } = harness(sandbox, { verify: { status: "needs-approval" } });
      const out = await runRecovery(input(), steps);
      assert.equal(out.action, "suggest");
      assert.equal(calls.publish, 0);
    });
  });
});

describe("publication answers", () => {
  it("keeps the safe state and tells a person when the push may have landed", async () => {
    for (const publish of [
      { status: "refused", code: "publish-failed" },
      { status: "pushed-incomplete", commit: H2 },
      { status: "refused", code: "push-unconfirmed" },
    ]) {
      await withSandbox(async (sandbox) => {
        const out = await runRecovery(input(), harness(sandbox, { publish }).steps);
        assert.equal(out.action, "needs-person");
        assert.equal(out.state.stop.reason, out.code);
        if (publish.commit) {
          assert.deepEqual(out.state.ownHeads, [H2]);
          assert.equal(out.state.rounds.byHead[H2], 1);
        }
      });
    }
  });
  it("carries the round of a commit already pushed while publication is in progress", async () => {
    await withSandbox(async (sandbox) => {
      const out = await runRecovery(
        input(),
        harness(sandbox, { publish: { status: "in-progress", commit: H2 } }).steps,
      );
      assert.equal(out.action, "wait");
      assert.deepEqual(out.state.ownHeads, [H2]);
    });
  });
  it("stops on a plain refusal and waits on one already in progress", async () => {
    await withSandbox(async (sandbox) => {
      const refused = await runRecovery(
        input(),
        harness(sandbox, { publish: { status: "refused", code: "head-moved" } }).steps,
      );
      assert.deepEqual([refused.action, refused.code], ["stop", "head-moved"]);
      const racing = await runRecovery(
        input(),
        harness(sandbox, { publish: { status: "in-progress" } }).steps,
      );
      assert.equal(racing.action, "wait");
    });
  });
});

describe("stopping", () => {
  it("stops after a repair when the fixed failure is still there, and on a new regression", async () => {
    await withSandbox(async (sandbox) => {
      const out = await runRecovery(
        input({ observed: failed([lint, waits]) }),
        harness(sandbox).steps,
      );
      const again = (failures) =>
        planRecovery(
          input({ state: out.state, live: { head: H2 }, observed: failed(failures, H2) }),
        );
      assert.equal(again([lint, waits]).code, "no-progress");
      const fresh = {
        id: "type-1",
        check: "Types",
        category: "type",
        origin: "introduced",
        paths: ["x"],
      };
      assert.equal(again([waits, fresh]).code, "new-regression");
      assert.equal(again([waits]).action, "blocked");
    });
  });

  it("refuses when the budget is spent, spends no round and leaves monitoring on", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls, states } = harness(sandbox, { cap: 1000 });
      const out = await runRecovery(input(), steps);
      assert.equal(out.action, "refuse");
      assert.equal(out.monitoring, "continues");
      assert.equal(states.get().rounds.total, 0);
      assert.equal(calls.verify + calls.publish, 0);
    });
  });
});

describe("a round is recorded before the agent starts", () => {
  it("has spent the round when the run is killed while the agent works", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, states } = harness(sandbox);
      steps.repair = () => new Promise(() => {});
      await Promise.race([runRecovery(input(), steps), new Promise((r) => setTimeout(r, 20))]);
      assert.equal(states.get().rounds.total, 1);
      assert.equal(states.get().rounds.byHead[H1], 1);
    });
  });

  it("starts one agent when two runs read the same state, and the loser refuses", async () => {
    await withSandbox(async (sandbox) => {
      const { steps, calls } = harness(sandbox);
      const [a, b] = await Promise.all([runRecovery(input(), steps), runRecovery(input(), steps)]);
      assert.equal(calls.repair, 1);
      assert.deepEqual([a.action, b.action].sort(), ["published", "refuse"]);
      const loser = a.action === "refuse" ? a : b;
      assert.equal(loser.code, "round-not-recorded");
    });
  });

  it("starts no agent when the write fails, throws or is not a literal true", async () => {
    for (const saveState of [
      async () => false,
      async () => {
        throw new Error("down");
      },
      async () => "yes",
      undefined,
    ]) {
      await withSandbox(async (sandbox) => {
        const { steps, calls } = harness(sandbox);
        steps.saveState = saveState;
        const out = await runRecovery(input(), steps);
        assert.deepEqual([out.action, out.code], ["refuse", "round-not-recorded"]);
        assert.equal(calls.repair, 0);
      });
    }
  });
});

describe("existing installations", () => {
  it("call no step while recovery is not enabled", async () => {
    const calls = [];
    const never = (name) => async () => calls.push(name);
    const off = resolveRecoveryPolicy({ base: POLICY_TEXT, repo: REPO, env: {} });
    const out = await runRecovery(input({ policy: off }), {
      saveState: never("saveState"),
      repair: never("repair"),
      verify: never("verify"),
      liveHead: never("liveHead"),
      publish: never("publish"),
    });
    assert.equal(out.action, "none");
    assert.deepEqual(calls, []);
  });

  it("get the same answer from the Stage adapter, which refuses a Factory run and an unreadable kind", () => {
    const base = {
      policyText: POLICY_TEXT,
      repo: REPO,
      workflow: "CI",
      issue: 7,
      head: H1,
      observed: failed([lint]),
    };
    const run = (over) => implementRecoveryPlan({ ...base, env: ENABLED, ...over });
    assert.equal(run({ runKind: "implementation", env: {} }).action, "none");
    assert.equal(run({ runKind: "implementation" }).action, "repair");
    assert.equal(run({ runKind: "factory" }).code, "owned-by-dispatcher");
    for (const runKind of [undefined, null, "", "Implementation", "constructor", 7]) {
      assert.equal(run({ runKind }).code, "run-kind-unreadable");
    }
    assert.equal(emptyRecovery().stop, null);
  });

  it("honours a stop kept under the implementation issue, and only that issue's", () => {
    const stop = { scope: "pull-request", by: "mia", atMs: 1 };
    const routeState = { version: 1, repositoryStop: null, prs: { "issue-7": { stop } } };
    const base = {
      policyText: POLICY_TEXT,
      repo: REPO,
      workflow: "CI",
      head: H1,
      observed: failed([lint]),
      env: ENABLED,
      runKind: "implementation",
      routeState,
    };
    const stopped = implementRecoveryPlan({ ...base, issue: 7 });
    assert.deepEqual([stopped.action, stopped.code], ["stop", "stopped-by-maintainer"]);
    assert.equal(implementRecoveryPlan({ ...base, issue: 8 }).action, "repair");
  });
});
