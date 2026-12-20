import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { dayOf, emptyBudget, reserve, usage } from "../cli/src/ci-recovery/budget.mjs";
import { auditRecord } from "../cli/src/ci-recovery/budget-audit.mjs";
import {
  fileStore,
  memoryStore,
  refStore,
  reserveShared,
  settleShared,
} from "../cli/src/ci-recovery/budget-store.mjs";
import { recordKinds } from "../cli/src/ci-recovery/record-store.mjs";
import { makeStoreWorld } from "./fixtures/ci-recovery/store/world.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const request = (id, operation = "repair") => ({ id, operation, nowMs: NOW, cap: 1_000_000 });
const sandbox = () => mkdtempSync(join(tmpdir(), "ci-recovery-budget-"));

const stores = {
  "an in-memory store": () => ({ store: memoryStore(), done() {} }),
  "a git ref store": () => {
    const world = makeStoreWorld(recordKinds());
    // Two checkouts of one remote, so the contest is between writers that share nothing local.
    const [a, b] = [world.writer().refs, world.writer().refs];
    let turn = 0;
    const alternate = {
      read: () => refStore([a, b][turn++ % 2]).read(),
      write: (version, ledger) => refStore([a, b][turn++ % 2]).write(version, ledger),
    };
    return { store: alternate, done: () => world.cleanup() };
  },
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

test("a lock a killed writer left is broken once stale, and the reservation goes through", async () => {
  const dir = sandbox();
  try {
    const path = join(dir, "ledger.json");
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: 1, at: Date.now() - 60_000 }));
    const result = await reserveShared(fileStore(path), request("a"));
    assert.equal(result.status, "reserved");
    assert.equal(existsSync(`${path}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a fresh lock is a live writer: refused as ledger-locked, and left alone", async () => {
  const dir = sandbox();
  try {
    const path = join(dir, "ledger.json");
    const held = JSON.stringify({ pid: process.pid, at: Date.now() });
    writeFileSync(`${path}.lock`, held);
    const result = await reserveShared(fileStore(path, { lockTries: 2 }), request("a"));
    assert.deepEqual([result.reason, result.monitoring], ["ledger-locked", "continues"]);
    assert.equal(readFileSync(`${path}.lock`, "utf8"), held);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a lock file nobody can read is judged by its age", async () => {
  const dir = sandbox();
  try {
    const path = join(dir, "ledger.json");
    writeFileSync(`${path}.lock`, "");
    const result = await reserveShared(fileStore(path, { lockTries: 2 }), request("a"));
    assert.equal(result.reason, "ledger-locked");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a store whose writes always lose refuses as ledger-contended instead of throwing", async () => {
  let writes = 0;
  const store = {
    read: async () => ({ version: 0, ledger: emptyBudget() }),
    write: async () => (writes += 1) && false,
  };
  const result = await reserveShared(store, request("a"), { tries: 4, backoffMs: 0 });
  assert.deepEqual(
    [result.reason, result.monitoring, writes],
    ["ledger-contended", "continues", 4],
  );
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

test("a ledger write that loses to the server's ref lock is retried, not refused", async () => {
  const world = makeStoreWorld(recordKinds());
  try {
    const rival = world.writer().refs;
    let armed = true;
    const mine = world.writer({
      hooks: {
        before(args) {
          if (args[0] !== "push" || !armed) return null;
          armed = false;
          // Another writer's reservation lands first; git answers this push as a ref-lock refusal.
          const { ledger } = reserve(emptyBudget(), { ...request("rival", "diagnosis") });
          rival.write("ledger", "ledger", { version: 1, ledger });
          return {
            status: 1,
            stdout: `!\tabc:${world.refOf("ledger", "ledger")}\t[remote rejected] (failed to update ref)\n`,
          };
        },
      },
    });
    const out = await reserveShared(refStore(mine.refs), request("mine", "diagnosis"));
    assert.equal(out.status, "reserved");
    const { ledger } = await refStore(rival).read();
    assert.deepEqual(Object.keys(ledger.reservations).sort(), ["mine", "rival"]);
  } finally {
    world.cleanup();
  }
});
