// Execution authority: whether the evidence a reader holds attributes one
// security result to an authorised, completed run of the security Stage for
// its Claim and head, and whether its Delivery receipt counts for that run.
// Pure and synchronous; the caller reads every fact from its trusted source.
// See ADR 0035

import { readFileSync } from "node:fs";
import { types } from "node:util";

import { problems } from "../../harness/custom/schema.mjs";
import { deliveryIdentity } from "../../security/delivery-identity.mjs";

// The bundle writes the schema in this place, on one line.
// prettier-ignore
const RECEIPT_SCHEMA = JSON.parse(
  readFileSync(new URL("../../../delivery-receipt.schema.json", import.meta.url), "utf8"),
);
const IDENTITY = RECEIPT_SCHEMA.properties.execution.properties;
const FULL_COMMIT = new RegExp(IDENTITY.head.pattern, "u");
const EXECUTION_KEY = new RegExp(IDENTITY.execution.pattern, "u");
const MODES = IDENTITY.mode.enum;
const SHORT = /^[0-9a-f]{7}$/;
// The value form of the Claim marker's fields (`markers.mjs`), which it does not export.
const NONCE_VALUE = /^[A-Za-z0-9._:+-]+$/;

const PROFILES = ["workflow", "orchestrate"];
const ITEM_KIND = { workflow: "platform", orchestrate: "host" };
const KEYS = [
  "applicability",
  "task",
  "revision",
  "implementation",
  "claim",
  "execution",
  "attempt",
  "delivery",
  "carry",
];

// No profile's attribution has been shown on the real platform, so the
// production export never gives `progress`. Only a reviewed change citing a
// qualification result may add one.
const SHOWN = Object.freeze([]);

class NotPlain extends Error {}

// The own string-keyed entries of a plain object or array, each read from its
// descriptor, so no getter or proxy trap runs.
function ownData(value, array) {
  const proto = Object.getPrototypeOf(value);
  const plain = array ? proto === Array.prototype : proto === Object.prototype || proto === null;
  if (!plain) throw new NotPlain();
  const entries = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new NotPlain();
    if (array && key === "length") continue;
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    if (!d.enumerable || !Object.hasOwn(d, "value")) throw new NotPlain();
    entries.push([key, d.value]);
  }
  if (array && (entries.length !== value.length || entries.some(([k], i) => k !== String(i)))) {
    throw new NotPlain();
  }
  return entries;
}

// Far deeper than any form of the input, and shallow enough that the copy
// never nears the stack's limit, so the result never depends on the caller's stack.
const MAX_DEPTH = 64;

// The whole input, once, into null-prototype objects and fresh arrays. A value
// reached twice is copied once, so shared branches cost nothing, and its height
// is kept so a branch reached again deeper still counts at its full depth. A
// cycle is not data.
function copyAll(root) {
  const done = new Map();
  const open = new Set();
  // The copy and its height: 1 for an object holding no object, 0 for a primitive.
  const walk = (value, level) => {
    if (typeof value === "function") throw new NotPlain();
    if (typeof value !== "object" || value === null) return [value, 0];
    if (level > MAX_DEPTH) throw new NotPlain();
    const seen = done.get(value);
    if (seen) {
      if (level - 1 + seen[1] > MAX_DEPTH) throw new NotPlain();
      return seen;
    }
    if (types.isProxy(value) || open.has(value)) throw new NotPlain();
    open.add(value);
    const array = Array.isArray(value);
    const entries = ownData(value, array).map(([k, v]) => [k, walk(v, level + 1)]);
    const out = array ? entries.map(([, [v]]) => v) : Object.create(null);
    if (!array) for (const [k, [v]] of entries) out[k] = v;
    const height = 1 + entries.reduce((most, [, [, h]]) => Math.max(most, h), 0);
    open.delete(value);
    const copied = [out, height];
    done.set(value, copied);
    return copied;
  };
  return walk(root, 1)[0];
}

const isPlainRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isPositiveId = (v) => Number.isSafeInteger(v) && v > 0;
const isEpochMs = (v) => Number.isSafeInteger(v) && v >= 0;
const patterned = (pattern) => (v) => typeof v === "string" && pattern.test(v);
const fullCommit = patterned(FULL_COMMIT);
const key = patterned(EXECUTION_KEY);
const value = patterned(NONCE_VALUE);
const carried = (v) => fullCommit(v) || patterned(SHORT)(v);

