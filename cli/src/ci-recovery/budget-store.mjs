// Where the ledger lives, and the one rule that keeps two writers honest: a write names the
// version it read and loses if another write landed first, so the loser reads again and sees
// the winner's reservation. The tracker-backed store is a later ticket's.

import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { emptyBudget, parseBudget, reserve, settle } from "./budget.mjs";

const LOCK_TRIES = 200;
const LOCK_WAIT_MS = 5;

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

export function fileStore(path) {
  const lock = `${path}.lock`;
  return {
    async read() {
      return readState(path);
    },
    async write(expected, ledger) {
      mkdirSync(dirname(path), { recursive: true });
      for (let i = 0; ; i += 1) {
        try {
          closeSync(openSync(lock, "wx"));
          break;
        } catch (error) {
          if (error.code !== "EEXIST" || i >= LOCK_TRIES)
            throw new Error(`the ledger lock ${lock} could not be taken`, { cause: error });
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

class LedgerError extends Error {}

const viaStore = async (call) => {
  try {
    return await call();
  } catch (error) {
    throw new LedgerError(error.message, { cause: error });
  }
};

async function transact(store, change, tries = 50) {
  for (let i = 0; i < tries; i += 1) {
    const { version, ledger } = await viaStore(() => store.read());
    const out = change(ledger);
    if (out.ledger === ledger || (await viaStore(() => store.write(version, out.ledger))))
      return out;
  }
  throw new Error("the recovery ledger stayed contended");
}

/**
 * Reserve through a store. A ledger that cannot be read refuses the run, so model work waits and
 * monitoring goes on.
 */
export async function reserveShared(store, request) {
  try {
    return (await transact(store, (ledger) => reserve(ledger, request))).result;
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    return {
      status: "refused",
      reason: "ledger-unreadable",
      reasons: ["ledger-unreadable"],
      model: "not-started",
      monitoring: "continues",
    };
  }
}

export async function settleShared(store, request) {
  return transact(store, (ledger) => settle(ledger, request));
}
