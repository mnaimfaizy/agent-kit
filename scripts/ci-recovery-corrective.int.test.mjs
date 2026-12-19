// The corrective route end to end with the Stub model for the agent, a real budget ledger and an
// isolated sandbox for the writes. Push, the Kit runner and publication are recording fakes: their
// own suites prove them, and this one proves what the route does with each answer.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memoryStore } from "../cli/src/ci-recovery/budget-store.mjs";
import {
  closesAnIssue,
  correctiveBranch,
  emptyCorrective,
  runCorrective,
  runRevert,
} from "../cli/src/ci-recovery/corrective.mjs";
import { planIsolation, runIsolated } from "../cli/src/ci-recovery/isolate.mjs";
import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { runCommand } from "./ci-recovery-isolate-exec.mjs";
import { withSandbox } from "./ci-recovery-replay.mjs";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const TIP = "a".repeat(40);
const MOVED = "b".repeat(40);
const C1 = "c".repeat(40);
const C2 = "e".repeat(40);
const THEIRS = "d".repeat(40);
const POLICY = `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: repair\n  forks: "off"\ndefault_branch:\n  mode: draft-pr\nevidence:\n  access: metadata\n`;
const policy = resolveRecoveryPolicy({
  base: POLICY,
  repo: { defaultBranch: "main", branches: ["main"] },
  env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
});
const incident = {
  id: "main|CI|Lint|sig",
  branch: "main",
  check: "Lint",
  workflow: "CI",
  status: "open",
  issue: 41,
};
const FIX = [
  "diff --git a/cli/src/a.mjs b/cli/src/a.mjs",
  "index 1111111..2222222 100644",
  "--- a/cli/src/a.mjs",
  "+++ b/cli/src/a.mjs",
  "@@ -1,2 +1,2 @@",
  " export const a = 1;",
  "-export const b = 1",
  "+export const b = 2;",
  "",
].join("\n");
const SKIPPING = FIX.replace("+export const b = 2;", "+test.skip('b', () => {});");
const scope = { source: "trusted-policy", paths: ["cli/src/a.mjs"] };
const input = (over = {}) => ({
  policy,
  workflow: "CI",
  incident,
  live: { tip: TIP, correctiveCommits: null },
  evidence: { tip: TIP, reproduced: true },
  scope,
  ...over,
});

function stateStore(initial = null) {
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

function world(sandbox, over = {}) {
  const store = memoryStore();
  const states = over.states ?? stateStore();
  const calls = { edit: 0, verify: 0, push: 0, open: 0, publish: [], pushed: [], opened: [] };
  const lives = [...(over.lives ?? [])];
  const commits = [C1, C2];
  const steps = {
    saveState: states.saveState,
    live: async () =>
      lives.length > 1 ? lives.shift() : (lives[0] ?? { tip: TIP, correctiveCommits: [C1] }),
    edit: async () => {
      calls.edit += 1;
      const ran = await runIsolated({
        plan: planIsolation({
          operation: "repair",
          env: { AGENT_KIT_CI_RECOVERY_HARNESS: "claude-code" },
        }),
        sandboxDir: sandbox.dir,
        store,
        id: `edit-${calls.edit}`,
        nowMs: NOW,
        cap: 5_000_000,
        commands: ["printf fixed > fix.txt"],
        startModel: startStubModel,
        execute: runCommand,
      });
      return ran.status === "done"
        ? {
            ...ran,
            proposed: commits[calls.edit - 1],
            patch: over.patch ?? FIX,
            commands: ["node --test a"],
          }
        : ran;
    },
    verify: async () => {
      calls.verify += 1;
      return over.verify ?? { status: "verified" };
    },
    push: async (args) => {
      calls.push += 1;
      calls.pushed.push(args.branch);
      if (over.push) return over.push(args);
      return { status: "pushed" };
    },
    openDraft: async (args) => {
      calls.open += 1;
      calls.opened.push(args);
      if (over.openDraft) return over.openDraft(args, calls);
      return { number: 9, url: "https://github.com/o/r/pull/9" };
    },
    publishRepair: async (args) => {
      calls.publish.push(args);
      return over.publish ?? { status: "published", commit: C2 };
    },
    prepareRevert: async (args) => {
      calls.revert = (calls.revert ?? 0) + 1;
      return { number: 12, ...args };
    },
  };
  return { steps, calls, states, store };
}

const opened = (over = {}) => ({
  ...emptyCorrective(incident.id),
  phase: "opened",
  base: TIP,
  commit: C1,
  pr: 9,
  ownHeads: [C1],
  ...over,
});
const failedCi = { head: C1, pr: 9, ci: "failed" };

describe("a draft for a branch incident", () => {
  it("records the intent, edits on the Stub model, pushes only the corrective branch and opens one draft", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox);
      const out = await runCorrective(input(), w.steps);
      assert.deepEqual(
        [out.action, out.pr, out.closes, out.incident],
        ["opened", 9, false, "stays-open"],
      );
      assert.deepEqual(w.calls.pushed, [correctiveBranch(incident.id)]);
      assert.equal(w.calls.opened.length, 1);
      assert.equal(w.calls.opened[0].draft, true);
      assert.equal(w.calls.opened[0].branch, correctiveBranch(incident.id));
      assert.equal(closesAnIssue(w.calls.opened[0].body), false);
      assert.match(w.calls.opened[0].body, /Related to #41/);
      assert.deepEqual([w.states.get().phase, w.states.get().pr], ["opened", 9]);
      assert.deepEqual(w.states.get().ownHeads, [C1]);
    });
  });

  it("has no step that approves, marks ready or merges, and never writes to the affected branch", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox);
      await runCorrective(input(), w.steps);
      assert.deepEqual(Object.keys(w.steps).sort(), [
        "edit",
        "live",
        "openDraft",
        "prepareRevert",
        "publishRepair",
        "push",
        "saveState",
        "verify",
      ]);
      assert.ok(w.calls.pushed.every((b) => b !== incident.branch));
    });
  });

  it("stops at a suggestion with no scope and calls no step", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox);
      const out = await runCorrective(input({ scope: undefined }), w.steps);
      assert.deepEqual([out.action, out.code], ["suggest", "no-scope"]);
      assert.deepEqual([w.calls.edit, w.calls.push, w.calls.open], [0, 0, 0]);
      assert.equal(w.states.get(), null);
    });
  });

  it("opens nothing for a failure on its own corrective branch", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox);
      const own = { ...incident, branch: correctiveBranch(incident.id) };
      const out = await runCorrective(input({ incident: own }), w.steps);
      assert.deepEqual([out.action, out.code, w.calls.edit], ["stop", "no-recursion", 0]);
    });
  });
});

