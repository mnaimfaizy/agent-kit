// Reporting eligibility: whether one run may use Confidential delivery,
// decided before any model or provider is called. The stage, the verifier,
// the clock and the Kit version are the module's own, so nothing a caller
// passes can stand in for a qualification. It is imported only by the audit
// gate, which both Launchers call, and by the dormant publisher, which one
// workflow that no Caller uses calls.
// See ADR 0075

import { readFileSync } from "node:fs";
import { types } from "node:util";

import { problems } from "../harness/custom/schema.mjs";
import { CLI_VERSION, TAG_PATTERN } from "../tags.mjs";
import { hasRepeatedKey } from "./repeated-key.mjs";
import { transferKeySet } from "./transfer-key-set.mjs";

const SCHEMA = JSON.parse(
  readFileSync(new URL("../../reporting-policy.schema.json", import.meta.url), "utf8"),
);

// General opt-in has no stage kind: it waits until it is accepted, so no
// build can claim it.
const STAGE = Object.freeze({ kind: "dormant" });

const NONE = Object.freeze({ status: "none" });
const NO_PROOF = Object.freeze({
  qualification: () => NONE,
  publication: () => NONE,
  session: () => NONE,
});

const BOTH = ["workflow", "orchestrate"];
const REQUIRED = {
  inspected: {
    "destination-identity": BOTH,
    "destination-private": BOTH,
    "destination-readers": BOTH,
    "destination-integrations": BOTH,
    protection: BOTH,
  },
  demonstrated: {
    "publisher-isolation": BOTH,
    "encrypted-transfer": ["workflow"],
    "teardown-first": ["orchestrate"],
    "notification-containment": BOTH,
  },
};
const FACT_VALUES = [true, false, "unknown"];
const KINDS = ["workflow", "orchestrate", "cli"];
const RUN_KEYS = ["kind", "source", "deep_scan", "fix_pass", "email"];
const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

// What the input may hold. LEAF takes a value; an object or array there may
// hold nothing. A one-item array is a list of that shape.
const LEAF = 0;
const POLICY = { state: LEAF, text: LEAF };
const INPUT = {
  policy: POLICY,
  head_policy: POLICY,
  run: Object.fromEntries(RUN_KEYS.map((k) => [k, LEAF])),
  kit: { commit: LEAF, archive: LEAF },
  facts: [{ id: LEAF, value: LEAF }],
};

const isObjectLike = (v) => (typeof v === "object" && v !== null) || typeof v === "function";
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;

class NotPlain extends Error {}

// The own string-keyed entries of a plain object or array, each read once from
// its descriptor, so no getter or proxy trap runs and a value cannot change
// between its check and its use.
function ownData(value, array) {
  if (types.isProxy(value)) throw new NotPlain();
  const proto = Object.getPrototypeOf(value);
  const plain = array
    ? proto === Array.prototype && Array.isArray(value)
    : proto === Object.prototype || proto === null;
  if (!plain) throw new NotPlain();
  const entries = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new NotPlain();
    if (array && key === "length") continue;
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    if (!d.enumerable || !Object.hasOwn(d, "value")) throw new NotPlain();
    entries.push([key, d.value]);
  }
  if (array) {
    const { length } = value;
    if (entries.length !== length || entries.some(([k], i) => k !== String(i))) {
      throw new NotPlain();
    }
  }
  return entries;
}

// A copy into null-prototype objects, walking no deeper than the shape, so
// nesting in the input costs nothing and no inherited key is ever read.
function copy(value, shape) {
  if (!isObjectLike(value)) return value;
  if (shape === LEAF) {
    if (ownData(value, false).length) throw new NotPlain();
    return Object.create(null);
  }
  if (Array.isArray(shape)) return ownData(value, true).map(([, item]) => copy(item, shape[0]));
  const out = Object.create(null);
  for (const [key, item] of ownData(value, false)) {
    if (!Object.hasOwn(shape, key)) throw new NotPlain();
    out[key] = copy(item, shape[key]);
  }
  return out;
}

// A verifier's record carries more than the check reads, so other fields are
// left unread rather than refused.
function fields(value, keys) {
  if (!isObjectLike(value)) throw new NotPlain();
  const own = new Map(ownData(value, false));
  return keys.map((k) => own.get(k));
}

