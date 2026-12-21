import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { emptyBudget } from "../cli/src/ci-recovery/budget.mjs";
import { emptyCorrective } from "../cli/src/ci-recovery/corrective.mjs";
import { emptyIncidents, observe } from "../cli/src/ci-recovery/incident.mjs";
import { memoryPatchStore } from "../cli/src/ci-recovery/patch-store.mjs";
import {
  createProposal,
  decideProposal,
  MAX_LIFETIME_MS,
} from "../cli/src/ci-recovery/proposal.mjs";
import { claimKey, publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import { emptyRecovery } from "../cli/src/ci-recovery/recover.mjs";
import {
  CLAIM_RETENTION_MS,
  IDLE_RETENTION_MS,
  LEDGER_RETENTION_MS,
  nameFor,
  proposalStorage,
  recordKinds,
  stateStore,
} from "../cli/src/ci-recovery/record-store.mjs";
import { createRefStore } from "../cli/src/ci-recovery/ref-store.mjs";
import { emptyState } from "../cli/src/ci-recovery/route.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { makeScenario, makeWorld, WRITER } from "./fixtures/ci-recovery/publish/harness.mjs";
import { makeStoreWorld, T0 } from "./fixtures/ci-recovery/store/world.mjs";

const DAY = 24 * 60 * 60 * 1000;
const HEAD = "a".repeat(40);
const PR = { kind: "pull-request", pr: 7 };
const POLICY = { workflows: ["CI"] };
const PATH = ["src/**"];
const PATCH =
  "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n";

const worlds = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.cleanup();
});
const fresh = (options) => {
  const w = makeStoreWorld(recordKinds(options));
  worlds.push(w);
  return w;
};

