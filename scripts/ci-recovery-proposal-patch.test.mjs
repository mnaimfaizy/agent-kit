import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createProposal,
  decideProposal,
  isProposal,
  MAX_LIFETIME_MS,
  PROPOSAL_VERSION,
  recheckForPublication,
  sha256,
  sweepProposal,
} from "../cli/src/ci-recovery/proposal.mjs";
import { memoryPatchStore } from "../cli/src/ci-recovery/patch-store.mjs";

const T0 = Date.parse("2026-12-19T00:00:00Z");
const HEAD = "a".repeat(40);
const POLICY = { workflows: ["CI"] };
const PATH = ["src/**"];
const PATCH =
  "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n";
const PR = { kind: "pull-request", pr: 7 };
const WRITER = { login: "alice", id: 1001, permission: "write" };

function memory() {
  const map = new Map();
  return {
    secure: true,
    conditional: true,
    map,
    async get(id) {
      return structuredClone(map.get(id));
    },
    async put(id, value, { expect } = {}) {
      if ((map.get(id)?.revision ?? null) !== expect) return false;
      map.set(id, structuredClone(value));
      return true;
    },
  };
}

const current = { target: PR, head: HEAD, policy: POLICY, allowedPaths: PATH };

async function made(verification = { status: "verified" }) {
  const storage = memory();
  const patches = memoryPatchStore();
  const out = await createProposal({
    storage,
    patches,
    target: PR,
    head: HEAD,
    patch: PATCH,
    allowedPaths: PATH,
    policy: POLICY,
    verification,
    now: T0,
    id: "prop-1",
  });
  return { storage, patches, out };
}
const decide = (s, extra = {}) =>
  decideProposal({
    storage: s.storage,
    patches: s.patches,
    id: "prop-1",
    command: "approve",
    actor: WRITER,
    comment: 11,
    now: T0 + 1000,
    current,
    ...extra,
  });
const recheck = (s, extra = {}) =>
  recheckForPublication({
    storage: s.storage,
    patches: s.patches,
    id: "prop-1",
    now: T0 + 2000,
    current,
    authority: () => true,
    ...extra,
  });
const held = (s) => s.patches.map.values().next().value;

