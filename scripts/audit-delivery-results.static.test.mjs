// The Execution facts in a delivery, the no-result subjects, the one kind of
// replacement and the call that only looks, over a fake store and a fake
// Reporting destination: no receipt is ever given without a valid result.
// Static: it reads tracked fixtures and starts nothing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import {
  checkpointKey,
  deliveryDigest,
  deliveryIdentity,
  deliveryPublisher,
  factsFault,
  isNoResult,
  noResultSubject,
  subjectDigest,
} from "../cli/src/security/audit-delivery.mjs";
import { serialise } from "../cli/src/security/audit-payload.mjs";
import {
  DESTINATION,
  FACTS,
  STOPPED,
  SUBJECT,
  assertCarriesNothing,
  executionOf,
  fakeDestination,
  fakeStore,
  fakeTime,
} from "./audit-delivery-fakes.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";

const CLEAN = SUBJECT["full-clean"];
const MEDIUM = SUBJECT["full-medium"];
const NONE = noResultSubject("nothing-handed-over");
const REFUSED = noResultSubject("transfer-refused");
const OTHER_FACTS = { ...FACTS, run: { id: "host-run-7", attempt: 2 } };
// The parts the destination gives each subject; its own suites check its `deliveryParts`.
const deliveryParts = (s) =>
  Object.hasOwn(s, "refusal") || s.report.findings.length === 0
    ? ["execution"]
    : ["execution", "report"];
const schema = (name) => JSON.parse(readFileSync(join(ROOT, `cli/${name}.schema.json`), "utf8"));

// One delivery's world. Every subject is for the same execution, so a later
// call with another subject is the same delivery judged differently.
function world({ store = fakeStore(), dest = fakeDestination(), time = fakeTime() } = {}) {
  const pub = deliveryPublisher({
    store,
    destination: dest.adapter,
    clock: time.clock,
    holder: time.holder,
  });
  const execution = executionOf(MEDIUM);
  const delivery = deliveryIdentity(execution, DESTINATION);
  const request = (subject, facts = FACTS) => ({
    execution,
    destination: DESTINATION,
    subject,
    facts,
    parts: deliveryParts(subject),
  });
  const w = {
    store,
    dest,
    time,
    pub,
    execution,
    delivery,
    request,
    deliver: async (subject, facts) => seen(await pub.deliver(request(subject, facts)), w),
    look: async () =>
      seen(await pub.deliver({ execution, destination: DESTINATION, look: true }), w),
    cancel: async () => seen(await pub.cancel(delivery), w),
    cp: () => store.data.get(checkpointKey(delivery)),
    creates: () => dest.log.filter((c) => c.startsWith("create:")),
    records: (part = "execution") => dest.at(delivery, part),
  };
  return w;
}

function seen(answer, w) {
  assertCarriesNothing(answer);
  if (w.cp()) assertCarriesNothing(w.cp());
  return answer;
}

const unreadable = () => {
  throw new Error("unreadable");
};

// The destination cannot be read for one call: the digest is stored, nothing is written.
async function storedUnwritten(w, subject, facts) {
  w.dest.behave.probe = unreadable;
  const got = await w.deliver(subject, facts);
  w.dest.behave = {};
  assert.deepEqual(got, { status: "pending", reason: "destination-unreadable" });
  assert.equal(w.cp().state, "reserved");
  assert.equal(w.creates().length, 0);
}

function noReceipt(w) {
  const cp = w.cp();
  assert.equal(cp.state, "writing");
  assert.deepEqual(cp.parts, [{ part: "execution", status: "confirmed" }]);
  assert.equal(cp.holder, null);
  assert.equal(cp.lease, null);
  assert.ok(!Object.hasOwn(cp, "receipt"), "no receipt");
}

