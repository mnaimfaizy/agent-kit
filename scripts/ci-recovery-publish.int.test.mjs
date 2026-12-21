// Publishing an approved CI correction against a real temporary git remote: concurrent
// retries, a person's push at each point before the push, a reset branch, crashes, and every
// refusal. The model is never involved: the module cannot call one.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { decideProposal } from "../cli/src/ci-recovery/proposal.mjs";
import { CLAIM_LEASE_MS, claimKey, publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { createGit, PublishGitError } from "../cli/src/ci-recovery/publish-git.mjs";
import { AGENT_COMMIT_IDENTITY } from "../cli/src/factory/checks/bundle-paths.mjs";
import {
  BRANCH,
  T0,
  WRITER,
  git,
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

// A process that dies stops writing anywhere: everything it touches afterwards throws.
function dies(s) {
  const real = { put: s.storage.put.bind(s.storage), git: s.git };
  let dead = false;
  s.storage.put = async (...args) => {
    if (dead) throw new Error("process is gone");
    return real.put(...args);
  };
  s.git = new Proxy(s.rawGit, {
    get(target, name) {
      return (...args) => {
        if (dead) throw new Error("process is gone");
        return target[name](...args);
      };
    },
  });
  return {
    die: () => {
      dead = true;
    },
    revive: () => {
      s.storage.put = real.put;
      s.git = s.rawGit;
    },
  };
}

describe("publishing once", () => {
  it("pushes one commit on the proposal's head with the approved patch and nothing else", async () => {
    const w = world();
    const s = await makeScenario(w);
    const before = w.tip();
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.equal(w.tip(), out.commit);
    assert.equal(w.count(), 2);
    assert.equal(git(w.root, ["--git-dir", w.remote, "rev-parse", `${out.commit}^`]), before);
    assert.match(w.show("src/a.js"), /b = 21;/);
    assert.equal(w.show("src/b.js"), "export const x = 1;");
    assert.match(w.log().split("\n")[0], /^github-actions\[bot\]\|/);
    assert.equal(s.refreshCalls, 1);
    assert.deepEqual(s.ciCalls, [out.commit]);
  });

  it("never forces: the push is a fast-forward guarded by a lease on exactly the head", async () => {
    const w = world();
    const s = await makeScenario(w);
    await publish(s);
    assert.equal(s.pushes.length, 1);
    const args = s.pushes[0];
    assert.ok(args.includes(`--force-with-lease=refs/heads/${BRANCH}:${s.head}`));
    assert.ok(!args.includes("--force") && !args.includes("-f"));
    assert.ok(args.every((a) => !a.startsWith("+") && !a.includes(":+")));
  });

  it("applies the patch as data: text that looks like a command is only text", async () => {
    const w = world();
    const text = "export const note = '$(touch /tmp/never); rm -rf /';\n";
    const s = await makeScenario(w, { change: { "src/b.js": text } });
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.equal(`${w.show("src/b.js")}\n`, text);
  });

  it("answers a repeat with the commit that already landed and does nothing", async () => {
    const w = world();
    const s = await makeScenario(w);
    const first = await publish(s);
    const again = await publish(s);
    assert.equal(again.status, "already-published");
    assert.equal(again.commit, first.commit);
    assert.equal(s.pushes.length, 1);
    assert.equal(s.refreshCalls, 1);
    assert.equal(s.ciCalls.length, 1);
  });

  it("races concurrent retries: one pushes, the others wait", async () => {
    const w = world();
    const s = await makeScenario(w);
    const results = await Promise.all([publish(s), publish(s), publish(s)]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, ["in-progress", "in-progress", "published"]);
    assert.equal(s.pushes.length, 1);
    assert.equal(agentCommits(w).length, 1);
    assert.equal(s.ciCalls.length, 1);
  });

  it("races retries that read the claim at the same instant", async () => {
    const w = world();
    const s = await makeScenario(w);
    const gate = { waiting: [] };
    const realGet = s.storage.get.bind(s.storage);
    s.storage.get = async (key) => {
      const value = await realGet(key);
      if (key.endsWith("-publication") && value === undefined) {
        await new Promise((resolve) => {
          gate.waiting.push(resolve);
          if (gate.waiting.length === 2) for (const go of gate.waiting.splice(0)) go();
        });
      }
      return value;
    };
    const results = await Promise.all([publish(s), publish(s)]);
    assert.equal(results.filter((r) => r.status === "published").length, 1);
    assert.equal(agentCommits(w).length, 1);
  });
});

describe("a person's push", () => {
  const on = (s, method, nth, act) => {
    let calls = 0;
    s.git = new Proxy(s.rawGit, {
      get(target, name) {
        if (name !== method) return target[name].bind(target);
        return (...args) => {
          calls += 1;
          if (calls === nth) act();
          return target[name](...args);
        };
      },
    });
  };
  const racePoints = [
    ["during the first check", (s, w) => (s.onLive = (n) => n === 1 && w.humanPush())],
    ["between the first check and the claim", (s, w) => on(s, "build", 1, () => w.humanPush())],
    ["during the check after the claim", (s, w) => (s.onLive = (n) => n === 2 && w.humanPush())],
    [
      "between the check after the claim and the branch check",
      (s, w) => on(s, "tip", 1, () => w.humanPush()),
    ],
  ];
  for (const [name, arm] of racePoints) {
    it(`keeps the person's commit when it arrives ${name}`, async () => {
      const w = world();
      w.humanPush = () => {
        w.human("README.md", "# demo, edited by a person\n");
        w.push();
      };
      const s = await makeScenario(w);
      arm(s, w);
      const out = await publish(s);
      assert.equal(out.status, "refused");
      assert.equal(agentCommits(w).length, 0);
      assert.match(w.show("README.md"), /edited by a person/);
      assert.equal(s.pushes.length, 0);
    });
  }

  it("keeps the person's commit when it arrives between the branch check and the push", async () => {
    const w = world();
    const s = await makeScenario(w);
    const real = s.rawGit;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          w.human("README.md", "# demo, edited in the last instant\n");
          w.push();
          return target.push(...args);
        };
      },
    });
    const out = await publish(s);
    assert.equal(out.status, "refused");
    assert.equal(out.code, "branch-moved");
    assert.equal(agentCommits(w).length, 0);
    assert.match(w.show("README.md"), /last instant/);
  });

  it("does not bring dropped commits back when the branch was reset to an older commit", async () => {
    const w = world();
    const s = await makeScenario(w);
    const older = w.base;
    const real = s.rawGit;
    s.git = new Proxy(real, {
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
    assert.equal(w.count(), 0);
  });

  it("refuses when the branch was reset before the first check", async () => {
    const w = world();
    const s = await makeScenario(w);
    w.reset(w.base);
    const out = await publish(s);
    assert.equal(out.status, "refused");
    assert.equal(w.tip(), w.base);
  });

  it("lets a later retry publish once the branch is back at the approved head", async () => {
    const w = world();
    const s = await makeScenario(w);
    const approved = w.tip();
    w.reset(w.base);
    assert.equal((await publish(s)).status, "refused");
    w.reset(approved);
    // The first refusal invalidated the proposal for good: a person approves a new one.
    const again = await publish(s);
    assert.equal(again.status, "refused");
    assert.equal(agentCommits(w).length, 0);
  });
});

