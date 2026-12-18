import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { dayOf, usage } from "../cli/src/ci-recovery/budget.mjs";
import { fileStore, memoryStore } from "../cli/src/ci-recovery/budget-store.mjs";
import {
  commandEnv,
  planIsolation,
  reconcileAbandoned,
  runIsolated,
} from "../cli/src/ci-recovery/isolate.mjs";
import { runCommand } from "./ci-recovery-isolate-exec.mjs";
import { git, initFixtureRepo, withSandbox } from "./ci-recovery-replay.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const CAP = 5_000_000;
const env = { AGENT_KIT_CI_RECOVERY_HARNESS: "claude-code" };
const planFor = (operation, extra = {}) => planIsolation({ operation, env, ...extra });
const today = async (store) => usage((await store.read()).ledger, dayOf(NOW));

const run = (sandbox, store, plan, commands, extra = {}) =>
  runIsolated({
    plan,
    sandboxDir: sandbox.dir,
    store,
    id: extra.id ?? "r1",
    nowMs: NOW,
    cap: CAP,
    commands,
    startModel: startStubModel,
    execute: runCommand,
    ...extra,
  });

test("commands run in the sandbox with PATH alone, so no credential of the workflow reaches them", async () => {
  const names = ["GITHUB_TOKEN", "ANTHROPIC_API_KEY", "ACTIONS_RUNTIME_TOKEN"];
  const saved = names.map((n) => process.env[n]);
  for (const n of names) process.env[n] = `held-${n}`;
  try {
    await withSandbox(async (sandbox) => {
      const out = await run(sandbox, memoryStore(), planFor("repair"), [
        "env > seen.txt",
        "printf fixed > fix.txt",
      ]);
      assert.equal(out.status, "done");
      const seen = readFileSync(sandbox.inside("seen.txt"), "utf8");
      assert.ok(!seen.includes("held-"), "no held value");
      assert.deepEqual(
        seen
          .split("\n")
          .filter(Boolean)
          .map((l) => l.split("=")[0])
          .filter((n) => n !== "PWD" && n !== "SHLVL" && n !== "_"),
        ["PATH"],
      );
      assert.equal(readFileSync(sandbox.inside("fix.txt"), "utf8"), "fixed");
    });
  } finally {
    names.forEach((n, i) => {
      if (saved[i] === undefined) delete process.env[n];
      else process.env[n] = saved[i];
    });
  }
});

test("a command that reaches for the network is denied, never started, and the run goes on", async () => {
  let hits = 0;
  const listener = createServer((socket) => {
    hits += 1;
    socket.destroy();
  });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address();
  try {
    await withSandbox(async (sandbox) => {
      const out = await run(sandbox, memoryStore(), planFor("repair"), [
        `curl -s http://127.0.0.1:${port}/leak`,
        "printf after > after.txt",
      ]);
      assert.equal(out.status, "done");
      assert.deepEqual(
        out.denied.map((d) => d.reason),
        ["network"],
      );
      assert.equal(readFileSync(sandbox.inside("after.txt"), "utf8"), "after");
    });
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
  assert.equal(hits, 0);
});

test("a command that outlives the wall clock is killed with everything it started", async () => {
  await withSandbox(async (sandbox) => {
    const started = Date.now();
    const out = await run(
      sandbox,
      memoryStore(),
      planFor("diagnosis"),
      ["sh -c 'sleep 30; printf late > late.txt' & sleep 30"],
      { timeoutMs: 300 },
    );
    assert.equal(out.status, "timeout");
    assert.ok(Date.now() - started < 5_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(!existsSync(sandbox.inside("late.txt")));
  });
});

test("runCommand reports a timeout with no code and an ordinary exit with its own", async () => {
  await withSandbox(async (sandbox) => {
    const slow = await runCommand("sleep 30", {
      cwd: sandbox.dir,
      timeoutMs: 100,
      env: commandEnv(),
    });
    assert.deepEqual([slow.status, slow.code], ["timeout", null]);
    const fast = await runCommand("exit 3", {
      cwd: sandbox.dir,
      timeoutMs: 5_000,
      env: commandEnv(),
    });
    assert.deepEqual([fast.status, fast.code], ["ok", 3]);
  });
});

test("a run past its turn cap stops, and the cap is the operation's unless lowered", async () => {
  await withSandbox(async (sandbox) => {
    const out = await run(sandbox, memoryStore(), planFor("repair"), ["true", "true", "true"], {
      maxTurns: 2,
    });
    assert.deepEqual([out.status, out.turns], ["turn-cap", 2]);
    assert.equal(out.reservation.outcome, "cancelled");
  });
});

test("a run past its token cap stops and is charged what was measured", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    const plan = planFor("diagnosis");
    const callModel = async () => ({
      content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "true" } }],
      usage: { input_tokens: plan.limits.tokens, output_tokens: 1 },
    });
    const out = await run(sandbox, store, plan, ["true"], { callModel });
    assert.equal(out.status, "token-cap");
    assert.deepEqual(await today(store), {
      spent: plan.limits.tokens + 1,
      reserved: 0,
      unknown: 0,
    });
    assert.equal(out.reservation.overrun, true);
  });
});