test("noResultSubject gives the two subjects without a completion, frozen, and nothing else", () => {
  const s = schema("delivery-no-result");
  for (const reason of ["nothing-handed-over", "transfer-refused"]) {
    const subject = noResultSubject(reason);
    assert.deepEqual(subject, { version: 1, refusal: { part: "execution", reason } });
    assert.ok(Object.isFrozen(subject) && Object.isFrozen(subject.refusal));
    assert.deepEqual(problems(s, subject), []);
    assert.ok(isNoResult(subject));
    assert.deepEqual(deliveryParts(subject), ["execution"]);
  }
  for (const reason of ["run-not-completed", "lost", undefined, ""]) {
    assert.throws(() => noResultSubject(reason), { message: "not a no-result reason" });
  }
  for (const bad of [
    { version: 1, refusal: { part: "run", reason: "transfer-refused" } },
    { version: 1, refusal: { part: "execution", reason: "run-not-completed" } },
    { version: 1, refusal: { part: "execution", reason: "transfer-refused", x: 1 } },
    { version: 1, refusal: { part: "execution", reason: "transfer-refused" }, x: 1 },
    { version: 2, refusal: { part: "execution", reason: "transfer-refused" } },
  ]) {
    assert.notDeepEqual(problems(s, bad), [], JSON.stringify(bad));
  }
  assert.ok(!isNoResult(STOPPED) && !isNoResult(MEDIUM));
});

test("a no-result subject is refused with a report part, or when it is not one of the two", async () => {
  const w = world();
  const parts = await w.pub.deliver({ ...w.request(NONE), parts: ["execution", "report"] });
  assert.deepEqual(parts, { status: "refused", reason: "parts-mismatch" });
  const other = { version: 1, refusal: { part: "execution", reason: "run-not-completed" } };
  const got = await w.pub.deliver({ ...w.request(NONE), subject: other });
  assert.deepEqual(got, { status: "refused", reason: "input-invalid" });
  assert.equal(w.store.puts(), 0);
});

test("the facts: each accepted, each refused alone, and no other key", () => {
  assert.equal(factsFault(FACTS), null);
  const good = [
    { ...FACTS, run: { id: "a", attempt: 1 } },
    { ...FACTS, run: { id: `A${"b".repeat(127)}`, attempt: Number.MAX_SAFE_INTEGER } },
    { ...FACTS, harness: "codex" },
    { ...FACTS, harness: "custom:my.harness-1" },
    { ...FACTS, harness: "a-harness-not-yet-listed" },
    { ...FACTS, kit: "1.0.0" },
    { ...FACTS, kit: "12.3.4-rc.10" },
    { ...FACTS, usage: { state: "known", tokens: 0 } },
    { ...FACTS, usage: { state: "unknown" } },
  ];
  for (const facts of good) assert.equal(factsFault(facts), null, JSON.stringify(facts));
  const bad = [
    { ...FACTS, run: { id: "", attempt: 1 } },
    { ...FACTS, run: { id: `A${"b".repeat(128)}`, attempt: 1 } },
    { ...FACTS, run: { id: "-a", attempt: 1 } },
    { ...FACTS, run: { id: "a", attempt: 0 } },
    { ...FACTS, run: { id: "a", attempt: 1.5 } },
    { ...FACTS, run: { id: "a", attempt: 2 ** 53 } },
    { ...FACTS, run: { id: "a" } },
    { ...FACTS, run: { id: "a", attempt: 1, x: 1 } },
    { ...FACTS, harness: "Claude Code" },
    { ...FACTS, harness: "custom:" },
    { ...FACTS, harness: 1 },
    { ...FACTS, kit: "v1.0.0" },
    { ...FACTS, kit: "1.0" },
    { ...FACTS, kit: "1.0.0-gamma.1" },
    { ...FACTS, usage: { state: "known" } },
    { ...FACTS, usage: { state: "known", tokens: -1 } },
    { ...FACTS, usage: { state: "known", tokens: 1.5 } },
    { ...FACTS, usage: { state: "unknown", tokens: 1 } },
    { ...FACTS, usage: { state: "other" } },
    { ...FACTS, key: "sha256:" },
    { run: FACTS.run, harness: FACTS.harness, kit: FACTS.kit },
    null,
    [],
  ];
  for (const facts of bad) assert.equal(factsFault(facts), "input-invalid", JSON.stringify(facts));
});

test("deliver refuses a request without facts, or with facts that do not fit, and writes nothing", async () => {
  const w = world();
  const { facts, ...noFacts } = w.request(MEDIUM);
  assert.deepEqual(await w.pub.deliver(noFacts), { status: "refused", reason: "input-invalid" });
  const bad = { ...w.request(MEDIUM), facts: { ...facts, kit: "v1.0.0" } };
  assert.deepEqual(await w.pub.deliver(bad), { status: "refused", reason: "input-invalid" });
  assert.equal(w.store.puts(), 0);
  assert.equal(w.dest.log.length, 0);
});