describe("proposals and claims over git refs", () => {
  const propose = async (storage, patches) =>
    createProposal({
      storage,
      patches,
      target: PR,
      head: HEAD,
      patch: PATCH,
      allowedPaths: PATH,
      policy: POLICY,
      verification: { status: "verified" },
      now: T0,
      id: "prop-1",
    });

  it("a proposal is a ref that holds the patch's reference and digest, not the patch", async () => {
    const w = fresh();
    const storage = proposalStorage(w.writer().refs);
    const patches = memoryPatchStore();
    assert.equal((await propose(storage, patches)).status, "stored");
    const raw = w.git(["show", `${w.tip("proposal", "prop-1")}:record.json`]);
    assert.ok(!raw.includes("diff --git") && !raw.includes("+b"));
    const { value } = JSON.parse(raw);
    assert.match(value.patchRef, /^memory:patch\//);
    assert.match(value.patchDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(w.refs(), [w.refOf("proposal", "prop-1")]);
  });

  it("of two approvals that read the same revision, exactly one wins", async () => {
    const w = fresh();
    const patches = memoryPatchStore();
    const a = proposalStorage(w.writer().refs);
    const b = proposalStorage(w.writer().refs);
    await propose(a, patches);
    const decide = (storage, comment) =>
      decideProposal({
        storage,
        patches,
        id: "prop-1",
        command: "approve",
        actor: WRITER,
        comment,
        now: T0 + 1000,
        current: { target: PR, head: HEAD, policy: POLICY, allowedPaths: PATH },
      });
    const results = [await decide(a, 21), await decide(b, 22)];
    assert.deepEqual(results.map((r) => r.decision).sort(), ["approve", "refuse"]);
    const record = await a.get("prop-1");
    assert.equal(record.state, "approved");
    assert.equal(record.revision, 2);
  });

  it("of two creations of one id, exactly one wins, and put never overwrites", async () => {
    const w = fresh();
    const a = proposalStorage(w.writer().refs);
    const b = proposalStorage(w.writer().refs);
    const patches = memoryPatchStore();
    const [x, y] = [await propose(a, patches), await propose(b, patches)];
    assert.deepEqual([x.status, y.status].sort(), ["refused", "stored"]);
    assert.equal(
      await a.put("prop-1", { ...(await a.get("prop-1")), revision: 2 }, { expect: null }),
      false,
    );
  });

  it("a damaged record is refused with the caller's own code, never repaired", async () => {
    const w = fresh();
    const storage = proposalStorage(w.writer().refs);
    const writer = w.writer();
    // A record of another kind's shape under a proposal's name.
    const { execFileSync } = await import("node:child_process");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@x",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@x",
    };
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: writer.cwd,
      input: "not json",
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${blob},record.json`], {
      cwd: writer.cwd,
      env: { ...env, GIT_INDEX_FILE: `${writer.cwd}/ix` },
    });
    const tree = execFileSync("git", ["write-tree"], {
      cwd: writer.cwd,
      env: { ...env, GIT_INDEX_FILE: `${writer.cwd}/ix` },
      encoding: "utf8",
    }).trim();
    const commit = execFileSync("git", ["commit-tree", tree, "-m", "x"], {
      cwd: writer.cwd,
      env,
      encoding: "utf8",
    }).trim();
    execFileSync(
      "git",
      ["push", "--quiet", "origin", `${commit}:${w.refOf("proposal", "prop-1")}`],
      { cwd: writer.cwd },
    );
    const out = await decideProposal({
      storage,
      patches: memoryPatchStore(),
      id: "prop-1",
      command: "reject",
      actor: WRITER,
      comment: 5,
      now: T0,
      current: { target: PR },
    });
    assert.deepEqual(out, { decision: "refuse", code: "damaged" });
    assert.equal(await storage.put("prop-1", { revision: 2 }, { expect: 1 }), false);
    assert.equal(w.tip("proposal", "prop-1"), commit);
  });

  it("a proposal record over the size bound is damaged too: a refusal, not a thrown error", async () => {
    const w = fresh();
    const storage = proposalStorage(w.writer().refs);
    const writer = w.writer();
    const { execFileSync } = await import("node:child_process");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@x",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@x",
      GIT_INDEX_FILE: `${writer.cwd}/ix`,
    };
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: writer.cwd,
      input: `{"pad":"${"x".repeat(300 * 1024)}"}`,
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${blob},record.json`], {
      cwd: writer.cwd,
      env,
    });
    const tree = execFileSync("git", ["write-tree"], { cwd: writer.cwd, env, encoding: "utf8" });
    const commit = execFileSync("git", ["commit-tree", tree.trim(), "-m", "x"], {
      cwd: writer.cwd,
      env,
      encoding: "utf8",
    }).trim();
    execFileSync(
      "git",
      ["push", "--quiet", "origin", `${commit}:${w.refOf("proposal", "prop-1")}`],
      { cwd: writer.cwd },
    );
    assert.deepEqual(await storage.get("prop-1"), { damaged: true });
    assert.equal(await storage.put("prop-1", { revision: 2 }, { expect: 1 }), false);
    assert.equal(w.tip("proposal", "prop-1"), commit);
  });

  it("only a proposal id or a claim key is a name", async () => {
    const w = fresh();
    const storage = proposalStorage(w.writer().refs);
    for (const key of [
      "a b",
      "../x",
      "ab",
      "x".repeat(65),
      "-publication",
      `${"x".repeat(65)}-publication`,
    ]) {
      await assert.rejects(() => storage.get(key), { code: "bad-name" }, key);
      await assert.rejects(
        () => storage.put(key, { revision: 1 }, { expect: null }),
        { code: "bad-name" },
        key,
      );
    }
    assert.deepEqual(w.refs(), []);
  });

  it("two publishers of one correction push it once, with the claim in a ref", async () => {
    const pw = makeWorld();
    worlds.push(pw);
    const mk = () =>
      createRefStore({
        runner: runnerFor("factory-run"),
        cwd: pw.pub,
        kinds: recordKinds(),
        clock: () => T0,
      });
    const refs = mk();
    const s = await makeScenario(pw, { storage: proposalStorage(refs) });
    const before = pw.count();
    const [one, two] = await Promise.all([
      publishCorrection(s.input()),
      publishCorrection({ ...s.input(), storage: proposalStorage(mk()) }),
    ]);
    assert.ok([one.status, two.status].includes("published"), JSON.stringify([one, two]));
    assert.equal(pw.count(), before + 1, "one correction commit");
    const claim = await proposalStorage(refs).get(claimKey("prop-1"));
    assert.equal(claim.state, "complete");
  });
});

