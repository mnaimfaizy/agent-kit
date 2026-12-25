// Durable delivery of an audit's subject to a Reporting destination: an
// execution identity, a checkpoint moved only by conditional writes, a probe
// of the destination before any create, and a receipt only after read-back.
// Every adapter is injected; the states, transitions and reasons are in
// docs/design/audit-delivery.md.
// See ADR 0075

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";
import { auditEnvelope, serialise } from "./audit-payload.mjs";
import { contradicts } from "./audit-report.mjs";

const schemaOf = (name) =>
  JSON.parse(readFileSync(new URL(`../../${name}.schema.json`, import.meta.url), "utf8"));
const PAYLOAD_SCHEMA = schemaOf("audit-payload");
const EXECUTION_SCHEMA = schemaOf("delivery-execution");
const INCOMPLETE_SCHEMA = schemaOf("delivery-incomplete-run");
const CHECKPOINT_SCHEMA = schemaOf("delivery-checkpoint");
const RECEIPT_SCHEMA = schemaOf("delivery-receipt");

export const DELIVERY_LEASE_MS = 10 * 60 * 1000;

const PART_NAMES = ["execution", "report"];
const CAUSES = ["delivery", "recovery"];
const HEX64 = /^[0-9a-f]{64}$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v) => Number.isSafeInteger(v) && v >= 1;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function copied(value) {
  try {
    return { value: structuredClone(value) };
  } catch {
    return null;
  }
}