test("the digest is over serialise({ version: 1, facts, subject }); the subject digest stays its own", () => {
  for (const subject of [CLEAN, MEDIUM, STOPPED, NONE, REFUSED]) {
    const bytes = serialise({ version: 1, facts: FACTS, subject });
    assert.deepEqual(deliveryDigest(FACTS, subject), {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    });
    assert.notDeepEqual(deliveryDigest(FACTS, subject), subjectDigest(subject));
    assert.notDeepEqual(deliveryDigest(FACTS, subject), deliveryDigest(OTHER_FACTS, subject));
  }
});

test("each opened subject delivers once with its receipt, the facts in its digest", async () => {
  for (const subject of [CLEAN, MEDIUM, STOPPED]) {
    const w = world();
    const got = await w.deliver(subject);
    assert.equal(got.status, "delivered");
    assert.equal(w.cp().digest.sha256, deliveryDigest(FACTS, subject).sha256);
    assert.equal(w.records()[0].digest, deliveryDigest(FACTS, subject).sha256);
    assert.deepEqual(await w.deliver(subject), got, "a repeat gives the stored receipt");
    assert.equal(w.creates().length, deliveryParts(subject).length, "and creates nothing more");
  }
});

test("other facts on a repeat are refused digest-mismatch, with none and with a transfer that opens", async () => {
  for (const subject of [NONE, CLEAN, MEDIUM, STOPPED]) {
    const w = world();
    await w.deliver(subject);
    const before = serialise(w.cp());
    const got = await w.deliver(subject, OTHER_FACTS);
    assert.deepEqual(got, { status: "refused", reason: "digest-mismatch" });
    assert.ok(serialise(w.cp()).equals(before), "the checkpoint is unchanged");
    assert.equal(w.records().length, 1);
  }
});

test("a no-result subject is written once, read back, and never given a receipt; a repeat answers the same", async () => {
  for (const subject of [NONE, REFUSED]) {
    const w = world();
    assert.deepEqual(await w.deliver(subject), { status: "pending", reason: "no-receipt" });
    noReceipt(w);
    assert.equal(w.records().length, 1);
    const log = w.dest.log.splice(0);
    assert.deepEqual(log.slice(-2), ["probe:execution", "check"], "check() after the read-back");
    for (let n = 0; n < 2; n += 1) {
      assert.deepEqual(await w.deliver(subject), { status: "pending", reason: "no-receipt" });
      noReceipt(w);
    }
    assert.deepEqual(w.creates(), [], "a repeat creates nothing");
    assert.equal(w.records().length, 1);
  }
});

test("a no-result subject whose check() after the read-back fails stores no confirmation", async () => {
  for (const [check, answer] of [
    [unreadable, { status: "pending", reason: "destination-unreadable" }],
    [
      () => ({ id: DESTINATION, boundary: "changed" }),
      { status: "suspended", reason: "destination-changed" },
    ],
  ]) {
    const w = world();
    let checks = 0;
    // The first check() is before the create; the second is after it.
    w.dest.behave.check = (real) => (++checks >= 3 ? check() : real());
    assert.deepEqual(await w.deliver(NONE), answer);
    assert.ok(!Object.hasOwn(w.cp(), "receipt"));
    assert.notEqual(w.cp().state, "verified");
  }
});

test("with the checkpoint lost and the entry found, a no-result delivery is suspended, an opened one delivered", async () => {
  for (const subject of [NONE, REFUSED]) {
    const w = world();
    await w.deliver(subject);
    const lost = world({ dest: w.dest });
    assert.deepEqual(await lost.deliver(subject), {
      status: "suspended",
      reason: "ownership-uncertain",
    });
    assert.ok(!Object.hasOwn(lost.cp(), "receipt"));
    assert.equal(lost.records().length, 1);
    assert.deepEqual(await lost.deliver(subject), { status: "refused", reason: "suspended" });
  }
  const w = world();
  await w.deliver(STOPPED);
  const lost = world({ dest: w.dest });
  assert.equal((await lost.deliver(STOPPED)).status, "delivered");
});

