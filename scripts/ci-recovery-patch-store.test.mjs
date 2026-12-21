import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  artifactPatchStore,
  MAX_RETENTION_DAYS,
  parsePatchRef,
  PREPARED_FILE,
  PATCH_FILE,
} from "../cli/src/ci-recovery/artifact-patch-store.mjs";
import {
  createProposal,
  decideProposal,
  MAX_LIFETIME_MS,
  recheckForPublication,
  sha256,
} from "../cli/src/ci-recovery/proposal.mjs";
import { fakeGithub } from "./fixtures/ci-recovery/patch-store/fake-github.mjs";

const REPO = "acme/app";
const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const DAY = 86_400_000;
const HEAD = "a".repeat(40);
const POLICY = { workflows: ["CI"] };
const PATHS = ["src/**"];
const PR = { kind: "pull-request", pr: 7 };
const PATCH =
  "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n";

let root;
let github;
const store = (over = {}) =>
  artifactPatchStore({
    repo: REPO,
    runId: 111,
    dir: join(root, "out"),
    runner: (...a) => github.runner(...a),
    now: () => T0,
    tmpRoot: join(root, "tmp"),
    ...over,
  });
// What the trusted job's upload step does with what `put` answered.
const upload = (placed, runId = 111) =>
  github.upload({ runId, name: placed.artifactName, ...placed });
const fakeWith = (permissions) => fakeGithub({ repo: REPO, permissions, clock: () => T0 });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "patch-store-test-"));
  mkdirSync(join(root, "tmp"));
  github = fakeWith({ actions: "read" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("put prepares the upload and names the artifact", () => {
  it("writes the patch for the upload step and answers a reference naming run and artifact", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + MAX_LIFETIME_MS });
    assert.equal(readFileSync(placed.path, "utf8"), PATCH);
    assert.ok(placed.path.endsWith(`${placed.artifactName}/${PATCH_FILE}`));
    assert.match(placed.ref, /^[A-Za-z0-9._:/=-]+$/);
    assert.ok(placed.ref.length <= 200);
    assert.deepEqual(parsePatchRef(placed.ref), {
      repo: REPO,
      runId: "111",
      name: placed.artifactName,
      expiresMs: T0 + MAX_LIFETIME_MS,
    });
    assert.equal(github.calls.length, 0, "put makes no GitHub call: only a workflow step uploads");
  });

  it("keeps what it prepared for the upload step, in memory and on disk", async () => {
    const s = store();
    const a = await s.put({ patch: PATCH, expiresMs: T0 + 1000 });
    const b = await s.put({ patch: PATCH, expiresMs: T0 + 2000 });
    assert.deepEqual(s.prepared, [a, b]);
    for (const placed of [a, b])
      assert.deepEqual(
        JSON.parse(readFileSync(join(root, "out", placed.artifactName, PREPARED_FILE), "utf8")),
        placed,
      );
  });

  it("refuses a patch larger than get will read", async () => {
    await assert.rejects(
      store().put({ patch: "x".repeat(8 * 1024 * 1024 + 1), expiresMs: T0 + 1000 }),
      /too large/,
    );
  });

  it("a failed prepared-file write lists nothing, leaves no folder and throws", async () => {
    const s = store({ nonce: () => "0123456789abcdef" });
    const folder = join(root, "out", `ci-patch-${T0 + 1000}-0123456789abcdef`);
    mkdirSync(join(folder, PREPARED_FILE), { recursive: true });
    await assert.rejects(s.put({ patch: PATCH, expiresMs: T0 + 1000 }));
    assert.deepEqual(s.prepared, []);
    assert.equal(existsSync(folder), false);
  });

  it("the same patch put twice gets two references", async () => {
    const s = store();
    const a = await s.put({ patch: PATCH, expiresMs: T0 + 1000 });
    const b = await s.put({ patch: PATCH, expiresMs: T0 + 1000 });
    assert.notEqual(a.ref, b.ref);
  });

  it("asks for a retention that outlasts the longest proposal", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + MAX_LIFETIME_MS });
    assert.ok(placed.retentionDays * DAY >= MAX_LIFETIME_MS + DAY);
    const short = await store().put({ patch: PATCH, expiresMs: T0 + 60_000 });
    assert.equal(short.retentionDays, 2);
    await assert.rejects(store().put({ patch: PATCH, expiresMs: T0 + 100 * DAY }));
    assert.equal(MAX_RETENTION_DAYS, 90);
  });

  it("refuses what is not a patch", async () => {
    await assert.rejects(store().put({ patch: 3, expiresMs: T0 }));
    await assert.rejects(store().put({ patch: PATCH, expiresMs: 1.5 }));
  });
});

