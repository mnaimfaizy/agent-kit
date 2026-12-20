// Where the ledger lives, and the one rule that keeps two writers honest: a write names the
// version it read and loses if another write landed first, so the loser reads again and sees
// the winner's reservation.

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { emptyBudget, parseBudget, reserve, settle } from "./budget.mjs";

const LOCK_TRIES = 200;
const LOCK_WAIT_MS = 5;
// A write holds the lock for milliseconds, so a lock this old belongs to a writer that died.
const STALE_LOCK_MS = 30_000;

export function memoryStore(initial = emptyBudget()) {
  let state = { version: 0, ledger: initial };
  return {
    async read() {
      await Promise.resolve();
      return structuredClone(state);
    },
    async write(expected, ledger) {
      await Promise.resolve();
      if (state.version !== expected) return false;
      state = { version: expected + 1, ledger: structuredClone(ledger) };
      return true;
    },
  };
}

function readState(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { version: 0, ledger: emptyBudget() };
    throw error;
  }
  const data = JSON.parse(raw);
  if (!Number.isInteger(data.version)) throw new Error("the ledger file has no version");
  return { version: data.version, ledger: parseBudget(data.ledger) };
}

function breakStaleLock(lock, staleMs) {
  let held;
  try {
    held = JSON.parse(readFileSync(lock, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    held = null;
  }
  const age = Date.now() - (Number.isFinite(held?.at) ? held.at : statSync(lock).mtimeMs);
  if (age > staleMs) rmSync(lock, { force: true });
}

export function fileStore(path, { staleMs = STALE_LOCK_MS, lockTries = LOCK_TRIES } = {}) {
  const lock = `${path}.lock`;
  return {
    async read() {
      return readState(path);
    },
    async write(expected, ledger) {
      mkdirSync(dirname(path), { recursive: true });
      for (let i = 0; ; i += 1) {
        try {
          writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
          break;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          breakStaleLock(lock, staleMs);
          if (i >= lockTries)
            throw new LedgerError(
              `the ledger lock ${lock} is held by another writer`,
              "ledger-locked",
            );
          await sleep(LOCK_WAIT_MS);
        }
      }
      try {
        if (readState(path).version !== expected) return false;
        const next = `${path}.${process.pid}.tmp`;
        writeFileSync(next, JSON.stringify({ version: expected + 1, ledger }));
        renameSync(next, path);
        return true;
      } finally {
        rmSync(lock, { force: true });
      }
    },
  };
}

/**
 * The ledger in a ref store (record-store.mjs), under one record name. A write names the version it
 * read and the ref's own commit is leased on, so of two writers that read the same version one
 * wins. A ledger that does not exist reads as empty; one that is damaged or cannot be read throws,
 * so the run is refused and the spend is never reset.
 */
export function refStore(refs, name = "ledger") {
  const found = () => refs.read("ledger", name);
  return {
    async read() {
      const at = found();
      return at.found
        ? { version: at.value.version, ledger: at.value.ledger }
        : { version: 0, ledger: emptyBudget() };
    },
    async write(expected, ledger) {
      const at = found();
      if ((at.found ? at.value.version : 0) !== expected) return false;
      return refs.write(
        "ledger",
        name,
        { version: expected + 1, ledger },
        { expectSha: at.found ? at.sha : null },
      ).won;
    },
  };
}

class LedgerError extends Error {
  constructor(message, reason = "ledger-unreadable", options) {
    super(message, options);
    this.reason = reason;
  }
}

const viaStore = async (call) => {
  try {
    return await call();
  } catch (error) {
    if (error instanceof LedgerError) throw error;
    throw new LedgerError(error.message, "ledger-unreadable", { cause: error });
  }
};

async function transact(store, change, { tries = 50, backoffMs = 5 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const { version, ledger } = await viaStore(() => store.read());
    const out = change(ledger);
    if (out.ledger === ledger || (await viaStore(() => store.write(version, out.ledger))))
      return out;
    await sleep(Math.random() * backoffMs * 2 ** Math.min(i, 5));
  }
  throw new LedgerError("the recovery ledger stayed contended", "ledger-contended");
}

/**
 * Reserve through a store. A ledger that cannot be read, a lock another writer holds and a ledger that
 * stays contended each refuse the run with their own reason, so model work waits and
 * monitoring goes on.
 */
export async function reserveShared(store, request, options) {
  try {
    return (await transact(store, (ledger) => reserve(ledger, request), options)).result;
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    return {
      status: "refused",
      reason: error.reason,
      reasons: [error.reason],
      model: "not-started",
      monitoring: "continues",
    };
  }
}

export async function settleShared(store, request, options) {
  return transact(store, (ledger) => settle(ledger, request), options);
}