test("cancel of a no-result delivery never leads to a receipt, in any state", async () => {
  // reserved, then cancelled
  const a = world();
  await storedUnwritten(a, NONE);
  assert.deepEqual(await a.cancel(), { status: "cancelled" });
  assert.deepEqual(await a.cancel(), { status: "cancelled" });
  assert.deepEqual(await a.deliver(NONE), { status: "pending", reason: "no-receipt" });
  noReceipt(a);
  // writing, confirmed
  assert.deepEqual(await a.cancel(), { status: "pending", reason: "cancel-after-write" });
  noReceipt(a);
  // writing, intended and unconfirmed
  const b = world();
  b.dest.behave.create = () => ({ outcome: "unknown" });
  b.dest.behave.probe = (args, real) =>
    b.dest.log.includes("create:execution") ? { found: "none" } : real();
  assert.deepEqual(await b.deliver(REFUSED), { status: "pending", reason: "write-unconfirmed" });
  assert.deepEqual(await b.cancel(), { status: "pending", reason: "cancel-after-write" });
  // suspended
  const c = world();
  await c.deliver(NONE);
  const lost = world({ dest: c.dest });
  await lost.deliver(NONE);
  assert.deepEqual(await lost.cancel(), { status: "refused", reason: "suspended" });
  for (const w of [a, b, lost]) assert.ok(!Object.hasOwn(w.cp(), "receipt"));
});

test("the look has its own form; a request with neither a subject nor that form stays input-invalid", async () => {
  const w = world();
  await w.deliver(NONE);
  const base = { execution: w.execution, destination: DESTINATION };
  const before = w.store.puts();
  for (const bad of [
    base,
    { ...base, parts: ["execution"] },
    { ...base, facts: FACTS, parts: ["execution"] },
    { ...base, look: false },
    { ...base, look: "true" },
    { ...base, look: true, subject: NONE },
    { ...base, look: true, facts: FACTS },
    { ...base, look: true, parts: ["execution"] },
    { ...base, look: true, destination: 0 },
    { ...base, look: true, cause: "other" },
    { ...base, look: true, execution: { ...w.execution, version: 2 } },
  ]) {
    const got = await w.pub.deliver(bad);
    assert.equal(got.status, "refused", JSON.stringify(bad));
  }
  assert.equal(w.store.puts(), before, "nothing is stored");
});

test("a look in writing takes the lease, probes and runs check(), creates nothing and gives no receipt", async () => {
  for (const subject of [NONE, REFUSED]) {
    const w = world();
    await w.deliver(subject);
    const attempts = w.cp().attempts.length;
    w.dest.log.length = 0;
    assert.deepEqual(await w.look(), { status: "pending", reason: "look-only" });
    assert.equal(w.cp().attempts.length, attempts + 1, "it took the lease");
    assert.ok(w.dest.log.includes("check"), "it ran check()");
    assert.ok(
      w.dest.log.some((c) => c.startsWith("probe:")),
      "it probed",
    );
    assert.deepEqual(w.creates(), []);
    assert.equal(w.cp().state, "writing");
    assert.equal(w.cp().holder, null, "it gave the lease back");
    assert.ok(!Object.hasOwn(w.cp(), "receipt"));
  }
});

test("a look over a write still unconfirmed answers as any call does, and creates nothing", async () => {
  const w = world();
  w.dest.behave.create = (args, real) => (args.part === "report" ? { outcome: "unknown" } : real());
  assert.deepEqual(await w.deliver(MEDIUM), { status: "pending", reason: "write-unconfirmed" });
  w.dest.behave = {};
  const creates = w.creates().length;
  assert.deepEqual(await w.look(), { status: "pending", reason: "write-unconfirmed" });
  assert.equal(w.creates().length, creates);
  assert.equal(w.cp().state, "writing");
  // Once the late report is found, a look confirms it and still gives no receipt.
  w.dest.write({
    delivery: w.delivery,
    part: "report",
    digest: w.cp().digest.sha256,
    version: 1,
    writer: "publisher",
  });
  assert.deepEqual(await w.look(), { status: "pending", reason: "look-only" });
  assert.deepEqual(
    w.cp().parts.map((p) => p.status),
    ["confirmed", "confirmed"],
  );
  assert.ok(!Object.hasOwn(w.cp(), "receipt"));
  assert.equal(w.creates().length, creates);
  assert.equal((await w.deliver(MEDIUM)).status, "delivered", "a call with the transfer verifies");
});