describe("get reads another run's artifact", () => {
  it("downloads in a later run with a read-only token and leaves nothing behind", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + MAX_LIFETIME_MS });
    upload(placed);
    const held = await store({ runId: 222 }).get(placed.ref);
    assert.equal(held.patch, PATCH);
    assert.equal(held.expiresMs, T0 + MAX_LIFETIME_MS);
    assert.deepEqual(readdirSync(join(root, "tmp")), []);
    for (const call of github.calls) assert.ok(!call.includes("-X"), "a read makes no write call");
  });

  it("answers null before the upload step has run and after the artifact expired", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + 1000 });
    assert.equal(await store().get(placed.ref), null);
    upload(placed);
    github.artifacts[0].expired = true;
    assert.equal(await store().get(placed.ref), null);
  });

  it("answers the earlier of the proposal's expiry and the artifact's own", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + MAX_LIFETIME_MS });
    upload({ ...placed, retentionDays: 0 });
    assert.equal((await store().get(placed.ref)).expiresMs, T0);
  });

  it("answers null for an artifact that is not one patch file", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + 1000 });
    upload(placed);
    github.artifacts[0].file = "other.txt";
    assert.equal(await store().get(placed.ref), null);
  });

  it("answers null for a patch.diff that is a link or a directory", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + 1000 });
    upload(placed);
    const real = github.runner.bind(github);
    for (const make of [
      (dir) => symlinkSync("/etc/hosts", join(dir, PATCH_FILE)),
      (dir) => mkdirSync(join(dir, PATCH_FILE)),
    ]) {
      const odd = (command, args) => {
        const out = real(command, args);
        if (args[0] === "run") {
          const dir = args.at(-1);
          rmSync(join(dir, PATCH_FILE), { recursive: true, force: true });
          make(dir);
        }
        return out;
      };
      assert.equal(await store({ runner: odd }).get(placed.ref), null);
    }
  });

  it("refuses a reference of another repository, or one that is not ours, without a call", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + 1000 });
    upload(placed);
    assert.equal(await store().get(placed.ref.replace(REPO, "evil/app")), null);
    for (const bad of ["", "memory:patch/1", "gha-artifact:acme/app/1/../x", 5, null])
      assert.equal(await store().get(bad), null);
    assert.equal(github.calls.length, 0);
  });

  it("throws only when GitHub cannot be asked, with a code and no gh text", async () => {
    const placed = await store().put({ patch: PATCH, expiresMs: T0 + 1000 });
    upload(placed);
    github.unreachable = true;
    await assert.rejects(store().get(placed.ref), (e) => e.code === "patch-store-unreachable");
    const blind = fakeWith({ contents: "read" });
    blind.upload({ runId: 111, name: placed.artifactName, path: placed.path, retentionDays: 2 });
    await assert.rejects(
      store({ runner: (...a) => blind.runner(...a) }).get(placed.ref),
      (e) => e.code === "patch-store-unreachable" && !/SECRET/.test(e.message),
    );
  });
});