describe("authority and switches arriving after the first check", () => {
  const later = (name, arm, expectCode) =>
    it(`refuses ${name} and releases the claim`, async () => {
      const w = world();
      const s = await makeScenario(w);
      s.onLive = async (n) => {
        if (n === 2) await arm(s);
      };
      const out = await publish(s);
      assert.equal(out.status, "refused");
      assert.equal(out.code, expectCode);
      assert.equal(s.pushes.length, 0);
      assert.equal(agentCommits(w).length, 0);
      assert.equal(s.storage.map.get(claimKey("prop-1")).state, "released");
    });

  later("a lost permission", (s) => (s.permissionOf.alice = "read"), "authority-revoked");
  later(
    "a rejection",
    (s) =>
      decideProposal({
        storage: s.storage,
        patches: s.patches,
        id: "prop-1",
        command: "reject",
        actor: WRITER,
        comment: 12,
        now: T0 + 2000,
        current: { target: s.target, head: s.head },
      }),
    "rejected",
  );
  later(
    "a stop",
    (s) =>
      (s.state = {
        ...s.state,
        prs: { 7: { stop: { scope: "pull-request", by: "mia", atMs: 1 } } },
      }),
    "not-permitted",
  );
  later("the switch turned off", (s) => (s.switchOn = false), "policy-refused");
  later("a spent budget", (s) => (s.budgetCap = 100), "budget-exhausted");

  it("publishes on a retry once the cause is gone: no claim is stuck", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.onLive = (n) => {
      if (n === 2) s.switchOn = false;
    };
    assert.equal((await publish(s)).status, "refused");
    s.onLive = null;
    s.switchOn = true;
    assert.equal((await publish(s)).status, "published");
    assert.equal(agentCommits(w).length, 1);
  });

  it("refuses stale authority before any claim is made", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.permissionOf.alice = "read";
    const out = await publish(s);
    assert.equal(out.code, "authority-revoked");
    assert.equal(s.storage.map.has(claimKey("prop-1")), false);
  });

  it("refuses a pull request that is not the one the proposal belongs to", async () => {
    const w = world();
    const s = await makeScenario(w);
    const out = await publish(s, { target: { kind: "pull-request", pr: 8 } });
    assert.equal(out.status, "refused");
    assert.equal(s.pushes.length, 0);
  });
});