function policyForm(p) {
  if (!isRecord(p)) return null;
  const size = Object.keys(p).length;
  if (p.state === "present" && size === 2 && typeof p.text === "string") return p;
  if (p.state === "absent" && size === 1) return p;
  return null;
}

function parses(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// As in resolveRecoveryPolicy: the head's copy is only compared, never read.
function proposed(input) {
  if (!Object.hasOwn(input, "head_policy")) return false;
  const base = policyForm(input.policy);
  const head = policyForm(input.head_policy);
  if (!base || !head) return true;
  if (head.state === "present" && !parses(head.text)) return true;
  return base.state !== head.state || base.text !== head.text;
}

// Every number a valid policy holds is a positive id, the version or a key's
// `until`, so any other spelling (`1.0`, `1e0`) is refused: a reader that
// keeps the fraction would read another number than JSON.parse rounds it to.
function digitsOnly(text) {
  const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, "");
  return (bare.match(/[^\s{}[\]:,]+/g) ?? []).every((t) => /^[1-9][0-9]*$/.test(t));
}

function readPolicy(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { reason: "settings-invalid" };
  }
  if (!isRecord(doc)) return { reason: "settings-invalid" };
  if ((Object.hasOwn(doc, "version") ? doc.version : undefined) !== 1) {
    return { reason: "unknown-version" };
  }
  if (problems(SCHEMA, doc).length || hasRepeatedKey(text) || !digitsOnly(text)) {
    return { reason: "settings-invalid" };
  }
  if (
    doc.delivery === "confidential" &&
    (![doc.source, doc.destination.id, doc.owner, doc.publisher].every(positiveId) ||
      !validOperators(doc.operators) ||
      !validKeySet(doc.transfer_keys))
  ) {
    return { reason: "settings-invalid" };
  }
  return { doc };
}

// The form the response scripts' readSettings takes, narrowed so that `from`
// is a positive id like every other number: the digits-only rule then holds.
function validOperators(operators) {
  const accounts = operators.map((op) => op.account);
  return (
    operators.every((op) => positiveId(op.account) && positiveId(op.from)) &&
    new Set(accounts).size === accounts.length
  );
}

function validKeySet(keys) {
  try {
    transferKeySet(keys);
    return true;
  } catch {
    return false;
  }
}

// The Reporting destination is never its source, the publisher never its
// owner, and the publisher is never an Approved operator.
const settingsConflict = (doc) =>
  doc.destination.id === doc.source ||
  doc.publisher === doc.owner ||
  doc.operators.some((op) => op.account === doc.publisher);

function validInput({ run, kit, facts }) {
  if (!isRecord(run) || !isRecord(kit) || !Array.isArray(facts)) return false;
  if (!RUN_KEYS.every((k) => Object.hasOwn(run, k))) return false;
  if (!KINDS.includes(run.kind) || !positiveId(run.source)) return false;
  if (![run.deep_scan, run.fix_pass, run.email].every((b) => typeof b === "boolean")) return false;
  for (const [key, pattern] of [
    ["commit", COMMIT],
    ["archive", DIGEST],
  ]) {
    if (Object.hasOwn(kit, key) && !(typeof kit[key] === "string" && pattern.test(kit[key]))) {
      return false;
    }
  }
  const seen = new Set();
  for (const f of facts) {
    if (!isRecord(f) || !Object.hasOwn(f, "id") || !Object.hasOwn(f, "value")) return false;
    if (typeof f.id !== "string" || !Object.hasOwn(REQUIRED.inspected, f.id)) return false;
    if (seen.has(f.id) || !FACT_VALUES.includes(f.value)) return false;
    seen.add(f.id);
  }
  return true;
}

function readQualification(record) {
  const [tag, commit] = fields(record, ["tag", "commit"]);
  if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) throw new NotPlain();
  if (typeof commit !== "string" || !COMMIT.test(commit)) throw new NotPlain();
  return { version: tag.slice(1), commit };
}