test("a look sees a changed boundary, an unreadable destination, a lost record and another holder", async () => {
  const cases = [
    [(w) => (w.dest.boundary = "changed"), { status: "suspended", reason: "destination-changed" }],
    [
      (w) => (w.dest.behave.check = unreadable),
      { status: "pending", reason: "destination-unreadable" },
    ],
    [
      (w) => (w.dest.behave.probe = unreadable),
      { status: "pending", reason: "destination-unreadable" },
    ],
    [(w) => w.dest.records.clear(), { status: "suspended", reason: "record-missing" }],
  ];
  for (const [change, answer] of cases) {
    const w = world();
    await w.deliver(NONE);
    change(w);
    assert.deepEqual(await w.look(), answer);
    assert.deepEqual(w.creates().slice(1), []);
  }
  const w = world();
  await w.deliver(NONE);
  const cp = w.cp();
  w.store.data.set(checkpointKey(w.delivery), {
    ...cp,
    holder: "another",
    lease: w.time.clock() + 60_000,
    revision: cp.revision + 1,
  });
  assert.deepEqual(await w.look(), { status: "in-progress" });
});

test("a look outside writing stores nothing: pending, or suspended as today", async () => {
  const none = world();
  assert.deepEqual(await none.look(), { status: "pending", reason: "look-only" });
  assert.equal(none.store.puts(), 0);
  const reserved = world();
  await storedUnwritten(reserved, MEDIUM);
  const puts = reserved.store.puts();
  assert.deepEqual(await reserved.look(), { status: "pending", reason: "look-only" });
  assert.equal(reserved.store.puts(), puts);
  const verified = world();
  await verified.deliver(MEDIUM);
  const before = serialise(verified.cp());
  assert.deepEqual(await verified.look(), { status: "pending", reason: "look-only" });
  assert.ok(serialise(verified.cp()).equals(before));
  const suspended = world();
  await suspended.deliver(NONE);
  const lost = world({ dest: suspended.dest });
  await lost.deliver(NONE);
  assert.deepEqual(await lost.look(), { status: "refused", reason: "suspended" });
});

test("a transfer refused for good replaces an opened digest that wrote nothing, and leaves one entry", async () => {
  for (const opened of [CLEAN, MEDIUM, STOPPED]) {
    const w = world();
    await storedUnwritten(w, opened);
    assert.deepEqual(await w.deliver(REFUSED), { status: "pending", reason: "no-receipt" });
    assert.equal(w.cp().digest.sha256, deliveryDigest(FACTS, REFUSED).sha256);
    assert.deepEqual(w.cp().digest, deliveryDigest(FACTS, REFUSED));
    noReceipt(w);
    assert.equal(w.records().length, 1);
    assert.equal(w.records("report").length, 0);
    assert.equal(w.records()[0].digest, deliveryDigest(FACTS, REFUSED).sha256);
  }
});

test("a transfer that opens again replaces its own refusal, and gets the entry and receipt it would have had", async () => {
  for (const opened of [CLEAN, MEDIUM, STOPPED]) {
    const w = world();
    await storedUnwritten(w, REFUSED);
    const got = await w.deliver(opened);
    assert.equal(got.status, "delivered");
    assert.equal(w.cp().digest.sha256, deliveryDigest(FACTS, opened).sha256);
    assert.deepEqual(
      w.cp().parts.map((p) => p.part),
      deliveryParts(opened),
    );
    assert.equal(w.records().length, 1);
    assert.equal(w.records()[0].digest, deliveryDigest(FACTS, opened).sha256);
    const first = world();
    const { confirmed, ...atFirst } = (await first.deliver(opened)).receipt;
    const { confirmed: later, ...replaced } = got.receipt;
    assert.ok(Number.isInteger(confirmed) && Number.isInteger(later));
    assert.deepEqual(replaced, atFirst, "the receipt it would have had, but for its time");
    assert.deepEqual(w.records(), first.records(), "the entry it would have had");
  }
});