describe("races", () => {
  it("gives two duplicate runs one winner: one edit, one push, one draft", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore();
      const a = world(sandbox, { states });
      const b = world(sandbox, { states });
      const [x, y] = await Promise.all([
        runCorrective(input(), a.steps),
        runCorrective(input(), b.steps),
      ]);
      assert.deepEqual([x.action, y.action].sort(), ["opened", "refuse"]);
      assert.equal([x, y].find((r) => r.action === "refuse").code, "duplicate-run");
      assert.equal(a.calls.edit + b.calls.edit, 1);
      assert.equal(a.calls.push + b.calls.push, 1);
      assert.equal(a.calls.open + b.calls.open, 1);
    });
  });

  it("opens nothing when the branch recovered while the agent ran", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox, { lives: [{ tip: TIP }, { tip: TIP, passed: true }] });
      const out = await runCorrective(input(), w.steps);
      assert.deepEqual(
        [out.action, out.code, w.states.get().phase],
        ["cancel", "branch-recovered", "cancelled"],
      );
      assert.deepEqual([w.calls.push, w.calls.open], [0, 0]);
    });
  });

  it("treats a push to the base as stale evidence and publishes nothing, then restarts on fresh evidence", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox, { lives: [{ tip: TIP }, { tip: MOVED }] });
      const out = await runCorrective(input(), w.steps);
      assert.deepEqual(
        [out.action, out.code, w.states.get().phase],
        ["wait", "stale-evidence", "none"],
      );
      assert.deepEqual([w.calls.push, w.calls.open], [0, 0]);
      const fresh = await runCorrective(
        input({
          live: { tip: MOVED, correctiveCommits: null },
          evidence: { tip: MOVED, reproduced: true },
          state: w.states.get(),
        }),
        world(sandbox, { states: w.states, lives: [{ tip: MOVED }] }).steps,
      );
      assert.equal(fresh.action, "opened");
    });
  });

  it("an unreadable live state is stale, never a match", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox);
      w.steps.live = async () => {
        throw new Error("offline");
      };
      const out = await runCorrective(input(), w.steps);
      assert.deepEqual([out.code, w.calls.push, w.calls.open], ["stale-evidence", 0, 0]);
    });
  });

  it("ends ownership at a maintainer's push and keeps their commits, with no repair", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore(opened());
      const w = world(sandbox, { states });
      const out = await runCorrective(
        input({
          state: opened(),
          live: { tip: TIP, correctiveCommits: [C1, THEIRS] },
          observed: failedCi,
        }),
        w.steps,
      );
      assert.deepEqual(
        [out.action, out.preserve, states.get().phase],
        ["release", "author-commits", "released"],
      );
      assert.deepEqual([w.calls.edit, w.calls.push, w.calls.publish.length], [0, 0, 0]);
    });
  });

  it("releases and publishes nothing when a maintainer pushes while the repair runs", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore(opened());
      const w = world(sandbox, { states, lives: [{ tip: TIP, correctiveCommits: [C1, THEIRS] }] });
      const out = await runCorrective(
        input({ state: opened(), live: { tip: TIP, correctiveCommits: [C1] }, observed: failedCi }),
        w.steps,
      );
      assert.deepEqual(
        [out.action, states.get().phase, w.calls.publish.length],
        ["release", "released", 0],
      );
    });
  });
});

