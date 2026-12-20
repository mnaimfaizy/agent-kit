// The record kinds of CI recovery, how long each lives, and the thin adapters that give the
// existing callers the interface they already use over one ref store.

import { isProposal, MAX_LIFETIME_MS, PROPOSAL_ID, digestOf, sha256 } from "./proposal.mjs";
import { isClaim } from "./publish.mjs";
import { parseBudget } from "./budget.mjs";
import { parseCorrective } from "./corrective.mjs";
import { DEFAULT_RECURRENCE_DAYS, parseIncidents } from "./incident.mjs";
import { ROUTE_VERSION } from "./route.mjs";
import { RECOVER_VERSION } from "./recover.mjs";
import { RefStoreError } from "./ref-store.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
// A claim is what stops a second push of one proposal, and a proposal cannot be approved or
// published past its expiry, so a claim is kept for twice that: it never goes while its proposal can
// still publish.
export const CLAIM_RETENTION_MS = 2 * MAX_LIFETIME_MS;
// Round counters and route state are limits for a pull request's whole life, and the store cannot
// see whether it is open, so they go only when the caller says the subject is finished, and then
// only after this long idle with nothing in them still in force. Left alone they are kept.
export const IDLE_RETENTION_MS = 30 * DAY_MS;
// The budget caps a UTC day, so a ledger is kept until its newest day and the next are over.
export const LEDGER_RETENTION_MS = 2 * DAY_MS;

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const CLAIM_SUFFIX = "-publication";

const needs = (ok) => {
  if (!ok) throw new Error("not a record of this kind");
  return true;
};

/**
 * Kind by kind: the parser that refuses a damaged value, and when the record may be removed.
 * @param {{ recurrenceDays?: number }} [options] `recurrenceDays` is the incident recurrence window in force.
 */
export function recordKinds({ recurrenceDays = DEFAULT_RECURRENCE_DAYS } = {}) {
  return {
    // Past its own expiry nothing can approve or publish it, whatever its state.
    proposal: {
      parse: (v) => needs(isProposal(v)),
      removable: (v, { now }) => now >= v.expiresMs,
    },
    claim: {
      parse: (v) => needs(isClaim(v)),
      removable: (v, { now, writtenMs }) =>
        now >= Math.max(v.claimedMs, writtenMs) + CLAIM_RETENTION_MS,
    },
    round: {
      parse: (v) =>
        needs(
          plain(v) &&
            v.version === RECOVER_VERSION &&
            plain(v.rounds) &&
            Array.isArray(v.ownHeads) &&
            plain(v.retries) &&
            (v.stop === null || plain(v.stop)),
        ),
      removable: (v, { now, writtenMs, finished }) =>
        finished && v.stop === null && v.awaiting === null && now - writtenMs >= IDLE_RETENTION_MS,
    },
    corrective: {
      parse: (v) => parseCorrective(v),
      removable: (v, { now, writtenMs, finished }) =>
        finished &&
        v.stop === null &&
        ["none", "released", "cancelled"].includes(v.phase) &&
        now - writtenMs >= IDLE_RETENTION_MS,
    },
    // A ledger that vanished would reset a day's spend, so it stays until that day is long over.
    ledger: {
      parse: (v) => {
        needs(plain(v) && Number.isSafeInteger(v.version) && v.version >= 0);
        parseBudget(v.ledger);
      },
      removable: (v, { now, writtenMs }) => {
        const days = Object.values(v.ledger.reservations)
          .map((r) => Date.parse(`${r?.day}T00:00:00Z`))
          .filter(Number.isFinite);
        const newest = days.length ? Math.max(...days) : writtenMs;
        return now >= Math.max(newest, writtenMs) + LEDGER_RETENTION_MS;
      },
    },
    // A stop that was lifted would come back if the state vanished, so one in force is kept.
    route: {
      parse: (v) =>
        needs(
          plain(v) &&
            v.version === ROUTE_VERSION &&
            plain(v.prs) &&
            (v.repositoryStop === null || plain(v.repositoryStop)),
        ),
      removable: (v, { now, writtenMs, finished }) =>
        finished &&
        v.repositoryStop === null &&
        Object.values(v.prs).every(
          (p) =>
            plain(p) && p.stop === null && (!p.watch || p.watch.ended || now >= p.watch.expiresMs),
        ) &&
        now - writtenMs >= IDLE_RETENTION_MS,
    },
    // An open incident never goes; a resolved one stays for the window in which it can reopen.
    incident: {
      parse: (v) => parseIncidents(v),
      removable: (v, { now }) =>
        Object.values(v.incidents).every(
          (i) =>
            i.status === "resolved" &&
            Number.isFinite(i.resolvedAt) &&
            now > i.resolvedAt + recurrenceDays * DAY_MS,
        ),
    },
  };
}

/** A record name for text that is not one: a fixed-length digest of it. */
export const nameFor = (text) => `h-${sha256(String(text)).slice(0, 40)}`;

function place(key) {
  const text = String(key);
  if (text.endsWith(CLAIM_SUFFIX)) {
    const id = text.slice(0, -CLAIM_SUFFIX.length);
    if (PROPOSAL_ID.test(id)) return { kind: "claim", name: id };
  } else if (PROPOSAL_ID.test(text)) return { kind: "proposal", name: text };
  throw new RefStoreError("bad-name");
}

/**
 * The `get(id)` / `put(id, value, { expect })` storage that proposals and publication claims
 * use, over a ref store. `expect` is the numeric revision the writer read, null to create; the
 * ref's own commit is read again here and leased on, so a writer that lost the race gets false.
 * A record that was damaged reads as a value no parser accepts, so the caller refuses it.
 */
export function proposalStorage(refs) {
  return {
    secure: true,
    conditional: true,
    async get(key) {
      const { kind, name } = place(key);
      try {
        const found = refs.read(kind, name);
        return found.found ? found.value : undefined;
      } catch (error) {
        if (error instanceof RefStoreError && error.code === "record-damaged")
          return { damaged: true };
        throw error;
      }
    },
    async put(key, value, { expect = null } = {}) {
      const { kind, name } = place(key);
      let current;
      try {
        current = refs.read(kind, name);
      } catch (error) {
        if (error instanceof RefStoreError && error.code === "record-damaged") return false;
        throw error;
      }
      const revision = current.found ? current.value.revision : null;
      if (revision !== (expect ?? null)) return false;
      return refs.write(kind, name, value, { expectSha: current.found ? current.sha : null }).won;
    },
  };
}

/**
 * The `saveState({ expected, next })` step of the recovery modules, and the read that goes with
 * it, over one record. A record that does not exist is `empty()`; one that is damaged is an error,
 * never an empty one. `saveState` wins only when the record is still what the caller read.
 */
export function stateStore(refs, kind, name, { empty = () => null } = {}) {
  const same = (a, b) => digestOf(a ?? null) === digestOf(b ?? null);
  return {
    load() {
      const found = refs.read(kind, name);
      return found.found ? found.value : empty();
    },
    async saveState({ expected, next }) {
      const found = refs.read(kind, name);
      const current = found.found ? found.value : empty();
      if (!same(current, expected ?? empty())) return false;
      return refs.write(kind, name, next, { expectSha: found.found ? found.sha : null }).won;
    },
  };
}
