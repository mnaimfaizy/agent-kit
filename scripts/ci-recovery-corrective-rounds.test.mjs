import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  correctiveBranch,
  emptyCorrective,
  parseCorrective,
  planCorrective,
  planRevert,
  runCorrective,
  runRevert,
} from "../cli/src/ci-recovery/corrective.mjs";
import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";

const [TIP, MOVED, C1, C2, THEIRS] = ["a", "b", "c", "e", "d"].map((c) => c.repeat(40));
const text = `version: 1\nworkflows:\n  - "CI"\nbranches:\n  default: main\npull_requests:\n  mode: repair\n  forks: "off"\ndefault_branch:\n  mode: draft-pr\nevidence:\n  access: metadata\n`;
const policy = resolveRecoveryPolicy({
  base: text,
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
const mine = { tip: TIP, correctiveCommits: [C1] };
const failed = { head: C1, pr: 9, ci: "failed" };
const input = (over = {}) => ({
  policy,
  workflow: "CI",
  incident,
  live: { tip: TIP, correctiveCommits: null },
  evidence: { tip: TIP, reproduced: true },
  scope: { source: "trusted-policy", paths: ["cli/src/a.mjs"] },
  ...over,
});
const st = (over) => ({
  ...emptyCorrective(incident.id),
  base: TIP,
  commit: C1,
  ownHeads: [C1],
  ...over,
});
const opened = (over = {}) => st({ phase: "opened", pr: 9, ...over });

async function run(inp, { lives = [{ tip: TIP }], proposed = C1 } = {}) {
  let cur = inp.state ?? null;
  const calls = [];
  const queue = [...lives];
  const steps = {
    saveState: async ({ expected, next }) => {
      if (JSON.stringify(expected) !== JSON.stringify(cur)) return false;
      cur = structuredClone(next);
      return true;
    },
    live: async () => (queue.length > 1 ? queue.shift() : queue[0]),
    edit: async () => (calls.push("edit"), { status: "done", proposed, patch: FIX }),
    verify: async () => (calls.push("verify"), { status: "verified" }),
    push: async () => (calls.push("push"), { status: "pushed" }),
    openDraft: async () => (calls.push("openDraft"), { number: 9 }),
    publishRepair: async () => (calls.push("publishRepair"), { status: "published", commit: C2 }),
  };
  const result = await runCorrective(inp, steps);
  return { result, calls, state: () => cur };
}

describe("a pushed branch is never forgotten", () => {
  const moved = { tip: MOVED, correctiveCommits: [C1] };
  const fresh = { tip: MOVED, reproduced: true };

  it("keeps the pushed state and hands a moved base to a person, with no second push", async () => {
    const out = await run(input({ state: st({ phase: "pushed" }), live: moved, evidence: fresh }), {
      lives: [moved],
      proposed: C2,
    });
    assert.deepEqual(
      [out.result.action, out.result.code],
      ["needs-person", "base-moved-after-push"],
    );
    assert.equal(out.state().phase, "pushed");
    assert.deepEqual(out.state().ownHeads, [C1]);
    assert.deepEqual(out.calls, []);
  });

  it("keeps the maintainer check on, so their commit ends ownership instead of a new push", async () => {
    const theirs = { tip: MOVED, correctiveCommits: [C1, THEIRS] };
    const out = await run(
      input({ state: st({ phase: "pushed" }), live: theirs, evidence: fresh }),
      {
        lives: [theirs],
      },
    );
    assert.deepEqual([out.result.action, out.result.code], ["release", "maintainer-push"]);
    assert.equal(out.state().phase, "released");
    assert.deepEqual(out.calls, []);
  });

  it("still resumes the draft when the base has not moved", async () => {
    const out = await run(input({ state: st({ phase: "pushed" }), live: mine }), { lives: [mine] });
    assert.equal(out.result.action, "opened");
    assert.deepEqual(out.calls, ["openDraft"]);
  });
});

describe("the repair looks again before it publishes", () => {
  const stale = (live) =>
    run(input({ state: opened(), live: mine, observed: failed }), { lives: [live], proposed: C2 });

  it("refuses a missing branch listing", async () => {
    const out = await stale({ tip: TIP });
    assert.deepEqual([out.result.action, out.result.code], ["refuse", "live-state-missing"]);
    assert.ok(!out.calls.includes("publishRepair"));
  });

  it("publishes nothing when the check passed meanwhile", async () => {
    const out = await stale({ ...mine, passed: true });
    assert.deepEqual([out.result.action, out.result.code], ["done", "check-passed"]);
    assert.ok(!out.calls.includes("publishRepair"));
  });

  it("publishes nothing when the draft was merged meanwhile", async () => {
    const out = await stale({ ...mine, merged: true });
    assert.equal(out.result.code, "awaiting-check-on-tip");
    assert.ok(!out.calls.includes("publishRepair"));
  });

  it("looks a second time after verification, just before publication", async () => {
    const out = await run(input({ state: opened(), live: mine, observed: failed }), {
      lives: [mine, { ...mine, merged: true }],
      proposed: C2,
    });
    assert.deepEqual(out.calls, ["edit", "verify"]);
    assert.equal(out.result.code, "awaiting-check-on-tip");
  });

  it("ends ownership when a maintainer pushed during the round", async () => {
    const out = await run(input({ state: opened(), live: mine, observed: failed }), {
      lives: [mine, { tip: TIP, correctiveCommits: [C1, THEIRS] }],
      proposed: C2,
    });
    assert.equal(out.result.code, "maintainer-push");
    assert.ok(!out.calls.includes("publishRepair"));
  });
});

describe("a reopened incident", () => {
  const again = { ...incident, reopened: 1 };
  const next = { tip: MOVED, correctiveCommits: [] };
  const fresh = { tip: MOVED, reproduced: true };

  it("starts a new cycle on a new branch after the draft was merged", async () => {
    const out = await run(
      input({
        incident: again,
        state: opened(),
        live: { ...next, merged: true, correctiveCommits: [C1] },
        evidence: fresh,
      }),
      { lives: [{ tip: MOVED }], proposed: C2 },
    );
    assert.equal(out.result.action, "opened");
    assert.equal(out.state().cycle, 1);
    assert.equal(out.state().branch, correctiveBranch(incident.id, 1));
    assert.notEqual(out.state().branch, correctiveBranch(incident.id, 0));
  });

  it("starts a new cycle when it reopens while only the intent was recorded", async () => {
    const intended = { ...emptyCorrective(incident.id), phase: "intended", base: TIP, claims: 1 };
    const out = await run(
      input({ incident: again, state: intended, live: next, evidence: fresh }),
      {
        lives: [{ tip: MOVED }],
        proposed: C2,
      },
    );
    assert.equal(out.result.action, "opened");
    assert.equal(out.state().cycle, 1);
  });

  it("never runs the agent when the claim cannot be saved", async () => {
    const intended = { ...emptyCorrective(incident.id), phase: "intended", base: TIP, claims: 1 };
    let ran = 0;
    const steps = {
      saveState: async () => false,
      live: async () => ({ tip: MOVED }),
      edit: async () => (ran++, { status: "done", proposed: C2, patch: FIX }),
    };
    const out = await runCorrective(
      input({ incident: again, state: intended, live: next, evidence: fresh }),
      steps,
    );
    assert.equal(out.code, "duplicate-run");
    assert.equal(ran, 0);
  });

  it("leaves an open draft alone, so two drafts are never active", async () => {
    const out = await run(
      input({
        incident: again,
        state: opened(),
        live: mine,
        observed: { ...failed, ci: "pending" },
      }),
      {
        lives: [mine],
      },
    );
    assert.notEqual(out.result.action, "open-draft");
    assert.equal(out.state().cycle, 0);
  });

  it("says an escalation or a takeover stays with a person", async () => {
    for (const phase of ["escalated", "released"]) {
      const out = await run(
        input({
          incident: again,
          state: opened({ phase }),
          live: { ...next, merged: true, correctiveCommits: [C1] },
          evidence: fresh,
        }),
      );
      assert.equal(out.result.action, "stop", phase);
      assert.equal(out.result.reopened, "stays-with-a-person", phase);
    }
  });

  it("keeps a stored cycle's branch name valid for the record", () => {
    assert.throws(() => parseCorrective({ ...emptyCorrective(incident.id), cycle: 1 }));
    const next1 = {
      ...emptyCorrective(incident.id),
      cycle: 1,
      branch: correctiveBranch(incident.id, 1),
    };
    assert.equal(parseCorrective(next1).cycle, 1);
  });
});

describe("overlapping runs", () => {
  it("takes over an intent by claiming it first, and only one claim can be stored", async () => {
    const intended = { ...emptyCorrective(incident.id), phase: "intended", base: TIP, claims: 1 };
    let cur = intended;
    const saves = [];
    const make = (tag) => ({
      saveState: async ({ expected, next }) => {
        await Promise.resolve();
        if (JSON.stringify(expected) !== JSON.stringify(cur)) return false;
        cur = structuredClone(next);
        saves.push(tag);
        return true;
      },
      live: async () => ({ tip: TIP }),
      edit: async () => ({ status: "done", proposed: C1, patch: FIX }),
      verify: async () => ({ status: "verified" }),
      push: async () => ({ status: "pushed" }),
      openDraft: async () => ({ number: 9 }),
    });
    const both = await Promise.all(
      ["a", "b"].map((t) => runCorrective(input({ state: intended }), make(t))),
    );
    assert.deepEqual(both.map((r) => r.action).sort(), ["opened", "refuse"]);
    assert.equal(cur.claims, 2);
  });
});

describe("an interrupted revert", () => {
  const c = "f".repeat(40);
  const rv = (revert) => ({
    incident,
    commit: c,
    confirmed: c,
    change: { kinds: ["code"] },
    approval: { approved: true, incident: incident.id, commit: c, approver: "x", at: 1 },
    state: { ...emptyCorrective(incident.id), revert },
  });

  it("sends a person to look when only the intent exists", async () => {
    const plan = planRevert(rv({ commit: c, phase: "intended" }));
    assert.deepEqual([plan.action, plan.code], ["needs-person", "revert-unconfirmed"]);
    let prepared = 0;
    const out = await runRevert(rv({ commit: c, phase: "intended" }), {
      saveState: async () => true,
      prepareRevert: async () => (prepared++, { number: 5 }),
    });
    assert.equal(out.action, "needs-person");
    assert.equal(prepared, 0);
  });

  it("still reads a revert with a draft as already prepared", () => {
    assert.equal(planRevert(rv({ commit: c, phase: "opened", pr: 5 })).code, "already-prepared");
  });
});

describe("review findings", () => {
  const again = { ...incident, reopened: 1 };

  it("a reopened incident with a live draft or push starts nothing and says it stays with a person", () => {
    for (const state of [opened(), st({ phase: "pushed" })]) {
      const plan = planCorrective(input({ incident: again, state, live: mine, observed: failed }));
      assert.equal(plan.action, "stop", state.phase);
      assert.equal(plan.reopened, "stays-with-a-person", state.phase);
      assert.deepEqual(plan.state, state);
    }
  });

  it("keeps the maintainer, passed and merged paths in front of the reopened stop", () => {
    const code = (live) => planCorrective(input({ incident: again, state: opened(), live })).code;
    assert.equal(code({ tip: TIP, correctiveCommits: [C1, THEIRS] }), "maintainer-push");
    assert.equal(code({ ...mine, passed: true }), "check-passed");
    const merged = planCorrective(
      input({ incident: again, state: opened(), live: { ...mine, merged: true } }),
    );
    assert.equal(merged.action, "open-draft");
    assert.equal(merged.state.cycle, 1);
  });

  it("holds a publication that names no commit for a person, so a later commit is not a maintainer's", async () => {
    const steps = (live) => ({
      saveState: async () => true,
      live: async () => live,
      edit: async () => ({ status: "done", proposed: C2, patch: FIX }),
      verify: async () => ({ status: "verified" }),
      publishRepair: async () => ({ status: "in-progress" }),
    });
    let cur = opened();
    const store = steps(mine);
    store.saveState = async ({ expected, next }) => {
      if (JSON.stringify(expected) !== JSON.stringify(cur)) return false;
      cur = structuredClone(next);
      return true;
    };
    const out = await runCorrective(
      input({ state: opened(), live: mine, observed: failed }),
      store,
    );
    assert.deepEqual([out.action, out.code], ["needs-person", "publication-unknown"]);
    assert.equal(cur.stop.reason, "publication-unknown");
    const next = planCorrective(
      input({
        state: cur,
        live: { tip: TIP, correctiveCommits: [C1, C2] },
        observed: { ...failed, head: C2 },
      }),
    );
    assert.deepEqual([next.action, next.code], ["stop", "publication-unknown"]);
  });

  it("refuses a reopened count that is not a non-negative safe integer", () => {
    for (const reopened of ["1", 1.5, -1, Number.NaN, null, Infinity, 2 ** 60]) {
      const plan = planCorrective(input({ incident: { ...incident, reopened } }));
      assert.deepEqual([plan.action, plan.code], ["refuse", "bad-input"], String(reopened));
    }
    assert.equal(
      planCorrective(input({ incident: { ...incident, reopened: 0 } })).action,
      "open-draft",
    );
  });

  it("treats a draft a person closed as their decision, in the plan and in the repair's second look", async () => {
    const closed = { ...mine, closed: true };
    const plan = planCorrective(input({ state: opened(), live: closed, observed: failed }));
    assert.deepEqual([plan.action, plan.code], ["stop", "closed-by-person"]);
    const out = await run(input({ state: opened(), live: mine, observed: failed }), {
      lives: [closed],
      proposed: C2,
    });
    assert.equal(out.result.code, "closed-by-person");
    assert.ok(!out.calls.includes("publishRepair"));
  });
});