test("both replacements hold from cancelled, and after a create refused and not found", async () => {
  for (const [first, then, status] of [
    [MEDIUM, REFUSED, "pending"],
    [REFUSED, MEDIUM, "delivered"],
  ]) {
    const cancelled = world();
    await storedUnwritten(cancelled, first);
    assert.deepEqual(await cancelled.cancel(), { status: "cancelled" });
    assert.equal((await cancelled.deliver(then)).status, status);
    assert.equal(cancelled.records().length, 1);

    const refusedCreate = world();
    refusedCreate.dest.behave.create = () => ({ outcome: "refused" });
    refusedCreate.dest.behave.probe = (args, real) => real();
    assert.deepEqual(await refusedCreate.deliver(first), {
      status: "pending",
      reason: "write-refused",
    });
    assert.equal(refusedCreate.cp().state, "reserved");
    refusedCreate.dest.behave = {};
    assert.equal((await refusedCreate.deliver(then)).status, status);
    assert.equal(refusedCreate.records().length, 1);
    assert.equal(refusedCreate.records()[0].digest, deliveryDigest(FACTS, then).sha256);
  }
});

test("a replacement takes the lease like any call: another holder's live lease is in-progress", async () => {
  const w = world();
  await storedUnwritten(w, MEDIUM);
  const cp = w.cp();
  w.store.data.set(checkpointKey(w.delivery), {
    ...cp,
    holder: "another",
    lease: w.time.clock() + 60_000,
    revision: cp.revision + 1,
  });
  const before = serialise(w.cp());
  assert.deepEqual(await w.deliver(REFUSED), { status: "in-progress" });
  assert.ok(serialise(w.cp()).equals(before), "nothing is replaced");
  assert.deepEqual(w.creates(), []);
});

test("a first holder whose lease ran out sends nothing once the subject was replaced", async () => {
  const w = world();
  let holdAt = null;
  // The first call stops before its create: it takes the lease, then its check() waits.
  w.dest.behave.check = () =>
    new Promise((resolve) => {
      holdAt = resolve;
    });
  const first = w.pub.deliver(w.request(MEDIUM));
  while (holdAt === null) await new Promise((r) => setImmediate(r));
  w.dest.behave = {};
  w.time.advance(11 * 60 * 1000);
  assert.deepEqual(await w.deliver(REFUSED), { status: "pending", reason: "no-receipt" });
  holdAt({ id: DESTINATION, boundary: "approved" });
  assert.deepEqual(await first, { status: "in-progress" });
  assert.deepEqual(w.creates(), ["create:execution"], "only the second call created");
  assert.equal(w.records()[0].digest, deliveryDigest(FACTS, REFUSED).sha256);
});

test("no pair of digests that rule 3 does not name is replaced", async () => {
  const cases = [
    // nothing handed over is never replaced, by a refusal or an opened transfer
    [NONE, REFUSED, FACTS],
    [NONE, MEDIUM, FACTS],
    [NONE, STOPPED, FACTS],
    // an opened subject is not replaced by another, nor by nothing handed over
    [MEDIUM, CLEAN, FACTS],
    [MEDIUM, NONE, FACTS],
    [CLEAN, STOPPED, FACTS],
    // a refusal taken with other facts is not replaced by an opened subject
    [REFUSED, MEDIUM, OTHER_FACTS],
    // nor by nothing handed over
    [REFUSED, NONE, FACTS],
  ];
  for (const [first, then, facts] of cases) {
    const w = world();
    await storedUnwritten(w, first, facts);
    const before = serialise(w.cp());
    assert.deepEqual(await w.deliver(then), {
      status: "refused",
      reason: "digest-mismatch",
    });
    assert.ok(serialise(w.cp()).equals(before), "nothing is replaced");
    assert.deepEqual(w.creates(), []);
  }
  // A refusal with the same facts over an opened subject stored with other facts is replaced:
  // the refusal may be taken over any digest but the one of nothing handed over.
  const w = world();
  await storedUnwritten(w, MEDIUM, OTHER_FACTS);
  assert.deepEqual(await w.deliver(REFUSED), { status: "pending", reason: "no-receipt" });
  // A refusal over nothing handed over with other facts is a digest the rule allows too.
  const x = world();
  await storedUnwritten(x, NONE, OTHER_FACTS);
  assert.deepEqual(await x.deliver(REFUSED), { status: "pending", reason: "no-receipt" });
});