describe("a proposal holds a reference and a digest, never the patch", () => {
  it("stores the patch in the patch store and a reference in the record", async () => {
    const s = await made();
    assert.equal(s.out.status, "stored");
    const record = s.storage.map.get("prop-1");
    assert.equal(record.version, PROPOSAL_VERSION);
    assert.equal(record.patchDigest, sha256(PATCH));
    assert.equal([...s.patches.map.keys()][0], record.patchRef);
    assert.equal(held(s).patch, PATCH);
    assert.equal(held(s).expiresMs, T0 + MAX_LIFETIME_MS);
    assert.ok(!JSON.stringify(record).includes("diff --git"));
    assert.ok(!Object.hasOwn(record, "patch"));
  });

  it("refuses a record of the old shape, which held the patch itself", async () => {
    const s = await made();
    const record = s.storage.map.get("prop-1");
    const old = { ...record, version: 1, patch: PATCH };
    delete old.patchRef;
    assert.equal(isProposal(old), false);
    assert.equal(isProposal({ ...record, patch: PATCH }), false);
    assert.equal(isProposal({ ...record, patch: null }), false);
    s.storage.map.set("prop-1", old);
    assert.deepEqual(await decide(s), { decision: "refuse", code: "damaged" });
    assert.deepEqual(await recheck(s), { ok: false, code: "damaged" });
  });

  it("refuses a reference that is not one", async () => {
    const s = await made();
    const record = s.storage.map.get("prop-1");
    for (const patchRef of [PATCH, "", "a b", "../x", null, 5, "x".repeat(201)])
      assert.equal(isProposal({ ...record, patchRef }), false, String(patchRef).slice(0, 20));
  });

  it("stores nothing, patch included, when there is no patch store", async () => {
    const storage = memory();
    for (const patches of [undefined, null, {}, { put() {}, get() {} }]) {
      const out = await createProposal({
        storage,
        patches,
        target: PR,
        head: HEAD,
        patch: PATCH,
        allowedPaths: PATH,
        policy: POLICY,
        verification: { status: "verified" },
        now: T0,
      });
      assert.equal(out.status, "suggestion-only");
      assert.equal(out.patch, PATCH);
    }
    assert.equal(storage.map.size, 0);
  });

  it("refuses when the patch store fails, and leaves no record", async () => {
    for (const patches of [
      {
        put: async () => {
          throw new Error("down");
        },
        get: async () => null,
        delete: async () => {},
      },
      { put: async () => ({ ref: "has space" }), get: async () => null, delete: async () => {} },
      { put: async () => null, get: async () => null, delete: async () => {} },
    ]) {
      const storage = memory();
      const out = await createProposal({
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
      assert.deepEqual(out, { status: "refused", reason: "patch-store-error" });
      assert.equal(storage.map.size, 0);
    }
  });
});

describe("a sensitive patch is never stored", () => {
  it("answers a suggestion and writes neither a proposal nor a patch", async () => {
    const s = await made({ status: "needs-approval", approvals: [{ rule: "snapshot-change" }] });
    assert.equal(s.out.status, "suggestion-only");
    assert.equal(s.out.patch, PATCH);
    assert.match(s.out.reasons[0], /sensitive/);
    assert.equal(s.storage.map.size, 0);
    assert.equal(s.patches.puts, 0);
    assert.equal(s.patches.map.size, 0);
  });

  it("has nothing to approve by comment", async () => {
    const s = await made({ status: "needs-approval", approvals: [] });
    for (const actor of [WRITER, { login: "mia", id: 1002, permission: "admin" }])
      assert.deepEqual(await decide(s, { actor }), { decision: "refuse", code: "unknown" });
  });

  it("leaves other statuses refused as before", async () => {
    for (const status of ["rejected", "inconclusive", undefined]) {
      const s = await made({ status });
      assert.deepEqual(s.out, { status: "refused", reason: "not-verified" });
      assert.equal(s.patches.puts, 0);
    }
  });
});

describe("a patch that is missing, expired or changed invalidates its proposal", () => {
  const damage = {
    "patch-missing": (s) => s.patches.map.clear(),
    "patch-expired": (s) => {
      held(s).expiresMs = T0 + 500;
    },
    "patch-changed": (s) => {
      held(s).patch += "+x\n";
    },
  };

  for (const [code, hurt] of Object.entries(damage)) {
    it(`${code}: refused at approval and the proposal is invalidated`, async () => {
      const s = await made();
      hurt(s);
      assert.deepEqual(await decide(s), { decision: "invalidate", code });
      const record = s.storage.map.get("prop-1");
      assert.equal(record.state, "invalidated");
      assert.equal(record.patchRef, null);
      assert.equal(record.invalidated.code, code);
      assert.equal((await decide(s, { comment: 12 })).code, "invalidated");
    });

    it(`${code}: refused at publication and the proposal is invalidated`, async () => {
      const s = await made();
      assert.equal((await decide(s)).decision, "approve");
      hurt(s);
      assert.deepEqual(await recheck(s), { ok: false, code });
      assert.equal(s.storage.map.get("prop-1").state, "invalidated");
      assert.equal((await recheck(s)).code, "invalidated");
    });
  }

  it("checks the digest after every fetch, not once", async () => {
    const s = await made();
    assert.equal((await decide(s)).decision, "approve");
    assert.equal((await recheck(s)).ok, true);
    assert.equal((await recheck(s)).patch, PATCH);
    held(s).patch = `${PATCH}\n`;
    assert.equal((await recheck(s)).code, "patch-changed");
  });

  it("a store that cannot be reached refuses without invalidating", async () => {
    const s = await made();
    assert.equal((await decide(s)).decision, "approve");
    const down = {
      ...s.patches,
      get: async () => {
        throw new Error("down");
      },
    };
    assert.deepEqual(await recheck({ ...s, patches: down }), {
      ok: false,
      code: "patch-unavailable",
    });
    assert.equal(s.storage.map.get("prop-1").state, "approved");
    assert.equal((await recheck(s)).ok, true);
  });

  it("drops the patch on every path that closes the proposal", async () => {
    const closing = {
      "authority revoked": (s) => recheck(s, { authority: () => false }),
      "branch moved": (s) => recheck(s, { current: { ...current, head: "b".repeat(40) } }),
      "authority lookup fails": (s) =>
        recheck(s, {
          authority: () => {
            throw new Error("down");
          },
        }),
      "invalidated at approval": async (s) => {
        const fresh = await made();
        const out = await decide(fresh, { now: T0 + MAX_LIFETIME_MS });
        assert.equal(out.decision, "invalidate");
        assert.equal(fresh.patches.map.size, 0);
        return s && { ok: false };
      },
    };
    for (const [label, close] of Object.entries(closing)) {
      const s = await made();
      assert.equal((await decide(s)).decision, "approve");
      const out = await close(s);
      assert.equal(out.ok, false, label);
      if (label !== "invalidated at approval") {
        assert.equal(s.storage.map.get("prop-1").state, "invalidated", label);
        assert.equal(s.patches.map.size, 0, `${label}: no patch is left behind`);
      }
    }
  });

  it("keeps the patch when the closing write loses a race", async () => {
    const s = await made();
    assert.equal((await decide(s)).decision, "approve");
    const put = s.storage.put.bind(s.storage);
    s.storage.put = async () => false;
    assert.deepEqual(await recheck(s, { authority: () => false }), {
      ok: false,
      code: "storage-conflict",
    });
    assert.equal(s.patches.map.size, 1);
    s.storage.put = put;
  });

  it("drops the patch when the proposal ends, by rejection or expiry", async () => {
    const rejected = await made();
    await decide(rejected, { command: "reject" });
    assert.equal(rejected.patches.map.size, 0);
    const swept = await made();
    await sweepProposal({
      storage: swept.storage,
      patches: swept.patches,
      id: "prop-1",
      now: T0 + MAX_LIFETIME_MS,
    });
    assert.equal(swept.patches.map.size, 0);
  });
});