describe("the proposal module checks what the store gives back", () => {
  const memory = () => {
    const map = new Map();
    return {
      secure: true,
      conditional: true,
      map,
      get: async (id) => structuredClone(map.get(id)),
      async put(id, value, { expect } = {}) {
        if ((map.get(id)?.revision ?? null) !== expect) return false;
        map.set(id, structuredClone(value));
        return true;
      },
    };
  };
  const current = { target: PR, head: HEAD, policy: POLICY, allowedPaths: PATHS };
  const writer = { login: "alice", id: 1001, permission: "write" };
  const proposed = async () => {
    const storage = memory();
    const patches = store();
    const out = await createProposal({
      storage,
      patches,
      target: PR,
      head: HEAD,
      patch: PATCH,
      allowedPaths: PATHS,
      policy: POLICY,
      verification: { status: "verified" },
      now: T0,
      id: "prop-1",
    });
    assert.equal(out.status, "stored");
    const record = storage.map.get("prop-1");
    assert.match(record.patchRef, /^gha-artifact:acme\/app\/111\/ci-patch-/);
    assert.equal(record.patchDigest, sha256(PATCH));
    // The trusted job's upload step runs after createProposal, as in the workflow.
    const file = record.patchRef.split("/").at(-1);
    upload({ path: join(root, "out", file, PATCH_FILE), artifactName: file, retentionDays: 2 });
    await decideProposal({
      storage,
      patches,
      id: "prop-1",
      command: "approve",
      actor: writer,
      comment: 11,
      now: T0 + 1000,
      current,
    });
    return { storage, patches };
  };
  const recheck = ({ storage, patches }, now) =>
    recheckForPublication({
      storage,
      patches,
      id: "prop-1",
      now,
      current,
      authority: () => true,
    });

  it("returns the patch the person approved, from another run's store", async () => {
    const s = await proposed();
    const out = await recheck({ ...s, patches: store({ runId: 333 }) }, T0 + 2000);
    assert.equal(out.ok, true);
    assert.equal(out.patch, PATCH);
  });

  it("refuses a patch that changed on GitHub", async () => {
    const s = await proposed();
    github.artifacts[0].content = `${PATCH}+evil\n`;
    assert.equal((await recheck(s, T0 + 2000)).code, "patch-changed");
  });

  it("refuses a patch that is gone, and one past its expiry", async () => {
    const s = await proposed();
    assert.equal((await recheck(s, T0 + MAX_LIFETIME_MS)).code, "expired");
    const gone = await proposed();
    github.artifacts.length = 0;
    assert.equal((await recheck(gone, T0 + 2000)).code, "patch-missing");
    assert.equal(gone.storage.map.get("prop-1").state, "invalidated");
  });

  it("refuses a patch whose artifact expires before the proposal does", async () => {
    const s = await proposed();
    github.artifacts[0].expiresAt = T0 + 1500;
    assert.equal((await recheck(s, T0 + 2000)).code, "patch-expired");
  });

  it("refuses without invalidating when GitHub cannot be reached", async () => {
    const s = await proposed();
    github.unreachable = true;
    assert.equal((await recheck(s, T0 + 2000)).code, "patch-unavailable");
    github.unreachable = false;
    assert.equal((await recheck(s, T0 + 2000)).ok, true);
  });
});

describe("delete is best effort", () => {
  it("removes the artifact, and one already gone is not an error", async () => {
    github = fakeWith({ actions: "write" });
    const s = store();
    const placed = await s.put({ patch: PATCH, expiresMs: T0 + 1000 });
    upload(placed);
    await s.delete(placed.ref);
    assert.equal(github.artifacts.length, 0);
    await s.delete(placed.ref);
    assert.deepEqual(s.failures, []);
  });

  it("two stores over one directory each keep their own patch, and a delete drops only its own", async () => {
    const first = store();
    const second = store({ runId: 222 });
    const a = await first.put({ patch: PATCH, expiresMs: T0 + 1000 });
    const b = await second.put({ patch: PATCH, expiresMs: T0 + 1000 });
    const listed = () =>
      readdirSync(join(root, "out"))
        .filter((n) => existsSync(join(root, "out", n, PREPARED_FILE)))
        .sort();
    assert.deepEqual(listed(), [a.artifactName, b.artifactName].sort());
    await first.delete(a.ref);
    assert.deepEqual(listed(), [b.artifactName]);
    await second.delete(b.ref);
    assert.deepEqual(listed(), []);
  });

  it("a delete before the upload removes the prepared file", async () => {
    const s = store();
    const placed = await s.put({ patch: PATCH, expiresMs: T0 + 1000 });
    await s.delete(placed.ref);
    assert.equal(existsSync(placed.path), false);
    assert.equal(existsSync(join(root, "out", placed.artifactName)), false);
    assert.deepEqual(s.prepared, []);

    assert.deepEqual(s.failures, []);
  });

  it("reports a refused delete and does not throw", async () => {
    const reports = [];
    const s = store({ report: (e) => reports.push(e) });
    const placed = await s.put({ patch: PATCH, expiresMs: T0 + 1000 });
    upload(placed);
    await s.delete(placed.ref);
    assert.equal(github.artifacts.length, 1);
    assert.deepEqual(reports, [{ code: "patch-delete-failed", ref: placed.ref }]);
    github.unreachable = true;
    await s.delete(placed.ref);
    assert.equal(s.failures.at(-1).code, "patch-store-unreachable");
    await s.delete("not a ref");
    assert.equal(s.failures.at(-1).code, "patch-ref-invalid");
    for (const f of s.failures) assert.doesNotMatch(JSON.stringify(f), /SECRET/);
  });

  it("a reporter that throws does not fail the delete", async () => {
    const s = store({
      report: () => {
        throw new Error("boom");
      },
    });
    await s.delete("not a ref");
    assert.equal(s.failures.length, 1);
  });
});
