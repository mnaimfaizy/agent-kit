import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { dayOf, usage } from "../cli/src/ci-recovery/budget.mjs";
import { auditRecord } from "../cli/src/ci-recovery/budget-audit.mjs";
import {
  fileStore,
  memoryStore,
  reserveShared,
  settleShared,
} from "../cli/src/ci-recovery/budget-store.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const request = (id, operation = "repair") => ({ id, operation, nowMs: NOW, cap: 1_000_000 });
const sandbox = () => mkdtempSync(join(tmpdir(), "ci-recovery-budget-"));

const stores = {
  "an in-memory store": () => ({ store: memoryStore(), done() {} }),
  "a file store": () => {
    const dir = sandbox();
    return {
      store: fileStore(join(dir, "ledger.json")),
      done: () => rmSync(dir, { recursive: true }),
    };
  },
};

for (const [name, make] of Object.entries(stores)) {
  test(`two reservations race for the last capacity on ${name}: one wins`, async () => {
    const { store, done } = make();
    try {
      const results = await Promise.all([
        reserveShared(store, request("a")),
        reserveShared(store, request("b")),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), ["refused", "reserved"]);
      const { ledger } = await store.read();
      assert.equal(Object.keys(ledger.reservations).length, 1);
      assert.equal(usage(ledger, dayOf(NOW)).reserved, 1_000_000);
    } finally {
      done();
    }
  });

  test(`eight racing reservations of a quarter each fit exactly four on ${name}`, async () => {
    const { store, done } = make();
    try {
      const ids = Array.from({ length: 8 }, (_, i) => `r${i}`);
      const results = await Promise.all(
        ids.map((id) => reserveShared(store, request(id, "diagnosis"))),
      );
      assert.equal(results.filter((r) => r.status === "reserved").length, 4);
      assert.equal(results.filter((r) => r.status === "refused").length, 4);
    } finally {
      done();
    }
  });
}

test("a settlement that races a reservation frees capacity without losing either write", async () => {
  const store = memoryStore();
  await reserveShared(store, request("a", "suggestion"));
  const [settled, second] = await Promise.all([
    settleShared(store, { id: "a", outcome: "done", measured: 1_000 }),
    reserveShared(store, request("b", "suggestion")),
  ]);
  assert.equal(settled.reservation.charged, 1_000);
  assert.equal(second.status, "reserved");
  const { ledger } = await store.read();
  assert.deepEqual(usage(ledger, dayOf(NOW)), { spent: 1_000, reserved: 500_000, unknown: 0 });
});

test("a file store keeps its ledger between processes and takes writes only in its sandbox", async () => {
  const dir = sandbox();
  try {
    const path = join(dir, "ledger.json");
    await reserveShared(fileStore(path), request("a", "diagnosis"));
    const { ledger } = await fileStore(path).read();
    assert.equal(ledger.reservations.a.tokens, 250_000);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("an unreadable ledger refuses model work instead of loosening the cap", async () => {
  const dir = sandbox();
  try {
    const path = join(dir, "ledger.json");
    for (const body of ["not json", JSON.stringify({ version: 1, ledger: { version: 9 } })]) {
      writeFileSync(path, body);
      const result = await reserveShared(fileStore(path), request("a"));
      assert.deepEqual([result.reason, result.monitoring], ["ledger-unreadable", "continues"]);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a stale lock fails closed rather than overwrite a ledger it cannot lock", async () => {
  const dir = sandbox();
  try {
    const path = join(dir, "ledger.json");
    writeFileSync(`${path}.lock`, "");
    const result = await reserveShared(fileStore(path), request("a"));
    assert.equal(result.reason, "ledger-unreadable");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

async function unattendedAgent(store, id) {
  const held = await reserveShared(store, request(id, "diagnosis"));
  if (held.status !== "reserved") return { held, contacted: false };
  const stub = await startStubModel({ commands: [] });
  try {
    await fetch(`${stub.url}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-stub",
        max_tokens: 10,
        messages: [{ role: "user", content: "x" }],
      }),
    });
    return { held, contacted: stub.requests.length > 0 };
  } finally {
    await stub.close();
  }
}

test("with capacity, the Stub model runs and an unmeasured run is charged in full", async () => {
  const store = memoryStore();
  const ran = await unattendedAgent(store, "a");
  assert.equal(ran.contacted, true);
  const { reservation } = await settleShared(store, { id: "a", outcome: "done" });
  assert.deepEqual([reservation.measured, reservation.charged], ["unknown", 250_000]);
});

test("on exhaustion the Stub model is never contacted, monitoring continues and the decision is recorded", async () => {
  const store = memoryStore();
  await reserveShared(store, request("big", "repair"));
  const ran = await unattendedAgent(store, "late");
  assert.equal(ran.contacted, false);
  const record = auditRecord(
    { trigger: "workflow_run", decision: "hold", outcome: "model-work-not-started" },
    { refusal: ran.held },
  );
  assert.deepEqual(
    [record.modelRan, record.monitoring, record.hold.reasons],
    [false, "continues", ["recovery-cap-exhausted"]],
  );
});

test("a caller's mistake is thrown, not hidden as an unreadable ledger", async () => {
  await assert.rejects(
    reserveShared(memoryStore(), request("a", "bisect-everything")),
    /operation must be/,
  );
});
