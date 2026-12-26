// What the delivery suites share: subjects built from the security-advisory
// fixtures, a fake store and a fake Reporting destination that log every
// call, and the check that nothing carries text from the subject.

import assert from "node:assert/strict";

import { auditEnvelope } from "../cli/src/security/audit-payload.mjs";
import { incompleteRunSubject } from "../cli/src/security/audit-delivery.mjs";
import { BASE, HEAD, SOURCE, fixture, marker, plant, valid } from "./audit-payload-fixtures.mjs";

export const NAMES = ["full-clean", "full-medium", "pr-introduced"];
export const DESTINATION = 9001;
export const START = 1_800_000_000_000;

// Each report text is a fixture copy with only its marker planted.
export const TEXT = Object.fromEntries(NAMES.map((name) => [name, plant(fixture(name), name)]));
export const SUBJECT = Object.fromEntries(NAMES.map((name) => [name, valid(TEXT[name])]));
export const STOPPED = incompleteRunSubject(
  auditEnvelope({
    version: 1,
    source: SOURCE,
    mode: "full",
    head: HEAD,
    completion: { state: "stopped", limit: "turns" },
  }),
);

// Synthetic Execution facts as a delivery takes them.
export const FACTS = Object.freeze({
  run: { id: "host-run-7", attempt: 1 },
  harness: "claude-code",
  kit: "1.0.0-beta.25",
  usage: { state: "known", tokens: 1234 },
});

export function executionOf(subject, execution = "run-1") {
  const mode = subject.envelope?.mode ?? "full";
  return {
    version: 1,
    source: SOURCE.id,
    mode,
    head: HEAD,
    ...(mode === "pr" ? { base: BASE } : {}),
    execution,
  };
}

const copy = (v) => (v === undefined ? v : structuredClone(v));

/** A store whose `put` wins only on the revision it holds, logging each call. */
export function fakeStore() {
  const data = new Map();
  const store = {
    data,
    log: [],
    // Every value a `put` was asked to write, won or not.
    values: [],
    // Replaced by a test to answer a call its own way; `real` is the honest answer.
    behave: {},
    async get(key) {
      store.log.push("get");
      const real = () => copy(data.get(key));
      return store.behave.get ? store.behave.get(key, real) : real();
    },
    async put(key, value, { expect }) {
      store.log.push("put");
      store.values.push(copy(value));
      const real = () => {
        const held = data.get(key);
        if ((held?.revision ?? null) !== expect) return false;
        data.set(key, copy(value));
        return true;
      };
      return store.behave.put ? store.behave.put(key, copy(value), expect, real) : real();
    },
    only: () => [...data.values()][0],
    puts: () => store.log.filter((c) => c === "put").length,
  };
  return store;
}

/** A Reporting destination holding records by delivery and part, logging each call. */
export function fakeDestination(id = DESTINATION) {
  const records = new Map();
  const dest = {
    id,
    boundary: "approved",
    records,
    log: [],
    behave: {},
    at: (delivery, part) => records.get(`${delivery}/${part}`) ?? [],
    // A test may file a record under a delivery or part other than its own.
    write(record, key = `${record.delivery}/${record.part}`) {
      records.set(key, [...(records.get(key) ?? []), record]);
    },
    adapter: {
      async check() {
        dest.log.push("check");
        const real = () => ({ id: dest.id, boundary: dest.boundary });
        return dest.behave.check ? dest.behave.check(real) : real();
      },
      async probe(args) {
        dest.log.push(`probe:${args.part}`);
        const real = () => {
          const found = dest.at(args.delivery, args.part);
          if (found.length === 0) return { found: "none" };
          if (found.length > 1) return { found: "many" };
          return { found: "one", record: copy(found[0]) };
        };
        return dest.behave.probe ? dest.behave.probe(args, real) : real();
      },
      async create(args) {
        dest.log.push(`create:${args.part}`);
        const real = () => {
          dest.write({
            delivery: args.delivery,
            part: args.part,
            digest: args.digest,
            version: 1,
            writer: "publisher",
          });
          return { outcome: "created" };
        };
        return dest.behave.create ? dest.behave.create(args, real) : real();
      },
    },
  };
  return dest;
}

/** One behaviour for the next call only, then the honest answer again. */
export function once(fn) {
  let used = false;
  return (...args) => {
    if (used) return args.at(-1)();
    used = true;
    return fn(...args);
  };
}

/** A clock a test moves on, and a holder id that is new for each call. */
export function fakeTime(start = START, prefix = "holder") {
  let now = start;
  let n = 0;
  return {
    clock: () => now,
    holder: () => `${prefix}-${++n}`,
    advance: (ms) => {
      now += ms;
    },
  };
}

const SEVERITY = /\b(?:critical|high|medium|low|none)\b/i;

/** Asserts that `value`, serialised, holds no marker, finding title or severity word. */
export function assertCarriesNothing(value) {
  const said = JSON.stringify(value);
  assert.ok(!said.includes("MARKER-"), "no marker");
  for (const name of NAMES) {
    assert.ok(!said.includes(marker(name)), "no marker");
    for (const [, title] of TEXT[name].matchAll(/^### F[0-9]+ [—-] (.+)$/gm)) {
      assert.ok(!said.includes(title), "no finding title");
    }
  }
  assert.ok(!SEVERITY.test(said), "no severity");
}
