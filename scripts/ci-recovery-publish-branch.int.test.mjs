// Publishing to an implementation branch that has no pull request, against a real temporary git
// remote and, for the races, the claim kept in git refs of a second bare repository. The order of
// every race is controlled by the test, never by a sleep.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { claimKey, publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import { proposalStorage, recordKinds } from "../cli/src/ci-recovery/record-store.mjs";
import { createRefStore } from "../cli/src/ci-recovery/ref-store.mjs";
import { renderPreset } from "../cli/src/ci-recovery/policy.mjs";
import { AGENT_COMMIT_IDENTITY } from "../cli/src/factory/checks/bundle-paths.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import {
  BRANCH_TARGET,
  PULL_REQUEST,
  T0,
  makeScenario,
  makeWorld,
} from "./fixtures/ci-recovery/publish/harness.mjs";

const worlds = [];
const world = () => {
  const w = makeWorld();
  worlds.push(w);
  return w;
};
afterEach(() => {
  for (const w of worlds.splice(0)) w.cleanup();
});

const publish = (s, overrides = {}) => publishCorrection({ ...s.input(), ...overrides });
const agentCommits = (w) =>
  w
    .log()
    .split("\n")
    .filter((l) => l.startsWith(`${AGENT_COMMIT_IDENTITY.name}|`));
const branch = (w, options = {}) => makeScenario(w, { target: BRANCH_TARGET, ...options });

// The claim lives in refs of the world's own checkout, as a publisher's would. Two stores over
// one checkout are two publishers: each reads and conditionally writes through git.
const refStorage = (w) =>
  proposalStorage(
    createRefStore({
      runner: runnerFor("factory-run"),
      cwd: w.pub,
      kinds: recordKinds(),
      clock: () => T0,
    }),
  );

describe("a branch with no pull request", () => {
  it("publishes one commit to the branch, with no refresh, and asks for CI by branch", async () => {
    const w = world();
    const s = await branch(w);
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.equal(w.tip(), out.commit);
    assert.equal(agentCommits(w).length, 1);
    assert.match(w.show("src/a.js"), /b = 21;/);
    assert.equal(s.refreshCalls, 0);
    assert.deepEqual(s.ciCalls, [out.commit]);
    assert.deepEqual(s.ciTargets, [BRANCH_TARGET]);
    const claim = s.storage.map.get(claimKey("prop-1"));
    assert.deepEqual(claim.target, BRANCH_TARGET);
    assert.equal(claim.state, "complete");
    assert.equal((await publish(s)).status, "already-published");
    assert.equal(s.pushes.length, 1);
  });

  it("needs no refresh to be given", async () => {
    const w = world();
    const s = await branch(w);
    const { refresh: _refresh, ...input } = s.input();
    assert.equal((await publishCorrection(input)).status, "published");
  });

  it("is judged as a same-repository pull request, whatever the live state says of forks", async () => {
    const w = world();
    const s = await branch(w);
    s.fork = true;
    assert.equal((await publish(s)).status, "published");
  });

  it("follows pull_requests.mode exactly as a pull request does, with no setting of its own", async () => {
    for (const [mode, status] of [
      ["repair", "published"],
      ["suggest", "refused"],
      ["notify", "refused"],
    ]) {
      for (const target of [PULL_REQUEST, BRANCH_TARGET]) {
        const w = world();
        const s = await makeScenario(w, { target });
        s.policyText = renderPreset("supervised", { workflows: ["CI"] }).replace(
          /^( {2}mode: )repair$/m,
          `$1${mode}`,
        );
        const out = await publish(s);
        assert.equal(out.status, status, `${mode} ${target.kind}`);
        if (status === "refused") assert.equal(out.code, "policy-refused");
      }
    }
  });

  it("refuses when a pull request now exists for the branch, before any claim", async () => {
    const w = world();
    const s = await branch(w);
    s.pullRequest = 31;
    const out = await publish(s);
    assert.deepEqual([out.status, out.code], ["refused", "pull-request-exists"]);
    assert.equal(s.storage.map.has(claimKey("prop-1")), false);
    assert.equal(s.pushes.length, 0);
    assert.equal(agentCommits(w).length, 0);
    s.pullRequest = null;
    assert.equal((await publish(s)).status, "published");
  });

  it("refuses when a pull request is opened between the first check and the push", async () => {
    const w = world();
    const s = await branch(w);
    s.onLive = async (n) => {
      if (n === 2) s.pullRequest = 31;
    };
    const out = await publish(s);
    assert.deepEqual([out.status, out.code], ["refused", "pull-request-exists"]);
    assert.equal(s.pushes.length, 0);
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "released");
  });

  it("refuses when the live state does not say whether a pull request exists", async () => {
    const w = world();
    const s = await branch(w);
    const out = await publish(s, {
      live: async () => {
        const live = await s.input().live();
        const { pullRequest: _unknown, ...target } = live.target;
        return { ...live, target };
      },
    });
    assert.equal(out.code, "missing-pull-request-state");
    assert.equal(s.pushes.length, 0);
  });

  it("refuses another branch, another issue or a pull request for the same proposal", async () => {
    const w = world();
    const s = await branch(w);
    for (const [overrides, code] of [
      [{ branch: "other" }, "wrong-target"],
      [{ target: { ...BRANCH_TARGET, branch: "other" }, branch: "other" }, "wrong-target"],
      [{ target: { ...BRANCH_TARGET, issue: 6 } }, "wrong-target"],
      [{ target: PULL_REQUEST }, "wrong-target"],
    ]) {
      const out = await publish(s, overrides);
      assert.deepEqual([out.status, out.code], ["refused", code], JSON.stringify(overrides));
    }
    assert.equal(s.pushes.length, 0);
    assert.equal(s.storage.map.get("prop-1").state, "approved");
  });

  it("refuses a claim made for another branch", async () => {
    const w = world();
    const s = await branch(w);
    s.ciFails = 1;
    assert.equal((await publish(s)).status, "pushed-incomplete");
    const out = await publish(s, { target: { ...BRANCH_TARGET, issue: 6 } });
    assert.deepEqual([out.status, out.code], ["refused", "wrong-target"]);
  });

  it("is stopped by a stop kept under the issue, and by none kept under a pull request", async () => {
    const w = world();
    const s = await branch(w);
    const stop = { scope: "pull-request", by: "mia", atMs: 1 };
    s.state = { ...s.state, prs: { 7: { stop } } };
    assert.equal((await publish(s)).status, "published");
    const other = await branch(world(), { id: "prop-2" });
    other.state = { ...other.state, prs: { "issue-5": { stop } } };
    const out = await publish(other);
    assert.deepEqual([out.status, out.code], ["refused", "not-permitted"]);
  });

  it("is stopped for a pull request opened for the branch, by a stop kept under its issue", async () => {
    const stop = { scope: "pull-request", by: "mia", atMs: 1 };
    const w = world();
    const s = await makeScenario(w, { target: PULL_REQUEST });
    s.state = { ...s.state, prs: { "issue-5": { stop } } };
    const live = s.input().live;
    const known = (issue) => async () => ({ ...(await live()), issue });
    const out = await publish(s, { live: known(5) });
    assert.deepEqual([out.status, out.code], ["refused", "not-permitted"]);
    assert.equal(s.pushes.length, 0);
    // The refusal releases the claim and keeps the proposal: another issue's stop does not apply.
    assert.equal((await publish(s, { live: known(6) })).status, "published");
  });

  it("finishes a missing CI request on a retry, without a second push", async () => {
    const w = world();
    const s = await branch(w);
    s.ciFails = 1;
    const first = await publish(s);
    assert.deepEqual([first.status, first.pending], ["pushed-incomplete", ["ci"]]);
    assert.equal((await publish(s)).status, "published");
    assert.equal(s.pushes.length, 1);
    assert.equal(s.refreshCalls, 0);
  });
});