// A record whose keys are exactly `required` and some of `optional`, each
// passing its check.
function exactShape(v, required, optional = {}) {
  if (!isPlainRecord(v)) return false;
  const names = Object.keys(v);
  const all = { ...required, ...optional };
  if (!names.every((k) => Object.hasOwn(all, k))) return false;
  if (!Object.keys(required).every((k) => Object.hasOwn(v, k))) return false;
  return names.every((k) => all[k](v[k]));
}

// `base` in `pr` mode only, as the Execution identity has it.
const revisionShaped = (v, extra = {}) =>
  exactShape(
    v,
    { mode: (m) => MODES.includes(m), head: fullCommit, ...extra },
    { base: fullCommit },
  ) && (v.mode === "pr") === Object.hasOwn(v, "base");

const APPLICABILITY = {
  delivery: (v) => v === "confidential",
  profile: (v) => PROFILES.includes(v),
  destination: isPositiveId,
  head: fullCommit,
  claim: value,
};

function applicabilityShaped(v) {
  if (isPlainRecord(v) && v.delivery === "private") return exactShape(v, { delivery: () => true });
  return exactShape(v, APPLICABILITY);
}

const RUN_ITEM = {
  kind: (k) => k === "platform" || k === "host",
  claim: value,
  source: isPositiveId,
  key,
  implementation: key,
  attempt: isPositiveId,
  completed: (b) => typeof b === "boolean",
  at: isEpochMs,
};

const itemShaped = (i) =>
  isPlainRecord(i) && i.kind === "status"
    ? exactShape(i, { kind: () => true, claim: (c) => c === null || value(c) })
    : revisionShaped(i, RUN_ITEM);

// The schema subset cannot say that an id is a positive integer, a time an
// integer, or that `base` comes with `pr` only, so those are checked here.
const receiptShaped = (r) =>
  problems(RECEIPT_SCHEMA, r).length === 0 &&
  isPositiveId(r.destination) &&
  isPositiveId(r.execution.source) &&
  isEpochMs(r.confirmed) &&
  (r.execution.mode === "pr") === Object.hasOwn(r.execution, "base");

const FORM = {
  task: (v) => exactShape(v, { issue: isPositiveId, source: isPositiveId }),
  revision: (v) => revisionShaped(v),
  implementation: key,
  claim: (v) =>
    exactShape(
      v,
      {
        issue: isPositiveId,
        engine: value,
        claim: value,
        stage: value,
        created: isEpochMs,
        expires: isEpochMs,
        voided: (b) => typeof b === "boolean",
      },
      { released: value },
    ),
  execution: (v) =>
    Array.isArray(v) && v.every(itemShaped) && v.filter((i) => i.kind === "status").length <= 1,
  attempt: (v) => exactShape(v, { newest: isPositiveId }),
  delivery: (v) => v === null || receiptShaped(v),
  carry: (v) =>
    v === null ||
    exactShape(v, {
      to: carried,
      recorded: carried,
      carried: (c) => c === null || carried(c),
      delivered: (c) => c === null || value(c),
      descends: (b) => typeof b === "boolean",
      overlap: (b) => typeof b === "boolean",
      resolved: (b) => typeof b === "boolean",
    }),
};

// What the rows after row 2 read. Items of an attempt below the newest are
// left out first: they never count, and never disqualify a newer one.
function evidence(input) {
  const left = input.execution.filter(
    (i) => i.kind === "status" || i.attempt >= input.attempt.newest,
  );
  const items = left.filter((i) => i.kind !== "status");
  const keys = new Set(items.map((i) => i.key));
  return {
    ...input,
    app: input.applicability,
    left,
    items,
    status: left.find((i) => i.kind === "status"),
    key: keys.size === 1 ? [...keys][0] : undefined,
  };
}

// A nonce names this Claim only if it is both the one the reader judges and the
// one its Claim comment holds, so a mismatch there never lets a fact pass.
const ours = (e, nonce) => nonce === e.app.claim && nonce === e.claim.claim;
// A row about the items cannot be judged when none is left, and then fails.
const anyItem = (e, bad) => e.items.length === 0 || e.items.some(bad);
const differ = (e, read) => e.items.length === 0 || new Set(e.items.map(read)).size > 1;