describe("crashes and unknown results", () => {
  it("keeps the safe state when opening the draft fails, and a rerun opens the same draft without a second push", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore();
      let fail = true;
      const over = {
        states,
        openDraft: async () => {
          if (fail) throw new Error("socket closed");
          return { number: 9, url: "u" };
        },
      };
      const first = world(sandbox, over);
      const out = await runCorrective(input(), first.steps);
      assert.deepEqual(
        [out.action, out.code, states.get().phase],
        ["needs-person", "open-unconfirmed", "pushed"],
      );
      fail = false;
      const second = world(sandbox, over);
      const again = await runCorrective(
        input({ state: states.get(), live: { tip: TIP, correctiveCommits: [C1] } }),
        second.steps,
      );
      assert.equal(again.action, "opened");
      assert.deepEqual([second.calls.edit, second.calls.push, first.calls.push], [0, 0, 1]);
      assert.equal(second.calls.opened[0].branch, first.calls.pushed[0]);
    });
  });

  it("holds an unknown push result for a person, and a rerun only confirms what the branch shows", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore();
      const w = world(sandbox, {
        states,
        push: async () => {
          throw new Error("connection reset");
        },
      });
      const out = await runCorrective(input(), w.steps);
      assert.deepEqual(
        [out.action, out.code, states.get().phase],
        ["needs-person", "push-unconfirmed", "pushing"],
      );
      assert.equal(states.get().commit, C1);
      const blind = world(sandbox, { states });
      const same = await runCorrective(
        input({ state: states.get(), live: { tip: TIP, correctiveCommits: null } }),
        blind.steps,
      );
      assert.deepEqual([same.code, blind.calls.push, blind.calls.edit], ["push-unconfirmed", 0, 0]);
      const seen = world(sandbox, { states });
      const done = await runCorrective(
        input({ state: states.get(), live: { tip: TIP, correctiveCommits: [C1] } }),
        seen.steps,
      );
      assert.deepEqual([done.action, seen.calls.push, seen.calls.edit], ["opened", 0, 0]);
    });
  });

  it("stops without pushing on a known refusal, and a person's resume does not repeat anything pushed", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore();
      const w = world(sandbox, {
        states,
        push: async () => ({ status: "refused", code: "branch-exists" }),
      });
      const out = await runCorrective(input(), w.steps);
      assert.deepEqual([out.action, out.code], ["stop", "branch-exists"]);
      assert.equal(states.get().stop.reason, "branch-exists");
      assert.equal(w.calls.open, 0);
      const held = await runCorrective(
        input({ state: states.get() }),
        world(sandbox, { states }).steps,
      );
      assert.deepEqual([held.action, held.code], ["stop", "branch-exists"]);
    });
  });

  it("stops without publishing when verification fails, needs approval or the patch weakens a test", async () => {
    for (const [over, code] of [
      [{ verify: { status: "failed" } }, "failed-correction"],
      [{ verify: { status: "needs-approval" } }, "needs-approval"],
      [{ patch: SKIPPING }, "patch-rejected"],
    ]) {
      await withSandbox(async (sandbox) => {
        const w = world(sandbox, over);
        const out = await runCorrective(input(), w.steps);
        assert.deepEqual([out.action, out.code, w.calls.push, w.calls.open], ["stop", code, 0, 0]);
      });
    }
  });
});