describe("two publishers of one correction to a branch, with the claim in git refs", () => {
  it("push it once: they read the claim together, and one conditional write wins", async () => {
    const w = world();
    const one = refStorage(w);
    const s = await branch(w, { storage: one });
    const two = refStorage(w);
    const waiting = [];
    const together = (storage) => {
      const real = storage.get.bind(storage);
      storage.get = async (key) => {
        const value = await real(key);
        if (key === claimKey("prop-1") && value === undefined) {
          await new Promise((resolve) => {
            waiting.push(resolve);
            if (waiting.length === 2) for (const go of waiting.splice(0)) go();
          });
        }
        return value;
      };
      return storage;
    };
    const before = w.count();
    const results = await Promise.all([
      publishCorrection({ ...s.input(), storage: together(one) }),
      publishCorrection({ ...s.input(), storage: together(two) }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["in-progress", "published"]);
    assert.equal(w.count(), before + 1, "one correction commit");
    assert.equal(s.pushes.length, 1);
    assert.equal(s.ciCalls.length, 1);
    const claim = await refStorage(w).get(claimKey("prop-1"));
    assert.equal(claim.state, "complete");
    assert.deepEqual(claim.target, BRANCH_TARGET);
  });

  it("push it once when the loser retries after the winner is done", async () => {
    const w = world();
    const s = await branch(w, { storage: refStorage(w) });
    const first = await publish(s);
    const again = await publishCorrection({ ...s.input(), storage: refStorage(w) });
    assert.equal(first.status, "published");
    assert.equal(again.status, "already-published");
    assert.equal(again.commit, first.commit);
    assert.equal(agentCommits(w).length, 1);
  });
});

describe("a person's push to a branch with no pull request", () => {
  const humanPush = (w) => {
    w.human("README.md", "# demo, edited by a person\n");
    w.push();
  };
  const arm = {
    "during the first check": (s, w) => (s.onLive = (n) => n === 1 && humanPush(w)),
    "during the check after the claim": (s, w) => (s.onLive = (n) => n === 2 && humanPush(w)),
  };
  for (const [when, set] of Object.entries(arm)) {
    it(`is kept when it arrives ${when}`, async () => {
      const w = world();
      const s = await branch(w, { storage: refStorage(w) });
      set(s, w);
      const out = await publish(s);
      assert.equal(out.status, "refused");
      assert.equal(agentCommits(w).length, 0);
      assert.match(w.show("README.md"), /edited by a person/);
      assert.equal(s.pushes.length, 0);
    });
  }

  it("is kept when it arrives between the branch check and the push, and the lease refuses ours", async () => {
    const w = world();
    const s = await branch(w, { storage: refStorage(w) });
    const real = s.rawGit;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          humanPush(w);
          return target.push(...args);
        };
      },
    });
    const out = await publish(s);
    assert.deepEqual([out.status, out.code], ["refused", "branch-moved"]);
    assert.equal(agentCommits(w).length, 0);
    assert.match(w.show("README.md"), /edited by a person/);
    const claim = await refStorage(w).get(claimKey("prop-1"));
    assert.equal(claim.state, "released");
  });

  it("is kept when the branch was reset to an older commit just before the push", async () => {
    const w = world();
    const s = await branch(w, { storage: refStorage(w) });
    const older = w.base;
    s.git = new Proxy(s.rawGit, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          w.reset(older);
          return target.push(...args);
        };
      },
    });
    const out = await publish(s);
    assert.equal(out.status, "refused");
    assert.equal(w.tip(), older);
  });
});