function frozen(value) {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

const result = (status, reason) => frozen(reason === undefined ? { status } : { status, reason });
const refused = (reason) => result("refused", reason);
const pending = (reason) => result("pending", reason);
const suspendedAs = (reason) => result("suspended", reason);
const IN_PROGRESS = result("in-progress");
const CANCELLED = result("cancelled");
const delivered = (receipt) => frozen({ status: "delivered", receipt: structuredClone(receipt) });

// Only a version that is there and is not 1 is unsupported; no version at all is malformed.
function versionFault(v) {
  if (!isObject(v)) return "input-invalid";
  if (v.version === 1) return null;
  return Object.hasOwn(v, "version") ? "version-unsupported" : "input-invalid";
}

/**
 * What is wrong with an execution identity, as `deliver` reads it: `null`, or
 * `input-invalid` or `version-unsupported`.
 * @param {unknown} e
 * @returns {string | null}
 */
export function executionFault(e) {
  const fault = versionFault(e);
  if (fault !== null) return fault;
  if (problems(EXECUTION_SCHEMA, e).length) return "input-invalid";
  return positive(e.source) && (e.mode === "pr") === Object.hasOwn(e, "base")
    ? null
    : "input-invalid";
}

function envelopeAccepted(envelope) {
  try {
    auditEnvelope(envelope);
    return true;
  } catch {
    return false;
  }
}

// What `auditPayload` checks that a stored payload still shows: the schema, the
// envelope's own rules, a completed run, and a report its mode does not contradict.
function subjectFault(s) {
  const fault = versionFault(s);
  if (fault !== null) return fault;
  if (Object.hasOwn(s, "refusal")) {
    const fits =
      !problems(INCOMPLETE_SCHEMA, s).length &&
      envelopeAccepted(s.envelope) &&
      s.envelope.completion.state !== "completed";
    return fits ? null : "input-invalid";
  }
  const fits =
    !problems(PAYLOAD_SCHEMA, s).length &&
    envelopeAccepted(s.envelope) &&
    s.envelope.completion.state === "completed" &&
    !contradicts(s.report, s.envelope.mode);
  return fits ? null : "input-invalid";
}

// The caller names the parts; only their names and counts are the library's.
function partsFit(parts) {
  return (
    Array.isArray(parts) &&
    parts.every((p) => PART_NAMES.includes(p)) &&
    parts.filter((p) => p === "execution").length === 1 &&
    parts.filter((p) => p === "report").length <= 1
  );
}

const sameRun = (execution, envelope) =>
  envelope.source.id === execution.source &&
  envelope.mode === execution.mode &&
  envelope.head === execution.head &&
  envelope.base === execution.base;

/**
 * The incomplete-run subject for an envelope `auditEnvelope` accepts whose run
 * did not complete, frozen. It throws otherwise, naming no value.
 * @param {object} envelope
 * @returns {Readonly<object>}
 */
export function incompleteRunSubject(envelope) {
  const subject = {
    version: 1,
    envelope: copied(envelope)?.value,
    refusal: { part: "run", reason: "run-not-completed" },
  };
  if (subjectFault(subject) !== null) throw new TypeError("the envelope is not an incomplete run");
  return frozen(subject);
}

/**
 * The lower-case hex SHA-256 of a subject's canonical bytes, and their length.
 * @param {object} subject
 * @returns {{ sha256: string, size: number }}
 */
export function subjectDigest(subject) {
  const bytes = serialise(subject);
  return { sha256: sha256(bytes), size: bytes.length };
}

/**
 * The delivery identity: bound to the execution and the destination, not to the
 * digest, so other content for the same delivery is a conflict and not a second delivery.
 * @param {object} execution the execution identity
 * @param {number} destination the Reporting destination's numeric id
 * @returns {string}
 */
export function deliveryIdentity(execution, destination) {
  return sha256(serialise({ version: 1, execution, destination }));
}

/** @param {string} delivery */
export const checkpointKey = (delivery) => `audit-delivery-${delivery}`;

function checkRequest(request) {
  const copy = copied(request);
  if (copy === null || !isObject(copy.value)) return { refusal: "input-invalid" };
  const { execution, destination, subject, parts, cause, ...rest } = copy.value;
  if (Object.keys(rest).length) return { refusal: "input-invalid" };
  const fault = executionFault(execution) ?? subjectFault(subject);
  if (fault !== null) return { refusal: fault };
  if (!positive(destination) || !partsFit(parts)) return { refusal: "input-invalid" };
  if (cause !== undefined && !CAUSES.includes(cause)) return { refusal: "input-invalid" };
  if (!sameRun(execution, subject.envelope)) return { refusal: "execution-mismatch" };
  if (Object.hasOwn(subject, "refusal") && parts.includes("report")) {
    return { refusal: "parts-mismatch" };
  }
  let digest;
  try {
    digest = subjectDigest(subject);
  } catch {
    return { refusal: "input-invalid" };
  }
  const delivery = deliveryIdentity(execution, destination);
  return { request: { execution, destination, subject, parts, cause, digest, delivery } };
}

const deepEqual = (a, b) => serialise(a).equals(serialise(b));

function receiptFits(r, cp) {
  return (
    !problems(RECEIPT_SCHEMA, r).length &&
    executionFault(r.execution) === null &&
    positive(r.destination) &&
    Number.isSafeInteger(r.confirmed) &&
    r.delivery === cp.delivery &&
    deepEqual(r.execution, cp.execution) &&
    r.destination === cp.destination
  );
}

// The rules between fields that the schema subset cannot state. A checkpoint
// that breaks one is damaged, and is never repaired.
function checkpointFits(cp, delivery) {
  if (problems(CHECKPOINT_SCHEMA, cp).length || executionFault(cp.execution) !== null) return false;
  const names = cp.parts.map((p) => p.part);
  const all = (status) => cp.parts.every((p) => p.status === status);
  const released = cp.holder === null && cp.lease === null;
  const held = typeof cp.holder === "string" && cp.holder !== "" && Number.isSafeInteger(cp.lease);
  const byState = {
    reserved: all("planned"),
    writing: !all("planned"),
    verified: all("confirmed") && released,
    suspended: released,
    cancelled: all("planned") && released,
  };
  return (
    cp.delivery === delivery &&
    deliveryIdentity(cp.execution, cp.destination) === delivery &&
    positive(cp.destination) &&
    positive(cp.revision) &&
    positive(cp.digest.size) &&
    partsFit(names) &&
    (released || held) &&
    byState[cp.state] &&
    (cp.state === "verified") === Object.hasOwn(cp, "receipt") &&
    (cp.state !== "verified" || receiptFits(cp.receipt, cp)) &&
    cp.attempts.length >= 1 &&
    cp.attempts.every((a, i) => a.number === i + 1 && Number.isSafeInteger(a.started))
  );
}

async function readCheckpoint(store, delivery) {
  let value;
  try {
    value = await store.get(checkpointKey(delivery));
  } catch {
    return { stop: pending("store-unavailable") };
  }
  if (value === undefined || value === null) return { checkpoint: null };
  const copy = copied(value);
  if (copy === null || !isObject(copy.value)) return { stop: refused("checkpoint-damaged") };
  if (versionFault(copy.value) === "version-unsupported") {
    return { stop: refused("version-unsupported") };
  }
  return checkpointFits(copy.value, delivery)
    ? { checkpoint: copy.value }
    : { stop: refused("checkpoint-damaged") };
}

// What one probe answer is, judged for this delivery, part and digest. A
// malformed answer proves nothing about the destination, so it reads as unreadable.
function judgeProbe(answer, { delivery, part, digest }) {
  if (!isObject(answer)) return "unreadable";
  if (answer.found === "none") return "none";
  if (answer.found === "many") return "many";
  if (answer.found !== "one" || !isObject(answer.record)) return "unreadable";
  const r = answer.record;
  if (r.writer !== "publisher") return "foreign";
  const same = r.delivery === delivery && r.part === part && r.digest === digest && r.version === 1;
  return same ? "match" : "incompatible";
}

function judgeCheck(answer, destination) {
  if (!isObject(answer)) return { is: "unreadable" };
  if (answer.id !== destination || answer.boundary !== "approved") return { is: "changed" };
  return { is: "approved", id: answer.id };
}

const outcomeOf = (answer) =>
  isObject(answer) && ["created", "refused"].includes(answer.outcome) ? answer.outcome : "unknown";

// The rules a reconciliation takes, the first that applies, in this order.
// Each sees every part with its status and its probe's judgement.
const RECONCILE = [
  {
    name: "ownershipUncertain",
    when: ({ seen }) => seen.some((s) => s.found === "many" || s.found === "foreign"),
    then: { suspend: "ownership-uncertain" },
  },
  {
    name: "contentIncompatible",
    when: ({ seen }) => seen.some((s) => s.found === "incompatible"),
    then: { suspend: "content-incompatible" },
  },
  {
    name: "confirmedMissing",
    when: ({ seen }) => seen.some((s) => s.status === "confirmed" && s.found === "none"),
    then: { suspend: "record-missing" },
  },
  {
    name: "plannedFound",
    when: ({ seen, state }) =>
      !allFoundUnplanned(seen, state) &&
      seen.some((s) => s.status === "planned" && s.found === "match"),
    then: { suspend: "ownership-uncertain" },
  },
  {
    name: "destinationUnreadable",
    when: ({ seen }) => seen.some((s) => s.found === "unreadable"),
    then: { pending: "destination-unreadable" },
  },
  {
    name: "foundWithNoIntent",
    when: ({ seen, state }) => allFoundUnplanned(seen, state),
    then: { verify: true },
  },
  {
    name: "intentNotFound",
    when: ({ seen }) => seen.some((s) => s.status === "intended" && s.found === "none"),
    then: { pending: "write-unconfirmed" },
  },
];

function allFoundUnplanned(seen, state) {
  return state === "reserved" && seen.every((s) => s.status === "planned" && s.found === "match");
}

/**
 * Delivery transitions over injected adapters.
 * @param {{ store: object, destination: object, clock: () => number, holder: () => string, leaseMs?: number }} adapters
 * @returns {{ deliver: (request: object) => Promise<object>, cancel: (delivery: string) => Promise<object> }}
 */
export function deliveryPublisher(adapters) {
  const { store, destination, clock, holder, leaseMs = DELIVERY_LEASE_MS } = adapters;
  for (const fn of [store?.get, store?.put, destination?.check, destination?.probe]) {
    if (typeof fn !== "function") throw new TypeError("a delivery adapter is missing");
  }
  if (typeof destination.create !== "function" || typeof clock !== "function") {
    throw new TypeError("a delivery adapter is missing");
  }
  if (typeof holder !== "function" || !positive(leaseMs)) {
    throw new TypeError("a delivery adapter is missing");
  }
  const io = { store, destination, clock, holder, leaseMs };
  return {
    deliver: (request) => deliver(io, request),
    cancel: (delivery) => cancel(io, delivery),
  };
}

function time(io) {
  const now = io.clock();
  if (!Number.isSafeInteger(now)) throw new TypeError("the clock gave no time");
  return now;
}

// One call's view: the checkpoint as its last winning write left it, and
// whether this call holds the lease on that revision.
function callOf(io, request, checkpoint) {
  const me = io.holder();
  if (typeof me !== "string" || me === "") throw new TypeError("the holder gave no id");
  return { io, request, cp: checkpoint, me, now: time(io), holds: false, attempt: false };
}

// The only way the checkpoint changes. Only a literal `true` proves the write
// landed; any other answer may or may not have, so it counts as unconfirmed.
async function write(call, next) {
  const expect = call.cp?.revision ?? null;
  const value = { ...next, revision: (expect ?? 0) + 1 };
  if (call.attempt) value.attempts.at(-1).left = value.state;
  let wrote;
  try {
    wrote = await call.io.store.put(checkpointKey(value.delivery), structuredClone(value), {
      expect,
    });
  } catch {
    return pending("store-unavailable");
  }
  if (wrote === false) return IN_PROGRESS;
  if (wrote !== true) return pending("store-unavailable");
  call.cp = value;
  call.holds = value.holder === call.me;
  return null;
}

const change = (cp, fields) => ({ ...structuredClone(cp), ...fields });
const setPart = (cp, part, status) => cp.parts.map((p) => (p.part === part ? { part, status } : p));

async function suspend(call, reason) {
  const { receipt, ...rest } = call.cp;
  const stop = await write(call, change(rest, { state: "suspended", holder: null, lease: null }));
  return stop ?? suspendedAs(reason);
}

// A call that ends holding the lease, with anything but `delivered`, frees it on
// its last winning revision; if that write is lost, the lease runs out instead.
async function release(call) {
  if (!call.holds) return;
  const next = {
    ...change(call.cp, { holder: null, lease: null }),
    revision: call.cp.revision + 1,
  };
  try {
    await call.io.store.put(checkpointKey(next.delivery), next, { expect: call.cp.revision });
  } catch {
    // The lease runs out on its own.
  }
}

async function probe(call, part) {
  const { delivery } = call.cp;
  const expected = { delivery, part, digest: call.cp.digest.sha256 };
  try {
    return judgeProbe(await call.io.destination.probe({ delivery, part }), expected);
  } catch {
    return "unreadable";
  }
}

async function check(call) {
  try {
    return judgeCheck(await call.io.destination.check(), call.cp.destination);
  } catch {
    return { is: "unreadable" };
  }
}

// Unreadable stays pending; another id or a changed boundary stops every write.
async function checkStops(call) {
  const got = await check(call);
  if (got.is === "unreadable") return { stop: pending("destination-unreadable") };
  if (got.is === "changed") return { stop: await suspend(call, "destination-changed") };
  return { id: got.id };
}

async function take(call) {
  const { cp, request, me, now, io } = call;
  const lease = now + io.leaseMs;
  const attempt = (number) => ({
    number,
    started: now,
    ...(request.cause === undefined ? {} : { cause: request.cause }),
  });
  call.attempt = true;
  if (cp === null) {
    return write(call, {
      version: 1,
      delivery: request.delivery,
      execution: request.execution,
      destination: request.destination,
      digest: request.digest,
      parts: request.parts.map((part) => ({ part, status: "planned" })),
      state: "reserved",
      holder: me,
      lease,
      attempts: [attempt(1)],
    });
  }
  if (cp.holder !== null && now < cp.lease) {
    call.attempt = false;
    return IN_PROGRESS;
  }
  const state = cp.state === "cancelled" ? "reserved" : cp.state;
  const attempts = [...cp.attempts, attempt(cp.attempts.length + 1)];
  return write(call, change(cp, { state, holder: me, lease, attempts }));
}

async function deliver(io, raw) {
  const checked = checkRequest(raw);
  if (checked.refusal) return refused(checked.refusal);
  const { request } = checked;
  const read = await readCheckpoint(io.store, request.delivery);
  if (read.stop) return read.stop;
  const cp = read.checkpoint;
  if (cp !== null) {
    const { sha256: digest, size } = request.digest;
    if (cp.digest.sha256 !== digest || cp.digest.size !== size) return refused("digest-mismatch");
    const names = cp.parts.map((p) => p.part);
    if (!deepEqual(names, request.parts)) return refused("parts-mismatch");
    if (cp.state === "suspended") return refused("suspended");
  }
  const call = callOf(io, request, cp);
  if (cp?.state !== "verified") {
    const stop = await take(call);
    if (stop) return stop;
  }
  const answer = await proceed(call);
  if (answer.status !== "delivered") await release(call);
  return answer;
}

async function cancel(io, delivery) {
  if (typeof delivery !== "string" || !HEX64.test(delivery)) return refused("input-invalid");
  const read = await readCheckpoint(io.store, delivery);
  if (read.stop) return read.stop;
  const cp = read.checkpoint;
  if (cp === null || cp.state === "cancelled") return CANCELLED;
  if (cp.state === "suspended") return refused("suspended");
  if (cp.state === "writing") return pending("cancel-after-write");
  const call = callOf(io, null, cp);
  if (cp.state === "verified") return proceed(call);
  return (
    (await write(call, change(cp, { state: "cancelled", holder: null, lease: null }))) ?? CANCELLED
  );
}

// Reconciliation, then the creates, then verification, each stopping at the
// first rule that gives an answer.
async function proceed(call) {
  const seen = [];
  for (const { part, status } of call.cp.parts) {
    seen.push({ part, status, found: await probe(call, part) });
  }
  const rule = RECONCILE.find((r) => r.when({ seen, state: call.cp.state }));
  if (rule?.then.suspend) return suspend(call, rule.then.suspend);
  if (rule?.then.pending) return pending(rule.then.pending);
  if (rule?.then.verify) return verify(call);
  const found = seen.filter((s) => s.status === "intended").map((s) => s.part);
  if (found.length) {
    const parts = call.cp.parts.map((p) =>
      found.includes(p.part) ? { part: p.part, status: "confirmed" } : p,
    );
    const stop = await write(call, change(call.cp, { parts }));
    if (stop) return stop;
  }
  for (const { part } of seen.filter((s) => s.status === "planned")) {
    const stop = await createOnce(call, part);
    if (stop) return stop;
  }
  return verify(call);
}

// The one create a part may have in a call: the intent is stored first, by this
// call's own winning write, and nothing more is stored until a probe settles it.
async function createOnce(call, part) {
  const before = await checkStops(call);
  if (before.stop) return before.stop;
  const intent = change(call.cp, { state: "writing", parts: setPart(call.cp, part, "intended") });
  const lost = await write(call, intent);
  if (lost) return lost;
  const sent = {
    delivery: call.cp.delivery,
    part,
    digest: call.cp.digest.sha256,
    subject: call.request.subject,
  };
  let outcome;
  try {
    outcome = outcomeOf(await call.io.destination.create(sent));
  } catch {
    outcome = "unknown";
  }
  const after = await checkStops(call);
  if (after.stop) return after.stop;
  const found = await probe(call, part);
  return afterCreate(call, part, outcome, found);
}

async function afterCreate(call, part, outcome, found) {
  if (found === "match" && outcome !== "refused") {
    return write(call, change(call.cp, { parts: setPart(call.cp, part, "confirmed") }));
  }
  if (found === "none" && outcome === "refused") {
    const parts = setPart(call.cp, part, "planned");
    const state = parts.every((p) => p.status === "planned") ? "reserved" : "writing";
    return (await write(call, change(call.cp, { parts, state }))) ?? pending("write-refused");
  }
  if (found === "none") return pending("write-unconfirmed");
  if (found === "match" || found === "many" || found === "foreign") {
    return suspend(call, "ownership-uncertain");
  }
  if (found === "incompatible") return suspend(call, "content-incompatible");
  return pending("destination-unreadable");
}

// Read-back has matched every part in this call; a `check()` after it gives the
// receipt's destination id. A `verified` checkpoint keeps its stored receipt.
async function verify(call) {
  const got = await checkStops(call);
  if (got.stop) return got.stop;
  if (call.cp.state === "verified") return delivered(call.cp.receipt);
  const receipt = {
    version: 1,
    delivery: call.cp.delivery,
    execution: call.cp.execution,
    destination: got.id,
    confirmed: time(call.io),
  };
  const next = change(call.cp, { state: "verified", holder: null, lease: null, receipt });
  next.parts = next.parts.map(({ part }) => ({ part, status: "confirmed" }));
  return (await write(call, next)) ?? delivered(receipt);
}