test("from writing nothing is replaced: a refused transfer, or one that opens over its refusal, only looks", async () => {
  // A payload whose entry was written; the key is then revoked.
  const a = world();
  a.dest.behave.create = (args, real) => (args.part === "report" ? { outcome: "unknown" } : real());
  a.dest.behave.probe = (args, real) => (args.part === "report" ? { found: "none" } : real());
  await a.deliver(MEDIUM);
  a.dest.behave = {};
  const digest = a.cp().digest;
  assert.deepEqual(await a.deliver(REFUSED), { status: "pending", reason: "write-unconfirmed" });
  assert.deepEqual(a.cp().digest, digest);
  assert.deepEqual(a.creates(), ["create:execution", "create:report"]);
  // Nothing handed over is another subject: digest-mismatch.
  assert.deepEqual(await a.deliver(NONE), { status: "refused", reason: "digest-mismatch" });
  // A refusal recorded; the transfer opens again.
  const b = world();
  await b.deliver(REFUSED);
  for (const opened of [CLEAN, MEDIUM, STOPPED]) {
    assert.deepEqual(await b.deliver(opened), { status: "pending", reason: "look-only" });
  }
  noReceipt(b);
  assert.equal(b.records().length, 1);
  // After nothing handed over, a genuine transfer is refused digest-mismatch.
  const c = world();
  await c.deliver(NONE);
  assert.deepEqual(await c.deliver(MEDIUM), { status: "refused", reason: "digest-mismatch" });
  assert.equal(c.records().length, 1);
});

test("from verified and suspended nothing is replaced, also when the earlier write lands late", async () => {
  const v = world();
  await v.deliver(CLEAN);
  const before = serialise(v.cp());
  assert.deepEqual(await v.deliver(REFUSED), { status: "refused", reason: "digest-mismatch" });
  assert.deepEqual(await v.deliver(NONE), { status: "refused", reason: "digest-mismatch" });
  assert.ok(serialise(v.cp()).equals(before));
  // An entry written late after a lost answer, then the folder lost: suspended.
  const s = world();
  let late = null;
  s.dest.behave.create = (args, real) => {
    late = real;
    return { outcome: "unknown" };
  };
  s.dest.behave.probe = () => ({ found: "none" });
  assert.deepEqual(await s.deliver(MEDIUM), { status: "pending", reason: "write-unconfirmed" });
  s.dest.behave = {};
  late();
  const lost = world({ dest: s.dest });
  // The late entry holds the opened digest, so the refusal finds another content.
  assert.deepEqual(await lost.deliver(REFUSED), {
    status: "suspended",
    reason: "content-incompatible",
  });
  for (const subject of [REFUSED, MEDIUM, CLEAN]) {
    assert.deepEqual(await lost.deliver(subject), { status: "refused", reason: "suspended" });
  }
  assert.equal(lost.records().length, 1);
  assert.ok(!Object.hasOwn(lost.cp(), "receipt"));
  // The original `writing` checkpoint, once the late write landed.
  assert.equal(s.cp().state, "writing");
  const digest = s.cp().digest;
  assert.deepEqual(await s.deliver(REFUSED), { status: "pending", reason: "look-only" });
  for (const subject of [NONE, CLEAN]) {
    assert.deepEqual(await s.deliver(subject), { status: "refused", reason: "digest-mismatch" });
  }
  // The look's probe finds the late entry and confirms it; nothing is replaced.
  assert.equal(s.cp().state, "writing");
  assert.deepEqual(s.cp().digest, digest, "nothing is replaced in writing");
  assert.deepEqual(s.cp().parts, [
    { part: "execution", status: "confirmed" },
    { part: "report", status: "planned" },
  ]);
  assert.ok(!Object.hasOwn(s.cp(), "receipt"));
  assert.deepEqual(s.creates(), ["create:execution"], "no entry is created again");
  // Its own subject completes it; then, in `verified`, nothing is replaced either.
  assert.equal((await s.deliver(MEDIUM)).status, "delivered");
  const verified = serialise(s.cp());
  for (const subject of [REFUSED, NONE, CLEAN]) {
    assert.deepEqual(await s.deliver(subject), { status: "refused", reason: "digest-mismatch" });
  }
  assert.ok(serialise(s.cp()).equals(verified), "nothing is replaced in verified");
  assert.equal(s.records().length, 1);
  assert.equal(s.records()[0].digest, deliveryDigest(FACTS, MEDIUM).sha256);
});

