// Delivery calls run concurrently over one fake store and one fake Reporting
// destination, with every adapter call held at a gate a seeded random
// scheduler opens, and faults and lease expiry drawn from the same seed.
// After every step: no part has more than one create that was not refused, and
// no call has answered `delivered` without a full read-back after the last
// create and a passing check after that read-back.
// Static: it reads tracked fixtures and starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { DELIVERY_LEASE_MS, deliveryPublisher } from "../cli/src/security/audit-delivery.mjs";
import {
  DESTINATION,
  START,
  STOPPED,
  SUBJECT,
  assertCarriesNothing,
  executionOf,
  fakeDestination,
  fakeStore,
} from "./audit-delivery-fakes.mjs";

const SEED = 0x5eed;
const SCENARIOS = 1000;

// mulberry32: small, fast, and the same sequence on every platform.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function scenario(rand) {
  const pick = (items) => items[Math.floor(rand() * items.length)];
  const chance = (p) => rand() < p;
  const [subject, parts] = pick([
    [SUBJECT["full-medium"], ["execution", "report"]],
    [SUBJECT["pr-introduced"], ["report", "execution"]],
    [SUBJECT["full-clean"], ["execution"]],
    [STOPPED, ["execution"]],
  ]);
  const store = fakeStore();
  const dest = fakeDestination();
  let now = START;
  const waiting = [];
  const gate = () => new Promise((resolve) => waiting.push(resolve));
  // Every destination call, in the order it was answered, with who made it.
  const events = [];
  let delivery;

  const recordOf = (args) => ({
    delivery: args.delivery,
    part: args.part,
    digest: args.digest,
    version: 1,
    writer: "publisher",
  });
  // The destination's own faults: answers lost, unreadable reads, definite refusals.
  dest.behave.check = async (real) => {
    await gate();
    if (chance(0.05)) throw new Error("unreadable");
    return real();
  };
  dest.behave.probe = async (args, real) => {
    await gate();
    if (chance(0.05)) throw new Error("unreadable");
    return real(args);
  };
  dest.behave.create = async (args, real) => {
    await gate();
    const fault = pick(["created", "created", "created", "lands-throws", "throws", "refused"]);
    if (fault === "refused") return { outcome: "refused" };
    if (fault === "throws") throw new Error("lost before it was sent");
    dest.write(recordOf(args));
    if (fault === "lands-throws") throw new Error("the response was lost");
    return { outcome: "created" };
  };
  store.behave.get = async (key, real) => {
    await gate();
    if (chance(0.03)) throw new Error("store unavailable");
    return real();
  };
  store.behave.put = async (key, value, expect, real) => {
    await gate();
    const fault = pick(["honest", "honest", "honest", "honest", "honest", "throws", "lands"]);
    if (fault === "throws") throw new Error("not written");
    const wrote = real();
    if (fault === "lands") throw new Error("written, but the answer was lost");
    return wrote;
  };

  // Each call gets its own adapters over the shared store and destination, so
  // every event names the call that made it.
  function caller(who) {
    const log = (kind, part, answer) => events.push({ who, kind, part, answer });
    const destination = {
      async check() {
        try {
          const answer = await dest.adapter.check();
          log("check", null, answer.id === DESTINATION && answer.boundary === "approved");
          return answer;
        } catch (e) {
          log("check", null, false);
          throw e;
        }
      },
      async probe(args) {
        try {
          const answer = await dest.adapter.probe(args);
          log("probe", args.part, answer.found === "one");
          return answer;
        } catch (e) {
          log("probe", args.part, false);
          throw e;
        }
      },
      // Logged when sent, so that a probe after it is after the create.
      async create(args) {
        const event = { who, kind: "create", part: args.part, answer: "sent" };
        events.push(event);
        const answer = await dest.adapter.create(args);
        if (answer?.outcome === "refused") event.answer = "refused";
        return answer;
      },
    };
    let n = 0;
    return deliveryPublisher({
      store,
      destination,
      clock: () => now,
      holder: () => `${who}-${++n}`,
    });
  }

  let made = 0;
  const request = { execution: executionOf(subject), destination: DESTINATION, subject, parts };
  const receipts = new Set();

  function assertAtMostOneCreate() {
    for (const part of parts) {
      const sent = events.filter(
        (e) => e.kind === "create" && e.part === part && e.answer === "sent",
      );
      assert.ok(sent.length <= 1, `at most one create of ${part} that was not refused`);
      assert.ok(dest.records.size <= parts.length);
      for (const found of dest.records.values()) assert.ok(found.length <= 1, "one record");
    }
  }

  // A call's `delivered` stands only on its own probes, each matching after the
  // part's last create, and its own passing check after all of them.
  function assertReadBack(who, answer) {
    if (answer.status !== "delivered") return;
    receipts.add(JSON.stringify(answer.receipt));
    assert.equal(receipts.size, 1, "one receipt for one delivery");
    let after = -1;
    for (const part of parts) {
      const records = dest.records.get(`${answer.receipt.delivery}/${part}`) ?? [];
      assert.equal(records.length, 1, `${part} is in the destination`);
      const lastCreate = events.findLastIndex((e) => e.kind === "create" && e.part === part);
      const readBack = events.findLastIndex(
        (e, i) =>
          i > lastCreate && e.who === who && e.kind === "probe" && e.part === part && e.answer,
      );
      assert.ok(readBack > lastCreate, `${who} read ${part} back after its last create`);
      after = Math.max(after, readBack);
    }
    assert.ok(
      events.some((e, i) => i > after && e.who === who && e.kind === "check" && e.answer),
      `${who} checked the destination after its read-back`,
    );
  }

  async function run(count) {
    const calls = [];
    let open = 0;
    const settled = [];
    for (let i = 0; i < count; i++) {
      const who = `c${++made}`;
      const pub = caller(who);
      const call = chance(0.15)
        ? pub.cancel(delivery ?? "0".repeat(64))
        : pub.deliver({ ...request, ...(chance(0.5) ? { cause: "recovery" } : {}) });
      open++;
      calls.push(
        call.then((answer) => {
          open--;
          assertCarriesNothing(answer);
          assertReadBack(who, answer);
          if (answer.status === "delivered") delivery = answer.receipt.delivery;
          settled.push(answer);
        }),
      );
    }
    let idle = 0;
    while (open > 0) {
      await settle();
      if (waiting.length === 0) {
        assert.ok(++idle < 50, "a call is stuck outside the gates");
        continue;
      }
      idle = 0;
      waiting.splice(Math.floor(rand() * waiting.length), 1)[0]();
      if (chance(0.1)) now += Math.floor(rand() * DELIVERY_LEASE_MS);
      await settle();
      assertAtMostOneCreate();
      for (const value of store.data.values()) assertCarriesNothing(value);
    }
    await Promise.all(calls);
    return settled;
  }

  return { run, store, dest, events };
}

test("random interleavings never make a second create or a delivered without read-back", async () => {
  const rand = random(SEED);
  const outcomes = new Map();
  for (let s = 0; s < SCENARIOS; s++) {
    const world = scenario(rand);
    // A burst of racing calls, then later calls that recover or replay.
    for (const count of [1 + Math.floor(rand() * 3), 1 + Math.floor(rand() * 3), 2]) {
      for (const answer of await world.run(count)) {
        const key = answer.reason ? `${answer.status}:${answer.reason}` : answer.status;
        outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
      }
    }
  }
  // The seed reaches the outcomes that matter, so the properties are tested on them.
  for (const key of [
    "delivered",
    "in-progress",
    "cancelled",
    "pending:write-unconfirmed",
    "pending:write-refused",
    "pending:store-unavailable",
    "pending:destination-unreadable",
  ]) {
    assert.ok(outcomes.has(key), `the seed reaches ${key}`);
  }
});