function readPublication(record) {
  const [digest, unexplained] = fields(record, ["digest", "unexplained_difference"]);
  if (typeof digest !== "string" || !DIGEST.test(digest)) throw new NotPlain();
  if (typeof unexplained !== "boolean") throw new NotPlain();
  return { digest, unexplained };
}

function readSession(record) {
  const [source, destination, profile, window, facts] = fields(record, [
    "source",
    "destination",
    "profile",
    "window",
    "facts",
  ]);
  if (!positiveId(source) || !positiveId(destination) || !BOTH.includes(profile)) {
    throw new NotPlain();
  }
  const [start, end] = fields(window, ["start", "end"]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new NotPlain();
  if (!isObjectLike(facts)) throw new NotPlain();
  const demonstrated = new Map();
  for (const [, entry] of ownData(facts, true)) {
    const [id, value] = fields(entry, ["id", "value"]);
    if (typeof id !== "string") throw new NotPlain();
    if (!Object.hasOwn(REQUIRED.demonstrated, id)) continue;
    if (demonstrated.has(id) || !FACT_VALUES.includes(value)) throw new NotPlain();
    demonstrated.set(id, value);
  }
  return { source, destination, profile, start, end, demonstrated };
}

// One question to the verifier: its record, or `preview-unqualified` or `proof-missing`. A
// throw or a malformed answer is unverified, never none.
function ask(verifier, question, read) {
  try {
    const answer = verifier[question](Object.freeze({ version: CLI_VERSION }));
    const [status, record] = fields(answer, ["status", "record"]);
    if (status === "none") return { reason: "preview-unqualified" };
    if (status !== "verified") return { reason: "proof-missing" };
    return { record: read(record) };
  } catch {
    return { reason: "proof-missing" };
  }
}

function result(outcome, reason, proposal, facts = { inspected: {}, demonstrated: {} }) {
  return Object.freeze({
    version: 1,
    outcome,
    reason,
    facts: Object.freeze({
      inspected: Object.freeze({ ...facts.inspected }),
      demonstrated: Object.freeze({ ...facts.demonstrated }),
    }),
    proposal,
  });
}

function decide(raw, stage, verifier, now) {
  if (raw === null || typeof raw !== "object")
    return result("refused", "trusted-settings-unknown", false);
  if (types.isProxy(raw)) return result("refused", "untrusted-override", false);
  if (Array.isArray(raw)) return result("refused", "trusted-settings-unknown", false);
  let input;
  try {
    input = copy(raw, INPUT);
  } catch {
    return result("refused", "untrusted-override", false);
  }
  const proposal = proposed(input);
  const refuse = (reason, facts) => result("refused", reason, proposal, facts);

  const policy = policyForm(input.policy);
  if (!policy) return refuse("trusted-settings-unknown");
  if (policy.state === "absent") return result("not-in-force", null, proposal);
  const read = readPolicy(policy.text);
  if (read.reason) return refuse(read.reason);
  const { doc } = read;
  if (doc.delivery === "private") return result("not-in-force", null, proposal);

  if (!validInput(input)) return refuse("input-invalid");
  const { run, kit } = input;
  if (settingsConflict(doc)) return refuse("settings-conflict");
  if (run.source !== doc.source) return refuse("source-not-permitted");
  if (run.kind === "cli" || run.kind !== doc.profile) return refuse("unsupported-profile");
  if (run.deep_scan) return refuse("deep-scan");
  if (run.fix_pass) return refuse("unsupported-combination");
  if (run.email) return refuse("fallback-configured");
  if (!doc.transfer_keys.keys.some((k) => k.state === "active")) return refuse("no-active-key");
  if (stage.kind === "dormant") return refuse("dormant");
  if (stage.version !== CLI_VERSION) return refuse("interim-release");

  const qualification = ask(verifier, "qualification", readQualification);
  if (qualification.reason) return refuse(qualification.reason);
  const q = qualification.record;
  const hasCommit = Object.hasOwn(kit, "commit");
  const hasArchive = Object.hasOwn(kit, "archive");
  if (
    q.version !== CLI_VERSION ||
    (!hasCommit && !hasArchive) ||
    (hasCommit && kit.commit !== q.commit)
  ) {
    return refuse("qualification-mismatch");
  }
  const publication = ask(verifier, "publication", readPublication);
  if (publication.reason) return refuse(publication.reason);
  const p = publication.record;
  if ((hasArchive && kit.archive !== p.digest) || p.unexplained)
    return refuse("qualification-mismatch");
  const session = ask(verifier, "session", readSession);
  if (session.reason) return refuse(session.reason);
  const s = session.record;
  if (
    s.source !== doc.source ||
    s.destination !== doc.destination.id ||
    s.profile !== doc.profile
  ) {
    return refuse("qualification-mismatch");
  }
  let time;
  try {
    time = now();
  } catch {
    time = Number.NaN;
  }
  if (!(typeof time === "number" && s.start <= time && time < s.end))
    return refuse("qualification-stale");

  const given = new Map(input.facts.map((f) => [f.id, f.value]));
  const protection = given.get("protection") ?? "unknown";
  if (protection !== true)
    return refuse("protection-missing", { inspected: { protection }, demonstrated: {} });
  const facts = { inspected: {}, demonstrated: {} };
  for (const [level, source] of [
    ["inspected", given],
    ["demonstrated", s.demonstrated],
  ]) {
    for (const [id, profiles] of Object.entries(REQUIRED[level])) {
      if (profiles.includes(doc.profile)) facts[level][id] = source.get(id) ?? "unknown";
    }
  }
  const met = [...Object.values(facts.inspected), ...Object.values(facts.demonstrated)].every(
    (v) => v === true,
  );
  return met ? result("admitted", null, proposal, facts) : refuse("capability-missing", facts);
}

function checkStage(stage) {
  const form = 'the stage must be { kind: "dormant" } or { kind: "preview", version }';
  let entries;
  try {
    entries = Object.fromEntries(ownData(stage, false));
  } catch {
    throw new Error(form);
  }
  const keys = Object.keys(entries).sort().join(",");
  if (entries.kind === "dormant" && keys === "kind") return Object.freeze({ kind: "dormant" });
  if (
    entries.kind === "preview" &&
    keys === "kind,version" &&
    typeof entries.version === "string" &&
    entries.version
  ) {
    return Object.freeze({ kind: "preview", version: entries.version });
  }
  throw new Error(form);
}

function bind(stage, verifier, now) {
  const reportingEligibility = (input) => decide(input, stage, verifier, now);
  const guarded = (input, start) => {
    const outcome = reportingEligibility(input);
    const started = outcome.outcome === "not-in-force" || outcome.outcome === "admitted";
    if (started) start(outcome);
    return { result: outcome, started };
  };
  return Object.freeze({ reportingEligibility, guarded });
}

/**
 * Test only: the check with another stage, verifier or clock. Only suites
 * under scripts/ may call it; a static test fails on any other caller.
 * @param {{ stage: { kind: "dormant" } | { kind: "preview", version: string }, verifier?: object, now?: () => number }} options
 */
export function createReportingEligibility({ stage, verifier = NO_PROOF, now = Date.now } = {}) {
  return bind(checkStage(stage), verifier, now);
}

const production = bind(checkStage(STAGE), NO_PROOF, Date.now);

/**
 * Whether this run may use Confidential delivery: `not-in-force` (Private
 * delivery, unchanged), `admitted`, or `refused` with the first failing reason.
 * @param {unknown} input `{ policy, head_policy?, run, kit, facts }`
 * @returns {{ version: 1, outcome: string, reason: string | null, facts: { inspected: object, demonstrated: object }, proposal: boolean }}
 */
export const reportingEligibility = production.reportingEligibility;

/**
 * Computes the result and calls `start(result)` only when it is `not-in-force`
 * or `admitted`.
 * @param {unknown} input
 * @param {(result: object) => void} start
 * @returns {{ result: object, started: boolean }}
 */
export const guarded = production.guarded;

/** The build's stage, frozen: what the production check and the publisher read. */
export const BUILD_STAGE = STAGE;

/**
 * The reporting policy as Reporting eligibility reads it: `{ doc }`, or
 * `{ reason }` with `settings-invalid` or `unknown-version`.
 * @param {string} text
 * @returns {{ doc: object } | { reason: string }}
 */
export const readReportingPolicy = readPolicy;