test("the facts schema: each row accepts a value and refuses one, and no other key is allowed", () => {
  const s = schema("delivery-execution-facts");
  const good = {
    version: 1,
    execution: executionOf(MEDIUM),
    destination: DESTINATION,
    key: `sha256:${"a".repeat(64)}`,
    ...structuredClone(FACTS),
    handover: { state: "transfer", size: 65536, sha256: "b".repeat(64) },
  };
  assert.deepEqual(problems(s, good), []);
  assert.deepEqual(problems(s, { ...good, handover: { state: "none" } }), []);
  assert.deepEqual(Object.keys(s.properties).sort(), Object.keys(good).sort());
  assert.deepEqual([...s.required].sort(), Object.keys(good).sort());
  const rows = {
    version: [1, 2],
    execution: [executionOf(SUBJECT["pr-introduced"]), { ...executionOf(MEDIUM), execution: "" }],
    destination: [1, "9001"],
    key: [`sha256:${"c".repeat(64)}`, "c".repeat(64)],
    run: [
      { id: "a.b:c-d_e", attempt: 3 },
      { id: "a", attempt: "1" },
    ],
    harness: ["custom:x", "Claude"],
    kit: ["2.0.0-alpha.1", "v2.0.0"],
    usage: [{ state: "unknown" }, { state: "known" }],
    handover: [{ state: "none" }, { state: "none", size: 1, sha256: "b".repeat(64) }],
  };
  for (const [key, [accepted, refused]] of Object.entries(rows)) {
    assert.deepEqual(problems(s, { ...good, [key]: accepted }), [], `${key} accepts`);
    assert.notDeepEqual(problems(s, { ...good, [key]: refused }), [], `${key} refuses`);
    const { [key]: _, ...without } = good;
    assert.notDeepEqual(problems(s, without), [], `${key} is required`);
  }
  // There is no key for a reason the job reports.
  for (const extra of [{ reason: "report-refused" }, { refusal: "seal-refused" }]) {
    assert.notDeepEqual(problems(s, { ...good, ...extra }), [], JSON.stringify(extra));
    const handover = { state: "none", ...extra };
    assert.notDeepEqual(
      problems(s, { ...good, handover }),
      [],
      `handover ${JSON.stringify(extra)}`,
    );
  }
  const execution = s.properties.execution;
  const { $schema, title, description, ...identity } = schema("delivery-execution");
  const { description: own, ...repeated } = execution;
  assert.deepEqual(repeated, identity, "execution repeats the Execution identity's schema");
});

test("the facts' kit pattern is TAG_PATTERN without its v", async () => {
  const { TAG_PATTERN } = await import("../cli/src/tags.mjs");
  const kit = new RegExp(schema("delivery-execution-facts").properties.kit.pattern);
  for (const v of [
    "1.0.0",
    "1.2.3-alpha.4",
    "10.0.0-rc.1",
    "1.0.0-beta.25",
    "1.0",
    "1.0.0-gamma.1",
    "1.0.0-beta",
    "01.0.0",
    "1.0.0 ",
  ]) {
    assert.equal(kit.test(v), TAG_PATTERN.test(`v${v}`), v);
  }
});

test("no-receipt gives the lease back in its own write, so a lost release changes nothing", async () => {
  const w = world();
  // A first call writes four times: the lease, the intent, the confirmation and
  // no-receipt. Any later write, as a release would be, is lost.
  w.store.behave.put = (key, value, expect, real) => {
    if (w.store.puts() > 4) throw new Error("store down");
    return real();
  };
  assert.deepEqual(await w.deliver(NONE), { status: "pending", reason: "no-receipt" });
  assert.equal(w.store.puts(), 4);
  noReceipt(w);
});