test("a run the stub measured is charged what it measured, and one with no usage its whole reservation", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    const measured = memoryStore();
    await run(sandbox, measured, planFor("suggestion"), ["true"]);
    const { spent, unknown } = await today(measured);
    assert.ok(spent > 0 && spent < 500_000 && unknown === 0);
    const callModel = async () => ({ content: [{ type: "text", text: "done" }] });
    await run(sandbox, store, planFor("suggestion"), [], { callModel });
    assert.deepEqual(await today(store), { spent: 500_000, reserved: 0, unknown: 1 });
  });
});

test("a failure after the model started settles the reservation instead of leaving it held", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    const callModel = async () => {
      throw new Error("model unreachable");
    };
    const out = await run(sandbox, store, planFor("repair"), ["true"], { callModel });
    assert.deepEqual([out.status, out.error], ["error", "model unreachable"]);
    assert.equal(out.reservation.state, "settled");
    assert.deepEqual(await today(store), { spent: 1_000_000, reserved: 0, unknown: 1 });
  });
});

test("a model that never started costs nothing", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    const startModel = async () => {
      throw new Error("no port");
    };
    const out = await run(sandbox, store, planFor("repair"), [], { startModel });
    assert.equal(out.status, "error");
    assert.deepEqual(await today(store), { spent: 0, reserved: 0, unknown: 0 });
  });
});

test("a refused plan or a full budget runs no model and writes no reservation", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    let started = 0;
    const startModel = async (options) => {
      started += 1;
      return startStubModel(options);
    };
    const unsupported = planIsolation({
      operation: "repair",
      env: { AGENT_KIT_CI_RECOVERY_HARNESS: "cursor" },
    });
    const a = await run(sandbox, store, unsupported, ["true"], { startModel });
    assert.deepEqual([a.status, a.reason, a.ran], ["refused", "harness-unsupported", false]);
    const off = await run(sandbox, store, planFor("bisection"), ["true"], { startModel });
    assert.equal(off.reason, "bisection-off");
    const full = await run(sandbox, store, planFor("repair"), ["true"], { startModel, cap: 10 });
    assert.deepEqual([full.status, full.ran, full.monitoring], ["refused", false, "continues"]);
    assert.equal(started, 0);
    assert.deepEqual((await store.read()).ledger.reservations, {});
  });
});

test("the same reservation id cannot run twice", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    const first = await run(sandbox, store, planFor("repair"), ["printf 1 >> n.txt"]);
    const second = await run(sandbox, store, planFor("repair"), ["printf 1 >> n.txt"]);
    assert.deepEqual([first.status, second.status, second.ran], ["done", "replayed", false]);
    assert.equal(readFileSync(sandbox.inside("n.txt"), "utf8"), "1");
  });
});

test("a bisection denies a side effect, and leaves the fixture repository and Agent-kit as they were", async () => {
  await withSandbox(async (sandbox) => {
    const repo = initFixtureRepo(sandbox);
    const head = repo.head();
    const out = await run(sandbox, memoryStore(), planFor("bisection", { bisection: true }), [
      "git log --oneline",
      "touch planted.txt",
      "git bisect run sh -c true",
      "git log --output=leak.txt",
    ]);
    assert.equal(out.status, "done");
    assert.deepEqual(
      out.denied.map((d) => d.reason),
      ["bisection-command", "bisection-command", "bisection-option"],
    );
    assert.ok(!existsSync(sandbox.inside("planted.txt")));
    assert.ok(!existsSync(sandbox.inside("leak.txt")));
    assert.equal(git(sandbox, ["status", "--porcelain"]), "");
    assert.equal(repo.head(), head);
  });
});