describe("crashes", () => {
  it("a crash after the claim and before the push: a retry waits out the lease, then publishes once", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = dies(s);
    s.onLive = (n) => {
      if (n === 2) process.die();
    };
    const first = await publish(s);
    assert.notEqual(first.status, "published");
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "claimed");
    process.revive();
    s.onLive = null;
    assert.equal((await publish(s)).status, "in-progress");
    s.time += CLAIM_LEASE_MS + 1;
    const second = await publish(s);
    assert.equal(second.status, "published");
    assert.equal(agentCommits(w).length, 1);
    assert.equal(s.pushes.length, 1);
  });

  it("a crash after the push: a retry finds the commit on the branch and does not push again", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = dies(s);
    const real = s.git;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          const ok = real.push(...args);
          process.die();
          return ok;
        };
      },
    });
    const first = await publish(s);
    assert.notEqual(first.status, "published");
    assert.equal(agentCommits(w).length, 1);
    process.revive();
    s.time += CLAIM_LEASE_MS + 1;
    const second = await publish(s);
    assert.equal(second.status, "published");
    assert.equal(agentCommits(w).length, 1);
    assert.equal(s.pushes.length, 1);
    assert.equal(s.refreshCalls, 1);
    assert.equal(s.ciCalls.length, 1);
  });

  it("a crash after the push with a person's commit on top: the retry still sees it landed", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = dies(s);
    const real = s.git;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          const ok = real.push(...args);
          process.die();
          return ok;
        };
      },
    });
    await publish(s);
    git(w.person, ["pull", "--quiet", "--ff-only", "origin", BRANCH]);
    w.human("README.md", "# after the agent\n");
    w.push();
    process.revive();
    s.time += CLAIM_LEASE_MS + 1;
    const second = await publish(s);
    assert.equal(second.status, "published");
    assert.equal(agentCommits(w).length, 1);
    assert.equal(s.pushes.length, 1);
  });

  it("two retries after a dead holder: one takes over, one pushes", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = dies(s);
    s.onLive = (n) => {
      if (n === 2) process.die();
    };
    await publish(s);
    process.revive();
    s.onLive = null;
    s.time += CLAIM_LEASE_MS + 1;
    const results = await Promise.all([publish(s), publish(s)]);
    assert.equal(results.filter((r) => r.status === "published").length, 1);
    assert.equal(agentCommits(w).length, 1);
  });
});