describe("state, ledger and incident records", () => {
  it("round state: of two writers that read the same state, one wins", async () => {
    const w = fresh();
    const a = stateStore(w.writer().refs, "round", "pr-7", { empty: emptyRecovery });
    const b = stateStore(w.writer().refs, "round", "pr-7", { empty: emptyRecovery });
    assert.deepEqual(a.load(), emptyRecovery());
    const spent = { ...emptyRecovery(), rounds: { total: 1, watch: 0, byHead: { [HEAD]: 1 } } };
    assert.equal(await a.saveState({ expected: emptyRecovery(), next: spent }), true);
    assert.equal(
      await b.saveState({ expected: emptyRecovery(), next: { ...spent, retries: { x: 1 } } }),
      false,
    );
    assert.deepEqual(b.load(), spent);
    assert.equal(
      await b.saveState({ expected: spent, next: { ...spent, stop: { reason: "x" } } }),
      true,
    );
  });

  it("a state that is damaged or not of its kind is an error, not an empty state", async () => {
    const w = fresh();
    const s = stateStore(w.writer().refs, "round", "pr-7", { empty: emptyRecovery });
    await assert.rejects(() => s.saveState({ expected: emptyRecovery(), next: { version: 9 } }), {
      code: "bad-record",
    });
    assert.deepEqual(w.refs(), []);
  });

  it("corrective state keeps its own record, named by a digest of the incident", async () => {
    const w = fresh();
    const id = "main|CI|test|sig";
    const s = stateStore(w.writer().refs, "corrective", nameFor(id));
    assert.equal(s.load(), null);
    const first = emptyCorrective(id);
    assert.equal(await s.saveState({ expected: null, next: first }), true);
    assert.equal(await s.saveState({ expected: null, next: first }), false);
    assert.deepEqual(s.load(), first);
    assert.match(nameFor(id), /^h-[0-9a-f]{40}$/);
  });

  it("route state round-trips and a stale writer loses", async () => {
    const w = fresh();
    const a = stateStore(w.writer().refs, "route", "state", { empty: emptyState });
    const b = stateStore(w.writer().refs, "route", "state", { empty: emptyState });
    const stopped = {
      ...emptyState(),
      repositoryStop: { scope: "repository", actor: "mia", atMs: T0 },
    };
    assert.equal(await a.saveState({ expected: emptyState(), next: stopped }), true);
    assert.equal(await b.saveState({ expected: emptyState(), next: stopped }), false);
    assert.deepEqual(b.load(), stopped);
  });

  const incidents = () => {
    const first = observe(emptyIncidents(), {
      branch: "main",
      workflow: "CI",
      check: "test",
      sha: HEAD,
      tip: HEAD,
      at: T0,
      conclusion: "failure",
    });
    return first.ledger;
  };

  it("an incident ledger survives a write and a read unchanged", async () => {
    const w = fresh();
    const s = stateStore(w.writer().refs, "incident", "main", { empty: emptyIncidents });
    const ledger = incidents();
    assert.equal(await s.saveState({ expected: emptyIncidents(), next: ledger }), true);
    const other = stateStore(w.writer().refs, "incident", "main", { empty: emptyIncidents });
    assert.deepEqual(other.load(), ledger);
    assert.equal(JSON.stringify(other.load()), JSON.stringify(JSON.parse(JSON.stringify(ledger))));
  });

  it("a missing incident ledger reads as empty; a damaged or unreadable one is an error", async () => {
    const w = fresh();
    const good = w.writer();
    const s = stateStore(good.refs, "incident", "main", { empty: emptyIncidents });
    assert.deepEqual(s.load(), emptyIncidents());
    const unreadable = stateStore(
      w.writer({
        hooks: { before: (args) => (args[0] === "ls-remote" ? { status: 128, stdout: "" } : null) },
      }).refs,
      "incident",
      "main",
      { empty: emptyIncidents },
    );
    assert.throws(() => unreadable.load(), { code: "remote-unreadable" });
    const { execFileSync } = await import("node:child_process");
    const bad = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: good.cwd,
      input: JSON.stringify({
        format: 1,
        kind: "incident",
        name: "main",
        writtenMs: T0,
        value: { version: 9, incidents: {} },
      }),
      encoding: "utf8",
    }).trim();
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@x",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@x",
      GIT_INDEX_FILE: `${good.cwd}/ix2`,
    };
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${bad},record.json`], {
      cwd: good.cwd,
      env,
    });
    const tree = execFileSync("git", ["write-tree"], {
      cwd: good.cwd,
      env,
      encoding: "utf8",
    }).trim();
    const commit = execFileSync("git", ["commit-tree", tree, "-m", "x"], {
      cwd: good.cwd,
      env,
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["push", "--quiet", "origin", `${commit}:${w.refOf("incident", "main")}`], {
      cwd: good.cwd,
    });
    assert.throws(() => s.load(), { code: "record-damaged" });
    await assert.rejects(() => s.saveState({ expected: emptyIncidents(), next: incidents() }), {
      code: "record-damaged",
    });
  });
});

describe("how long each kind lives", () => {
  // Write a record, expire at `now`, and say whether it is still there.
  const survives = (kind, name, value, now, options) => {
    const w = fresh(options);
    const { refs } = w.writer();
    assert.equal(refs.write(kind, name, value).won, true);
    const report = refs.expire({ now, isFinished: () => options?.finished ?? true });
    return { kept: w.tip(kind, name) !== null, report };
  };
  const proposalValue = async (expiresIn = MAX_LIFETIME_MS) => {
    const storage = { map: new Map(), secure: true, conditional: true };
    storage.get = async (id) => structuredClone(storage.map.get(id));
    storage.put = async (id, v) => (storage.map.set(id, structuredClone(v)), true);
    await createProposal({
      storage,
      patches: memoryPatchStore(),
      target: PR,
      head: HEAD,
      patch: PATCH,
      allowedPaths: PATH,
      policy: POLICY,
      verification: { status: "verified" },
      now: T0,
      id: "prop-1",
      lifetimeMs: expiresIn,
    });
    return storage.map.get("prop-1");
  };
  const claim = (state, claimedMs = T0) => ({
    version: 2,
    kind: "ci-publication",
    id: "prop-1",
    target: PR,
    branch: "feature",
    head: HEAD,
    patchDigest: "b".repeat(64),
    commit: "c".repeat(40),
    dateMs: T0,
    holder: "h",
    state,
    claimedMs,
    refreshed: false,
    ci: false,
    failure: null,
    revision: 1,
  });

  it("a proposal goes at its expiry and not a moment before", async () => {
    const value = await proposalValue(60_000);
    assert.equal(survives("proposal", "prop-1", value, T0 + 59_999).kept, true);
    assert.equal(survives("proposal", "prop-1", value, T0 + 60_000).kept, false);
  });

  it("a claim outlives the proposal it guards, whatever its state", () => {
    for (const state of ["claimed", "pushing", "pushed", "complete", "released"]) {
      assert.equal(
        survives("claim", "prop-1", claim(state), T0 + MAX_LIFETIME_MS + 1).kept,
        true,
        state,
      );
      assert.equal(
        survives("claim", "prop-1", claim(state), T0 + CLAIM_RETENTION_MS - 1).kept,
        true,
        state,
      );
      assert.equal(
        survives("claim", "prop-1", claim(state), T0 + CLAIM_RETENTION_MS).kept,
        false,
        state,
      );
    }
    assert.ok(CLAIM_RETENTION_MS >= 2 * MAX_LIFETIME_MS);
    // A claim given back for an early retry carries a zero time, which must not make it old.
    assert.equal(survives("claim", "prop-1", claim("pushed", 0), T0 + 1000).kept, true);
  });

  it("round state goes only when idle, not stopped and not waiting", () => {
    const old = T0 + IDLE_RETENTION_MS;
    assert.equal(survives("round", "pr-7", emptyRecovery(), old - 1).kept, true);
    assert.equal(survives("round", "pr-7", emptyRecovery(), old).kept, false);
    assert.equal(
      survives("round", "pr-7", { ...emptyRecovery(), stop: { reason: "x" } }, old * 10).kept,
      true,
    );
    const awaiting = { ...emptyRecovery(), awaiting: { head: HEAD, fixed: [], before: [] } };
    assert.equal(survives("round", "pr-7", awaiting, old * 10).kept, true);
  });

  it("corrective state goes only when idle and finished", () => {
    const old = T0 + IDLE_RETENTION_MS;
    const state = (phase, stop = null) => ({ ...emptyCorrective("inc-1"), phase, stop });
    assert.equal(survives("corrective", "h-1", state("none"), old - 1).kept, true);
    for (const phase of ["none", "released", "cancelled"])
      assert.equal(survives("corrective", "h-1", state(phase), old).kept, false, phase);
    for (const phase of ["intended", "pushing", "pushed", "opened", "escalated"])
      assert.equal(survives("corrective", "h-1", state(phase), old * 10).kept, true, phase);
    assert.equal(
      survives("corrective", "h-1", state("none", { reason: "x" }), old * 10).kept,
      true,
    );
  });

  it("a token ledger is never removed while its day, or the next, can still be spent", () => {
    const ledger = (day) => ({
      version: 3,
      ledger: {
        ...emptyBudget(),
        reservations: {
          r1: { id: "r1", operation: "repair", day, tokens: 1000, state: "reserved" },
        },
      },
    });
    const day = "2026-12-19";
    const start = Date.parse(`${day}T00:00:00Z`);
    assert.equal(survives("ledger", "ledger", ledger(day), start + DAY - 1).kept, true);
    assert.equal(
      survives("ledger", "ledger", ledger(day), start + LEDGER_RETENTION_MS - 1).kept,
      true,
    );
    assert.equal(
      survives("ledger", "ledger", ledger(day), start + LEDGER_RETENTION_MS + T0).kept,
      false,
    );
  });

  it("route state keeps a stop and a running watch", () => {
    const old = T0 + IDLE_RETENTION_MS;
    const pr = (extra) => ({
      watch: null,
      stop: null,
      spent: { repairs: 0, tokens: 0, rounds: {} },
      seen: [],
      completed: [],
      ...extra,
    });
    assert.equal(survives("route", "state", emptyState(), old - 1).kept, true);
    assert.equal(survives("route", "state", emptyState(), old).kept, false);
    const stopped = {
      ...emptyState(),
      repositoryStop: { scope: "repository", actor: "m", atMs: T0 },
    };
    assert.equal(survives("route", "state", stopped, old * 10).kept, true);
    const prStop = {
      ...emptyState(),
      prs: { 7: pr({ stop: { scope: "pull-request", actor: "m", atMs: T0 } }) },
    };
    assert.equal(survives("route", "state", prStop, old * 10).kept, true);
    const watching = {
      ...emptyState(),
      prs: {
        7: pr({
          watch: {
            mode: "auto",
            actor: "m",
            startedMs: T0,
            expiresMs: old * 20,
            lastActivityMs: T0,
            repairs: 0,
            ended: null,
          },
        }),
      },
    };
    assert.equal(survives("route", "state", watching, old * 10).kept, true);
    const done = {
      ...emptyState(),
      prs: {
        7: pr({
          watch: {
            mode: "auto",
            actor: "m",
            startedMs: T0,
            expiresMs: T0 + 1,
            lastActivityMs: T0,
            repairs: 0,
            ended: { reason: "merged", atMs: T0 },
          },
        }),
      },
    };
    assert.equal(survives("route", "state", done, old).kept, false);
  });

  it("an open incident never goes; a resolved one stays for its recurrence window", () => {
    const failure = (at) => ({
      branch: "main",
      workflow: "CI",
      check: "test",
      sha: HEAD,
      tip: HEAD,
      at,
      conclusion: "failure",
    });
    const open = observe(emptyIncidents(), failure(T0)).ledger;
    assert.equal(survives("incident", "main", open, T0 + 1000 * DAY).kept, true);
    const resolved = observe(open, { ...failure(T0 + 1000), conclusion: "success" }).ledger;
    const resolvedAt = T0 + 1000;
    assert.equal(survives("incident", "main", resolved, resolvedAt + 7 * DAY - 1).kept, true);
    assert.equal(survives("incident", "main", resolved, resolvedAt + 7 * DAY).kept, true);
    assert.equal(survives("incident", "main", resolved, resolvedAt + 7 * DAY + 1).kept, false);
    assert.equal(
      survives("incident", "main", resolved, resolvedAt + 30 * DAY, { recurrenceDays: 30 }).kept,
      true,
    );
    assert.equal(
      survives("incident", "main", resolved, resolvedAt + 31 * DAY, { recurrenceDays: 30 }).kept,
      false,
    );
    const mixed = {
      ...resolved,
      incidents: {
        ...resolved.incidents,
        extra: { ...open.incidents[Object.keys(open.incidents)[0]], id: "extra" },
      },
    };
    assert.equal(survives("incident", "main", mixed, T0 + 1000 * DAY).kept, true);
  });

  it("limits that last a pull request's life are kept unless the caller says it is finished", () => {
    const old = T0 + 10 * IDLE_RETENTION_MS;
    const values = [
      ["round", "pr-7", emptyRecovery()],
      ["corrective", "h-1", emptyCorrective("inc-1")],
      ["route", "state", emptyState()],
    ];
    for (const [kind, name, value] of values) {
      assert.equal(survives(kind, name, value, old, { finished: false }).kept, true, kind);
      assert.equal(survives(kind, name, value, old).kept, false, kind);
      const w = fresh();
      const { refs } = w.writer();
      refs.write(kind, name, value);
      assert.deepEqual(refs.expire({ now: old }).removed, [], `${kind}: the default keeps it`);
    }
  });

  it("an expired record is removed and a list shows what is left", () => {
    const w = fresh();
    const { refs } = w.writer();
    refs.write("route", "state", emptyState());
    refs.write("round", "pr-7", { ...emptyRecovery(), stop: { reason: "x" } });
    const report = refs.expire({ now: T0 + IDLE_RETENTION_MS, isFinished: () => true });
    assert.deepEqual(report.removed, [{ kind: "route", name: "state" }]);
    assert.deepEqual(refs.list("route"), []);
    assert.deepEqual(refs.list("round"), ["pr-7"]);
  });
});