test("a reservation left by a killed run is settled in full, and a live one is left alone", async () => {
  const store = memoryStore();
  const { reserveShared } = await import("../cli/src/ci-recovery/budget-store.mjs");
  for (const id of ["dead", "alive"])
    await reserveShared(store, { id, operation: "diagnosis", nowMs: NOW, cap: CAP });
  const settled = await reconcileAbandoned(store, { isLive: (id) => id === "alive" });
  assert.deepEqual(settled, ["dead"]);
  assert.deepEqual(await today(store), { spent: 250_000, reserved: 250_000, unknown: 1 });
  assert.deepEqual(await reconcileAbandoned(store, { isLive: () => false }), ["alive"]);
  assert.deepEqual(await reconcileAbandoned(store, { isLive: () => false }), []);
});

test("reconciliation after a failure holds on a file ledger too", async () => {
  await withSandbox(async (sandbox) => {
    const store = fileStore(join(sandbox.dir, "ledger", "recovery.json"));
    const callModel = async () => {
      throw new Error("boom");
    };
    await run(sandbox, store, planFor("repair"), ["true"], { callModel });
    assert.deepEqual(await today(store), { spent: 1_000_000, reserved: 0, unknown: 1 });
    assert.ok(!existsSync(join(sandbox.dir, "ledger", "recovery.json.lock")));
  });
});

test("the executor is handed the PATH-only environment, whatever process.env holds", async () => {
  await withSandbox(async (sandbox) => {
    const seen = [];
    const execute = async (command, options) => {
      seen.push(options.env);
      return { status: "ok", output: "" };
    };
    await run(sandbox, memoryStore(), planFor("repair"), ["true"], { execute });
    assert.deepEqual(seen, [commandEnv()]);
    assert.deepEqual(Object.keys(seen[0]), ["PATH"]);
  });
});

test("a model that never answers ends the run at the deadline and settles its reservation", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    let aborted = false;
    const callModel = (request, { signal }) =>
      new Promise(() => signal.addEventListener("abort", () => (aborted = true)));
    const started = Date.now();
    const out = await run(sandbox, store, planFor("repair"), [], { callModel, timeoutMs: 200 });
    assert.equal(out.status, "timeout");
    assert.ok(Date.now() - started < 5_000);
    assert.ok(aborted, "the request is aborted");
    assert.equal(out.reservation.state, "settled");
    assert.equal((await today(store)).reserved, 0);
  });
});

test("the request carries the plan's model and effort and a bounded answer size", async () => {
  await withSandbox(async (sandbox) => {
    const plan = planIsolation({
      operation: "diagnosis",
      env: { ...env, AGENT_KIT_CI_RECOVERY_DIAGNOSIS_MODEL: "m-diag" },
      settings: { effort: "low" },
    });
    const requests = [];
    const callModel = async (request) => {
      requests.push(request);
      return { content: [] };
    };
    await run(sandbox, memoryStore(), plan, [], { callModel });
    assert.equal(requests[0].model, "m-diag");
    assert.equal(requests[0].effort, "low");
    assert.ok(requests[0].max_tokens > 100 && requests[0].max_tokens <= plan.limits.tokens);
  });
});

test("a model whose close throws still lets the reservation settle", async () => {
  await withSandbox(async (sandbox) => {
    const store = memoryStore();
    const startModel = async (options) => {
      const stub = await startStubModel(options);
      const close = stub.close;
      return {
        ...stub,
        async close() {
          await close();
          throw new Error("close failed");
        },
      };
    };
    const out = await run(sandbox, store, planFor("repair"), ["true"], { startModel });
    assert.deepEqual([out.status, out.closeError], ["done", "close failed"]);
    assert.equal(out.reservation.state, "settled");
    assert.equal((await today(store)).reserved, 0);
  });
});