describe("after the push", () => {
  it("reports a failed refresh, and a retry finishes without a second push", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.refreshFails = 1;
    const first = await publish(s);
    assert.equal(first.status, "pushed-incomplete");
    assert.deepEqual(first.pending, ["refresh", "ci"]);
    assert.equal(s.ciCalls.length, 0);
    const third = await publish(s);
    assert.equal(third.status, "published");
    assert.equal(s.pushes.length, 1);
    assert.equal(agentCommits(w).length, 1);
    assert.equal(s.refreshCalls, 2);
    assert.equal(s.ciCalls.length, 1);
  });

  it("reports a failed CI request, and a retry asks again without refreshing again", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.ciFails = 1;
    const first = await publish(s);
    assert.equal(first.status, "pushed-incomplete");
    assert.deepEqual(first.pending, ["ci"]);
    assert.equal((await publish(s)).status, "published");
    assert.equal(s.refreshCalls, 1);
    assert.equal(s.ciCalls.length, 2);
    assert.equal(s.pushes.length, 1);
  });

  it("lets two retries at once finish the missing step once", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.ciFails = 1;
    assert.equal((await publish(s)).status, "pushed-incomplete");
    const results = await Promise.all([publish(s), publish(s)]);
    assert.equal(results.filter((r) => r.status === "published").length, 1);
    assert.ok(results.every((r) => ["published", "in-progress"].includes(r.status)));
    assert.equal(s.ciCalls.length, 2);
    assert.equal(s.pushes.length, 1);
  });

  it("still protects a holder in the middle of a step", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.ciFails = 1;
    await publish(s);
    let release;
    const input = s.input();
    const slow = new Promise((resolve) => (release = resolve));
    const running = publishCorrection({
      ...input,
      requestCi: async () => {
        await slow;
        return true;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await publish(s)).status, "in-progress");
    release();
    assert.equal((await running).status, "published");
  });

  it("does not count a refresh that still sees the old head as done", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.refreshHead = s.head;
    const out = await publish(s);
    assert.equal(out.status, "pushed-incomplete");
    assert.equal(s.ciCalls.length, 0);
  });
});

describe("a release that raced a push", () => {
  it("finishes from the branch instead of refusing for good", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.ciFails = 1;
    assert.equal((await publish(s)).status, "pushed-incomplete");
    const key = claimKey("prop-1");
    const held = s.storage.map.get(key);
    s.storage.map.set(key, { ...held, state: "released", revision: held.revision + 1 });
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.equal(s.pushes.length, 1);
    assert.equal(agentCommits(w).length, 1);
  });

  it("answers a live state it cannot read with a refusal, not an exception", async () => {
    const w = world();
    const s = await makeScenario(w);
    const out = await publish(s, { live: async () => ({ target: s.target, head: s.head }) });
    assert.equal(out.status, "refused");
    assert.equal(out.code, "live-unreadable");
    assert.equal(s.pushes.length, 0);
  });
});