describe("one repair round", () => {
  it("repairs on the same pull request through publication, then escalates a second failure with no new draft", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore(opened());
      const w = world(sandbox, { states });
      w.calls.edit = 1;
      const out = await runCorrective(
        input({ state: opened(), live: { tip: TIP, correctiveCommits: [C1] }, observed: failedCi }),
        w.steps,
      );
      assert.deepEqual([out.action, out.commit, out.requiresFreshCi], ["published", C2, true]);
      assert.deepEqual(
        [w.calls.publish[0].pr, w.calls.publish[0].branch],
        [9, correctiveBranch(incident.id)],
      );
      assert.deepEqual([w.calls.push, w.calls.open], [0, 0]);
      assert.deepEqual([states.get().ownHeads, states.get().recovery.rounds.total], [[C1, C2], 1]);

      const again = world(sandbox, { states });
      const second = await runCorrective(
        input({
          state: states.get(),
          live: { tip: TIP, correctiveCommits: [C1, C2] },
          observed: { head: C2, pr: 9, ci: "failed" },
        }),
        again.steps,
      );
      assert.deepEqual(
        [second.action, second.code, second.anotherPullRequest],
        ["needs-person", "round-failed", false],
      );
      assert.deepEqual([again.calls.edit, again.calls.publish.length, again.calls.open], [0, 0, 0]);
      assert.equal(states.get().phase, "escalated");
    });
  });

  it("spends the round before the agent runs, so two runs repair once", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore(opened());
      const a = world(sandbox, { states });
      const b = world(sandbox, { states });
      const args = input({
        state: opened(),
        live: { tip: TIP, correctiveCommits: [C1] },
        observed: failedCi,
      });
      const [x, y] = await Promise.all([
        runCorrective(args, a.steps),
        runCorrective(args, b.steps),
      ]);
      assert.deepEqual([x.action, y.action].sort(), ["published", "refuse"]);
      assert.equal(a.calls.edit + b.calls.edit, 1);
    });
  });

  it("escalates a failed repair with no second pull request, and holds an unknown publication for a person", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore(opened());
      const w = world(sandbox, { states, verify: { status: "failed" } });
      const out = await runCorrective(
        input({ state: opened(), live: { tip: TIP, correctiveCommits: [C1] }, observed: failedCi }),
        w.steps,
      );
      assert.deepEqual(
        [out.action, out.anotherPullRequest, w.calls.publish.length, w.calls.open],
        ["needs-person", false, 0, 0],
      );

      const held = stateStore(opened());
      const u = world(sandbox, {
        states: held,
        publish: { status: "refused", code: "push-unconfirmed" },
      });
      const unknown = await runCorrective(
        input({ state: opened(), live: { tip: TIP, correctiveCommits: [C1] }, observed: failedCi }),
        u.steps,
      );
      assert.deepEqual(
        [unknown.action, unknown.code, held.get().stop.reason],
        ["needs-person", "push-unconfirmed", "push-unconfirmed"],
      );
    });
  });

  it("records a pushed repair commit even when publication did not finish", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore(opened());
      const w = world(sandbox, { states, publish: { status: "pushed-incomplete", commit: C2 } });
      const out = await runCorrective(
        input({ state: opened(), live: { tip: TIP, correctiveCommits: [C1] }, observed: failedCi }),
        w.steps,
      );
      assert.equal(out.action, "needs-person");
      assert.deepEqual(states.get().ownHeads, [C1, C2]);
    });
  });
});

describe("a revert", () => {
  const approval = {
    approved: true,
    incident: incident.id,
    commit: C1,
    approver: "maintainer",
    at: 1,
  };
  const base = { incident, commit: C1, confirmed: C1, change: { kinds: ["code"] } };

  it("is prepared once and only with recorded approval; the incident stays open", async () => {
    await withSandbox(async (sandbox) => {
      const states = stateStore();
      const w = world(sandbox, { states });
      const none = await runRevert(base, w.steps);
      assert.deepEqual([none.action, w.calls.revert], ["suggest-revert", undefined]);

      const [x, y] = await Promise.all([
        runRevert({ ...base, approval }, w.steps),
        runRevert({ ...base, approval }, w.steps),
      ]);
      assert.deepEqual([x.action, y.action].sort(), ["prepared", "refuse"]);
      assert.equal(w.calls.revert, 1);
      assert.equal(states.get().revert.phase, "opened");
      assert.equal(x.closes ?? y.closes, false);
    });
  });

  it("is never prepared for a migration even with approval", async () => {
    await withSandbox(async (sandbox) => {
      const w = world(sandbox);
      const out = await runRevert({ ...base, approval, change: { kinds: ["migration"] } }, w.steps);
      assert.deepEqual([out.code, w.calls.revert], ["irreversible-change", undefined]);
    });
  });
});