function receiptForeign(e) {
  if (e.key === undefined) return true;
  const execution = {
    version: 1,
    source: e.task.source,
    mode: e.revision.mode,
    head: e.revision.head,
    ...(e.revision.mode === "pr" ? { base: e.revision.base } : {}),
    execution: e.key,
  };
  const r = e.delivery;
  const got = r.execution;
  const same =
    Object.keys(got).length === Object.keys(execution).length &&
    Object.entries(execution).every(([k, v]) => got[k] === v);
  return (
    !same ||
    r.destination !== e.app.destination ||
    r.delivery !== deliveryIdentity(execution, e.app.destination)
  );
}

const A = true;
const D = true;
const _ = false;

// The order of checks, written once. Column A decides `authority`,
// column D `delivery`; the first failing row gives `decision` and `reason`.
// After a `stop` row fails nothing else can be judged, so every fact fails.
// prettier-ignore
const TABLE = [
  { row: 1, a: A, d: D, decision: "refuse", reason: "input-invalid", stop: true,
    fails: (c) => !c.top },
  { row: "—", decision: "not-in-force", reason: null,
    applies: (c) => c.top.applicability.delivery === "private" },
  { row: 2, a: A, d: D, decision: "refuse", reason: "input-invalid", stop: true,
    fails: (c) => !KEYS.slice(1).every((k) => Object.hasOwn(c.top, k) && FORM[k](c.top[k])),
    then: (c) => evidence(c.top) },
  { row: 3, a: A, d: _, decision: "refuse", reason: "claim-mismatch",
    fails: (e) => e.claim.claim !== e.app.claim || e.claim.stage !== "security" ||
      e.claim.issue !== e.task.issue || e.claim.engine !== e.app.profile },
  { row: 4, a: A, d: _, decision: "refuse", reason: "claim-void",
    fails: (e) => e.claim.voided },
  { row: 5, a: A, d: _, decision: "hold", reason: "disagreement",
    fails: (e) => e.claim.released === "deferred" },
  { row: 6, a: A, d: _, decision: "refuse", reason: "claim-not-completed",
    fails: (e) => Object.hasOwn(e.claim, "released") && e.claim.released !== "done" },
  { row: 7, a: A, d: D, decision: "refuse", reason: "head-changed",
    fails: (e) => e.app.head !== e.revision.head && e.carry === null },
  { row: 8, a: A, d: D, decision: "refuse", reason: "suffix-only",
    fails: (e) => e.carry !== null &&
      [e.carry.to, e.carry.recorded, e.carry.carried].some((v) => v?.length === 7) },
  { row: 9, a: A, d: D, decision: "hold", reason: "reader-disagreement",
    fails: (e) => e.carry !== null && e.carry.carried === null &&
      e.carry.recorded !== e.revision.head },
  { row: 10, a: A, d: D, decision: "refuse", reason: "carry-unsupported",
    fails: (e) => e.carry !== null && (e.carry.to !== e.app.head ||
      e.carry.to === e.revision.head || e.carry.carried !== null ||
      e.carry.descends !== true || e.carry.overlap !== false || e.carry.resolved === true) },
  { row: 11, a: A, d: D, decision: "hold", reason: "execution-missing",
    fails: (e) => e.left.length === 0 },
  { row: 12, a: A, d: D, decision: "refuse", reason: "status-only",
    fails: (e) => e.items.length === 0 },
  { row: 13, a: A, d: D, decision: "refuse", reason: "stale-execution",
    fails: (e) => anyItem(e, (i) => !ours(e, i.claim)) },
  { row: 14, a: A, d: _, decision: "hold", reason: "disagreement",
    fails: (e) => e.status === undefined || !ours(e, e.status.claim) },
  { row: 15, a: A, d: _, decision: "refuse", reason: "stale-execution",
    fails: (e) => anyItem(e, (i) => i.at < e.claim.created || i.at > e.claim.expires) },
  { row: 16, a: A, d: D, decision: "refuse", reason: "execution-mismatch",
    fails: (e) => anyItem(e, (i) => i.head !== e.revision.head || i.source !== e.task.source ||
      i.mode !== e.revision.mode || i.base !== e.revision.base) },
  { row: 17, a: A, d: _, decision: "refuse", reason: "execution-mismatch",
    fails: (e) => anyItem(e, (i) => i.implementation !== e.implementation ||
      i.kind !== ITEM_KIND[e.app.profile]) },
  { row: 18, a: A, d: _, decision: "refuse", reason: "not-completed",
    fails: (e) => anyItem(e, (i) => i.completed !== true) },
  { row: 19, a: A, d: D, decision: "hold", reason: "disagreement",
    fails: (e) => differ(e, (i) => i.key) },
  { row: 20, a: A, d: _, decision: "hold", reason: "disagreement",
    fails: (e) => differ(e, (i) => i.attempt) || differ(e, (i) => i.at) ||
      anyItem(e, (i) => i.attempt > e.attempt.newest) },
  { row: 21, a: _, d: D, decision: "refuse", reason: "foreign-receipt",
    fails: (e) => e.delivery !== null && receiptForeign(e) },
  { row: 22, a: _, d: D, decision: "refuse", reason: "carry-unsupported",
    fails: (e) => e.carry !== null && !ours(e, e.carry.delivered) },
  { row: 23, a: _, d: D, decision: "hold", reason: "delivery-unconfirmed",
    fails: (e) => e.delivery === null },
  { row: 24, a: A, d: _, decision: "hold", reason: "attribution-unshown",
    fails: (e) => !e.shown.includes(e.app.profile) },
];

