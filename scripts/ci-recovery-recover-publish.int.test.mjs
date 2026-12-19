// Recovery driving the real publishCorrection against a temporary git remote and a fixture
// store: a published correction, a person's push during verification and at the push, and a
// failed correction that is never published.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { memoryStore } from "../cli/src/ci-recovery/budget-store.mjs";
import { planIsolation, runIsolated } from "../cli/src/ci-recovery/isolate.mjs";
import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";
import { publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import { emptyRecovery, planRecovery, runRecovery } from "../cli/src/ci-recovery/recover.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { makeScenario, makeWorld, T0 } from "./fixtures/ci-recovery/publish/harness.mjs";
import { runCommand } from "./ci-recovery-isolate-exec.mjs";
import { withSandbox } from "./ci-recovery-replay.mjs";

const worlds = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.cleanup();
});

const POLICY_TEXT = `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: repair\n  forks: "off"\nevidence:\n  access: metadata\n`;
const policy = resolveRecoveryPolicy({
  base: POLICY_TEXT,
  repo: { defaultBranch: "main", branches: ["main"] },
  env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
});
const lint = {
  id: "lint-1",
  check: "Lint",
  category: "lint",
  origin: "introduced",
  paths: ["src/a.js"],
};

async function setup(sandbox, { verify = { status: "verified" }, beforeVerify } = {}) {
  const world = makeWorld();
  worlds.push(world);
  const scenario = await makeScenario(world);
  const head = world.tip();
  let current = emptyRecovery();
  const calls = { verify: 0, publish: 0 };
  const steps = {
    saveState: async ({ expected, next }) => {
      if (JSON.stringify(expected) !== JSON.stringify(current)) return false;
      current = structuredClone(next);
      return true;
    },
    repair: () =>
      runIsolated({
        plan: planIsolation({
          operation: "repair",
          env: { AGENT_KIT_CI_RECOVERY_HARNESS: "claude-code" },
        }),
        sandboxDir: sandbox.dir,
        store: memoryStore(),
        id: "round-1",
        nowMs: T0,
        cap: 5_000_000,
        commands: ["printf fixed > fix.txt"],
        startModel: startStubModel,
        execute: runCommand,
      }),
    verify: async () => {
      calls.verify += 1;
      await beforeVerify?.(world);
      return verify;
    },
    liveHead: async () => world.tip(),
    publish: async () => {
      calls.publish += 1;
      return publishCorrection(scenario.input());
    },
  };
  const input = {
    policy,
    workflow: "CI",
    owner: { kind: "pull-request", id: "pull-request-7", source: "trusted-record" },
    target: { pr: 7 },
    live: { head },
    observed: { head, ci: "failed", failures: [lint] },
  };
  return { world, scenario, steps, input, calls, head, state: () => current };
}

describe("recovery with the real publisher", () => {
  it("publishes the approved correction once and then waits for fresh CI on the new commit", async () => {
    await withSandbox(async (sandbox) => {
      const t = await setup(sandbox);
      const before = t.world.count();
      const out = await runRecovery(t.input, t.steps);
      assert.equal(out.action, "published");
      assert.equal(out.commit, t.world.tip());
      assert.equal(t.world.count(), before + 1);
      assert.deepEqual(t.scenario.ciCalls, [out.commit]);
      assert.deepEqual(out.state.ownHeads, [out.commit]);

      const old = planRecovery({
        ...t.input,
        state: out.state,
        live: { head: out.commit },
        observed: { head: t.head, ci: "passed", failures: [] },
      });
      assert.equal(old.code, "stale-ci");
    });
  });

  it("abandons when a person pushes during verification and publishes nothing", async () => {
    await withSandbox(async (sandbox) => {
      const t = await setup(sandbox, {
        beforeVerify: (world) => {
          world.human("README.md", "# edited by a person\n");
          world.push();
        },
      });
      const out = await runRecovery(t.input, t.steps);
      assert.deepEqual([out.action, out.during], ["abandon", "verification"]);
      assert.equal(t.calls.publish, 0);
      assert.equal(t.scenario.pushes.length, 0);
      assert.equal(t.world.show("README.md"), "# edited by a person");
    });
  });

  it("is refused by the publisher when a person pushes just before the push, keeping their commit", async () => {
    await withSandbox(async (sandbox) => {
      const t = await setup(sandbox);
      t.scenario.onLive = async (n) => {
        if (n !== 1) return;
        t.world.human("README.md", "# edited by a person\n");
        t.world.push();
      };
      const out = await runRecovery(t.input, t.steps);
      assert.equal(out.action, "stop");
      assert.equal(out.code, "branch-moved");
      assert.equal(t.calls.publish, 1);
      assert.equal(t.scenario.pushes.length, 0);
      assert.equal(t.world.show("README.md"), "# edited by a person");
    });
  });

  it("never publishes a correction that failed verification, and stops", async () => {
    await withSandbox(async (sandbox) => {
      const t = await setup(sandbox, { verify: { status: "still-failing" } });
      const out = await runRecovery(t.input, t.steps);
      assert.deepEqual([out.action, out.code], ["stop", "failed-correction"]);
      assert.equal(t.calls.publish, 0);
      assert.equal(t.world.tip(), t.head);
      assert.equal(planRecovery({ ...t.input, state: out.state }).action, "stop");
    });
  });
});