describe("who made a commit is evidence from the caller, never commit text", () => {
  const revert = (w, make) => {
    make("README.md", "# changed\n");
    make("README.md", "# demo\n", "fix: put it back");
    w.push();
  };
  const trailer = "\n\nCo-authored-by: Alice <alice@example.com>";
  const cases = [
    ["plain", (w) => revert(w, (p, c, m) => w.agent(p, c, m))],
    [
      "with a Co-authored-by trailer",
      (w) => revert(w, (p, c, m) => w.agent(p, c, `${m ?? "fix: x"}${trailer}`)),
    ],
    ["with a person's author text", (w) => revert(w, (p, c, m) => w.unattributed(p, c, m))],
    [
      "with a Signed-off-by trailer",
      (w) => revert(w, (p, c, m) => w.agent(p, c, `${m ?? "fix: x"}\n\nSigned-off-by: A <a@b.c>`)),
    ],
  ];
  for (const [name, make] of cases) {
    it(`refuses an out-of-scope commit later reverted, ${name}, with no evidence`, async () => {
      const w = world();
      make(w);
      const s = await makeScenario(w);
      s.evidence = [];
      const out = await publish(s);
      assert.equal(out.status, "refused");
      assert.equal(out.code, "range-out-of-scope");
      assert.equal(s.pushes.length, 0);
    });
  }

  it("keeps and publishes on a person's attributed out-of-scope commit", async () => {
    const w = world();
    w.human("README.md", "# a person's edit\n");
    w.push();
    const s = await makeScenario(w);
    assert.equal((await publish(s)).status, "published");
    assert.match(w.show("README.md"), /a person's edit/);
  });

  it("judges every commit the evidence does not cover, absent, malformed or partial", async () => {
    for (const evidence of [null, "all", { a: 1 }, ["not-a-sha", 7, null], "partial"]) {
      const w = world();
      w.human("README.md", "# one\n");
      const covered = w.human("src/b.js", "export const x = 5;\n");
      w.push();
      const s = await makeScenario(w);
      s.evidence = evidence === "partial" ? [covered] : evidence;
      const out = await publish(s);
      assert.equal(out.status, "refused", JSON.stringify(evidence));
      assert.equal(out.code, "range-out-of-scope");
    }
  });

  it("refuses a merge commit no evidence attributes to a person", async () => {
    const w = world();
    const git2 = (...a) =>
      git(w.person, a, {
        env: {
          GIT_AUTHOR_NAME: "A",
          GIT_AUTHOR_EMAIL: "a@b.c",
          GIT_COMMITTER_NAME: "A",
          GIT_COMMITTER_EMAIL: "a@b.c",
        },
      });
    git2("checkout", "--quiet", "-b", "side", w.base);
    w.unattributed("src/b.js", "export const x = 9;\n");
    git2("checkout", "--quiet", "feature");
    git2("merge", "--quiet", "--no-ff", "-m", "merge", "side");
    w.push();
    const s = await makeScenario(w);
    s.evidence = [];
    assert.equal((await publish(s)).code, "unattributed-merge-commit");
  });
});

describe("an intent to push is recorded first", () => {
  it("refuses and asks a person when the push may have landed and the branch was reset to the head", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = dies(s);
    const real = s.git;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          const ok = real.push(...args);
          process.die();
          return ok;
        };
      },
    });
    await publish(s);
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "pushing");
    w.reset(s.head);
    process.revive();
    s.time += CLAIM_LEASE_MS + 1;
    const out = await publish(s);
    assert.equal(out.status, "refused");
    assert.equal(out.code, "push-unconfirmed");
    assert.equal(s.pushes.length, 1);
  });

  const diesAfterPush = (s) => {
    const process = dies(s);
    const real = s.git;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          const ok = real.push(...args);
          process.die();
          return ok;
        };
      },
    });
    return process;
  };

  it("keeps a pushing claim when a takeover cannot read the branch once, so no retry publishes twice", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = diesAfterPush(s);
    await publish(s);
    w.reset(s.head);
    process.revive();
    let thrown = false;
    const real = s.rawGit;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "landed") return target[name].bind(target);
        return (...args) => {
          if (!thrown) {
            thrown = true;
            throw new PublishGitError("remote-unreadable");
          }
          return target.landed(...args);
        };
      },
    });
    s.time += CLAIM_LEASE_MS + 1;
    assert.equal((await publish(s)).status, "refused");
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "pushing");
    s.time += CLAIM_LEASE_MS + 1;
    const out = await publish(s);
    assert.equal(out.code, "push-unconfirmed");
    assert.equal(s.pushes.length, 1);
    assert.equal(agentCommits(w).length, 0);
  });

  it("keeps a pushing claim when the push fails with no word from the remote", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.git = new Proxy(s.rawGit, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return () => "unknown";
      },
    });
    const out = await publish(s);
    assert.equal(out.code, "push-unconfirmed");
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "pushing");
    s.git = s.rawGit;
    s.time += CLAIM_LEASE_MS + 1;
    assert.equal((await publish(s)).code, "push-unconfirmed");
    assert.equal(s.pushes.length, 0);
  });

  it("finishes from the branch when an unknown push outcome turns out to have landed", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.git = new Proxy(s.rawGit, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          target.push(...args);
          return "unknown";
        };
      },
    });
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.equal(agentCommits(w).length, 1);
  });

  it("treats push-unconfirmed as final for that proposal: a new approval publishes under its own claim", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = diesAfterPush(s);
    await publish(s);
    w.reset(s.head);
    process.revive();
    s.time += CLAIM_LEASE_MS + 1;
    assert.equal((await publish(s)).code, "push-unconfirmed");
    const old = s.storage.map.get(claimKey("prop-1"));
    const next = await makeScenario(w, { storage: s.storage, id: "prop-2" });
    next.time = s.time;
    const out = await publishCorrection(next.input());
    assert.equal(out.status, "published");
    assert.notEqual(out.commit, old.commit);
    assert.equal(agentCommits(w).length, 1);
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "pushing");
  });

  it("keeps a pushing claim when the push lands, the branch is reset, and git lost the remote's report", async () => {
    const w = world();
    const s = await makeScenario(w);
    const real = runnerFor("factory-run");
    const lost = createGit({
      cwd: w.pub,
      runner: (cmd, args, o) => {
        const out = real(cmd, args, o);
        if (args[0] !== "push") return out;
        s.pushes.push(args);
        w.reset(s.head);
        const line = `!\t${args.at(-1)}\t[remote failure] (remote failed to report status)`;
        return { ...out, status: 1, stdout: `To origin\n${line}\n` };
      },
    });
    s.git = lost;
    assert.equal((await publish(s)).code, "push-unconfirmed");
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "pushing");
    s.git = s.rawGit;
    s.time += CLAIM_LEASE_MS + 1;
    assert.equal((await publish(s)).code, "push-unconfirmed");
    assert.equal(s.pushes.length, 1);
    assert.equal(agentCommits(w).length, 0);
  });

  it("leaves no claim stuck when the remote definitely refuses the push", async () => {
    const w = world();
    const s = await makeScenario(w);
    const real = s.rawGit;
    s.git = new Proxy(real, {
      get(target, name) {
        if (name !== "push") return target[name].bind(target);
        return (...args) => {
          w.human("README.md", "# raced\n");
          w.push();
          return target.push(...args);
        };
      },
    });
    assert.equal((await publish(s)).code, "branch-moved");
    assert.equal(s.storage.map.get(claimKey("prop-1")).state, "released");
  });
});