const result = (decision, reason, authority, delivery) =>
  Object.freeze({ version: 1, decision, reason, authority, delivery });

const NOT_IN_FORCE = result("not-in-force", null, "creator", "not-required");

// Row 1's own checks: plain data, only the keys of section 1, and an
// applicability in one of its two forms.
function topLevel(raw) {
  let input;
  try {
    input = copyAll(raw);
  } catch {
    return null;
  }
  if (!isPlainRecord(input) || !Object.keys(input).every((k) => KEYS.includes(k))) return null;
  if (!Object.hasOwn(input, "applicability") || !applicabilityShaped(input.applicability)) {
    return null;
  }
  return input;
}

function judgeEvidence(raw, shown) {
  let ctx = { top: topLevel(raw) };
  let first = null;
  let authority = true;
  let delivery = true;
  for (const check of TABLE) {
    if (check.applies) {
      if (check.applies(ctx)) return NOT_IN_FORCE;
      continue;
    }
    if (!check.fails(ctx)) {
      if (check.then) ctx = { ...check.then(ctx), shown };
      continue;
    }
    first ??= check;
    if (check.a) authority = false;
    if (check.d) delivery = false;
    if (check.stop) break;
  }
  return first === null
    ? result("progress", null, "attributed", "confirmed")
    : result(
        first.decision,
        first.reason,
        authority ? "attributed" : "unattributed",
        delivery ? "confirmed" : "unconfirmed",
      );
}

function bind(shown) {
  return (input) => judgeEvidence(input, shown);
}

/**
 * Test only: the evaluator with the given profiles held as shown, the only way
 * to reach `progress`. Only suites under scripts/ may call it; a static test
 * fails on any other caller. It throws on anything but a list of profiles.
 * @param {{ shown: string[] }} options
 */
export function createExecutionAuthority({ shown } = {}) {
  let list;
  try {
    list = copyAll(shown);
  } catch {
    list = null;
  }
  if (!Array.isArray(list) || !list.every((p) => PROFILES.includes(p))) {
    throw new TypeError("shown must be a list of workflow and orchestrate");
  }
  return bind(Object.freeze(list));
}

/**
 * The decision on one security result's execution evidence, and its two facts.
 * It never throws and never changes its input.
 * @param {unknown} input `{ applicability, task, revision, implementation, claim, execution, attempt, delivery, carry }`
 * @returns {{ version: 1, decision: "not-in-force" | "progress" | "hold" | "refuse", reason: string | null,
 *   authority: "creator" | "attributed" | "unattributed", delivery: "not-required" | "confirmed" | "unconfirmed" }}
 */
export const executionAuthority = bind(SHOWN);