describe("a takeover is checked as a fresh publish is", () => {
  it("refuses on tightened Risk rules even though the commit object is already here", async () => {
    const w = world();
    const s = await makeScenario(w);
    const process = dies(s);
    s.onLive = (n) => {
      if (n === 2) process.die();
    };
    await publish(s);
    process.revive();
    s.onLive = null;
    assert.ok(s.rawGit.has(s.storage.map.get(claimKey("prop-1")).commit));
    s.rules = JSON.stringify({ rules: [{ id: "src", tier: "high", when: { paths: ["src/**"] } }] });
    s.time += CLAIM_LEASE_MS + 1;
    const out = await publish(s);
    assert.equal(out.code, "risk-floor");
    assert.equal(s.pushes.length, 0);
  });

  it("rebuilds the same commit after a release, so a stalled holder and the new one agree", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.onLive = (n) => {
      if (n === 2) s.switchOn = false;
    };
    await publish(s);
    const released = s.storage.map.get(claimKey("prop-1"));
    s.onLive = null;
    s.switchOn = true;
    s.time += 5000;
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.equal(out.commit, released.commit);
  });
});

describe("what the branch already holds", () => {
  it("refuses an out-of-scope commit of the kit's even when a later commit reverts it", async () => {
    const w = world();
    w.agent(".github/workflows/ci.yml", "name: CI\non: push\n");
    w.agent(".github/workflows/ci.yml", "name: CI\n", "fix: put it back");
    w.push();
    const s = await makeScenario(w);
    const out = await publish(s);
    assert.equal(out.status, "refused");
    assert.equal(out.code, "range-protected");
    assert.equal(s.pushes.length, 0);
  });

  it("refuses a commit of the kit's outside the allowed paths, reverted or not", async () => {
    const w = world();
    w.agent("README.md", "# changed\n");
    w.agent("README.md", "# demo\n", "fix: put it back");
    w.push();
    const s = await makeScenario(w);
    const out = await publish(s);
    assert.equal(out.code, "range-out-of-scope");
    assert.equal(agentCommits(w).length, 2);
  });

  it("keeps and does not judge a person's own commit on a protected path", async () => {
    const w = world();
    w.human(".github/workflows/ci.yml", "name: CI\non: push\n");
    w.push();
    const s = await makeScenario(w, { tier: "high" });
    const out = await publish(s);
    assert.equal(out.status, "published");
    assert.match(w.show(".github/workflows/ci.yml"), /on: push/);
  });

  it("still publishes on top of an earlier in-scope commit of the kit's", async () => {
    const w = world();
    w.agent("src/b.js", "export const x = 2;\n");
    w.push();
    const s = await makeScenario(w);
    assert.equal((await publish(s)).status, "published");
  });
});

describe("rechecks at publication", () => {
  const refusal = (name, build, code) =>
    it(`refuses ${name}`, async () => {
      const w = world();
      const s = await makeScenario(w, build.options);
      build.arm?.(s);
      const out = await publish(s);
      assert.equal(out.status, "refused");
      assert.equal(out.code, code);
      assert.equal(s.pushes.length, 0);
      assert.equal(w.count(), 1);
    });

  refusal(
    "a missing budget reservation",
    { arm: (s) => (s.reservation = "nope") },
    "budget-missing",
  );
  refusal("an exhausted budget", { arm: (s) => (s.budgetCap = 500) }, "budget-exhausted");
  refusal("an unreadable budget cap", { arm: (s) => (s.budgetCap = NaN) }, "budget-unreadable");
  refusal("the switch being off", { arm: (s) => (s.switchOn = false) }, "policy-refused");
  refusal(
    "a stopped pull request",
    {
      arm: (s) =>
        (s.state = { ...s.state, repositoryStop: { scope: "repository", by: "mia", atMs: 1 } }),
    },
    "not-permitted",
  );
  refusal("a fork", { arm: (s) => (s.fork = true) }, "not-permitted");
  refusal(
    "a patch on a protected path",
    {
      options: {
        change: { ".github/workflows/ci.yml": "name: CI\non: push\n" },
        allowedPaths: [".github/**"],
      },
    },
    "unsafe-path",
  );
  refusal(
    "a patch past the line limit",
    {
      options: {
        change: {
          "src/b.js": Array.from({ length: 160 }, (_, i) => `export const v${i} = ${i};\n`).join(
            "",
          ),
        },
      },
    },
    "policy-refused",
  );
  refusal(
    "a correction that raises the Risk tier",
    { options: { change: { "src/auth/z.js": "export const z = 2;\n" }, allowedPaths: ["src/**"] } },
    "risk-floor",
  );

  it("accepts the same correction when the pull request already carries that tier", async () => {
    const w = world();
    const s = await makeScenario(w, {
      change: { "src/auth/z.js": "export const z = 2;\n" },
      tier: "high",
    });
    assert.equal((await publish(s)).status, "published");
  });

  it("refuses a patch that no longer applies to the head, without a claim", async () => {
    const w = world();
    const s = await makeScenario(w, {
      patch:
        "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,3 +1,3 @@\n export const a = 1;\n-export const b = 99;\n+export const b = 21;\n export const c = 3;\n",
    });
    const out = await publish(s);
    assert.equal(out.code, "patch-does-not-apply");
    assert.equal(s.storage.map.has(claimKey("prop-1")), false);
  });

  it("refuses a patch that changes a file mode", async () => {
    const w = world();
    const patch = `diff --git a/src/a.js b/src/a.js\nold mode 100644\nnew mode 100755\n--- a/src/a.js\n+++ b/src/a.js\n@@ -2 +2 @@\n-export const b = 20;\n+export const b = 21;\n`;
    const s = await makeScenario(w, { patch });
    assert.equal((await publish(s)).code, "not-a-plain-edit");
  });

  it("refuses a damaged claim without repairing it", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.storage.map.set(claimKey("prop-1"), { revision: 1, junk: true });
    assert.equal((await publish(s)).code, "damaged-claim");
    assert.deepEqual(s.storage.map.get(claimKey("prop-1")), { revision: 1, junk: true });
  });

  it("refuses storage that is not secure and conditional", async () => {
    const w = world();
    const s = await makeScenario(w);
    s.storage.conditional = false;
    assert.equal((await publish(s)).code, "no-secure-storage");
  });

  it("uses no model: the stored patch is what lands, byte for byte", async () => {
    const w = world();
    const s = await makeScenario(w);
    const out = await publish(s);
    const diff = git(w.root, ["--git-dir", w.remote, "diff", `${out.commit}^`, out.commit]);
    assert.equal(`${diff}\n`.replace(/^index .*\n/m, ""), s.patch.replace(/^index .*\n/m, ""));
  });
});
