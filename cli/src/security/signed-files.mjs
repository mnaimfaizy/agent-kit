// The two files the maintainer signs, a Qualification session and a Release
// approval: their closed forms and their reading. A reading says whether the
// signature is good, and leaves any question about the clock to its caller.
// See ADR 0075

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";
import { canonicalBytes } from "./delivery-identity.mjs";
import {
  APPROVAL_NAMESPACE,
  SESSION_NAMESPACE,
  checkSignature,
  createSignatureCheck,
} from "./ssh-signature.mjs";

const MAX_BYTES = 64 * 1024;
const MAX_WINDOW = 14 * 24 * 60 * 60 * 1000;

// `jq` is given this same text. Its `$` also matches before a last newline and
// its `\d` any script's digit, so the pattern uses neither.
export const TIME_PATTERN =
  "^(?:20[0-9]{2}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))|20(?:0[048]|[2468][048]|[13579][26])-02-29)T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z(?![^!]|!)";

// The `demonstrated` facts each path requires, held equal to Reporting
// eligibility's table by a test.
const DEMONSTRATED = {
  workflow: ["encrypted-transfer", "notification-containment", "publisher-isolation"],
  standalone: ["encrypted-transfer", "notification-containment", "publisher-isolation"],
  local: ["notification-containment", "publisher-isolation", "teardown-first"],
};

const text = (pattern) => ({ type: "string", pattern: `${pattern}(?![^!]|!)` });
const closed = (properties) => ({
  type: "object",
  required: Object.keys(properties),
  properties,
  additionalProperties: false,
});
const COMMIT = text("^(?:[0-9a-f]{40}|[0-9a-f]{64})");
const DIGEST = text("^[0-9a-f]{64}");
const VERIFIER_PATHS = [
  "cli/src/harness/custom/schema.mjs",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "scripts/cli-package-expected.schema.json",
  "scripts/verify-cli-package.mjs",
];

const APPROVAL_SCHEMA = closed({
  version: { enum: [1] },
  kind: { enum: ["release-approval"] },
  product: closed({
    name: { enum: ["@mnaimfaizy/agent-kit"] },
    version: text("^[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z-]+[.][0-9]+)?"),
  }),
  release_commit: COMMIT,
  expected_sha256: DIGEST,
  publication_record_sha256: DIGEST,
  verifier: closed({
    commit: COMMIT,
    files: { type: "array", items: closed({ path: { type: "string" }, sha256: DIGEST }) },
  }),
  approver: text("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})"),
  state: { enum: ["approved", "withdrawn"] },
  signature: { anyOf: [{ type: "null" }, text("^[A-Za-z0-9+/]{265}[AQgw]==")] },
  expires: { anyOf: [{ type: "null" }, text(TIME_PATTERN)] },
  use: { enum: [null, "test", "general"] },
});

const sessionSchema = () =>
  JSON.parse(
    readFileSync(new URL("../../qualification-session.schema.json", import.meta.url), "utf8"),
  );

// A problem starts with its place, which is made of the schema's own keys.
const placeIn = (schema, value) => {
  const [problem] = problems(schema, value);
  return problem === undefined ? null : problem.slice(0, problem.indexOf(": "));
};

const isCount = (v) => Number.isSafeInteger(v) && v >= 1;
const increasing = (list) => list.every((item, i) => i === 0 || list[i - 1] < item);

/** The first place that breaks a rule the schema cannot state, or null. */
function sessionRules(session, unsigned) {
  const { candidate, commit, path, shown, under_test: underTest } = session;
  if (unsigned && session.signature !== null) return "signature";
  if (session.package.kind === "release") {
    if (candidate !== null) return "candidate";
  } else {
    if (candidate === null) return "candidate";
    if (Object.hasOwn(candidate, "copy_commit") === (path === "local")) {
      return "candidate.copy_commit";
    }
    if (candidate.copy_commit === commit) return "candidate.copy_commit";
  }
  for (const key of ["source", "destination", "runs"]) {
    if (!isCount(session[key])) return key;
  }
  if (session.source === session.destination) return "destination";
  if (session.subject.kind === "model" && underTest.length > 0) return "under_test";
  if (!increasing(shown)) return "shown";
  if (!increasing(underTest)) return "under_test";
  const named = [...shown, ...underTest].sort();
  if (named.join() !== DEMONSTRATED[path].join()) return "shown, under_test";
  const window = Date.parse(session.end) - Date.parse(session.start);
  return window > 0 && window <= MAX_WINDOW ? null : "end";
}

/** The three keys are all null or all set; a file to be signed sets two. */
function approvalKeys({ signature, expires, use, state }, unsigned) {
  if (!unsigned) {
    const unset = [signature, expires, use].filter((v) => v === null).length;
    return unset === 0 || unset === 3 ? null : "signature, expires, use";
  }
  if (signature !== null) return "signature";
  if (expires === null) return "expires";
  if (use === null) return "use";
  return state === "approved" ? null : "state";
}

function approvalRules(approval, unsigned) {
  const { release_commit: release, verifier } = approval;
  const { files } = verifier;
  if (
    files.length !== VERIFIER_PATHS.length ||
    files.some((file, i) => file.path !== VERIFIER_PATHS[i])
  ) {
    return "verifier.files";
  }
  if (verifier.commit === release) return "verifier.commit";
  return approvalKeys(approval, unsigned);
}

const refused = (status, place) =>
  Object.freeze(place === undefined ? { status } : { status, place });

/** The steps before the signature: size, UTF-8, JSON, the closed form, canonical bytes. */
function parse(bytes, { schema, rules }, unsigned) {
  if (bytes.length > MAX_BYTES) return refused("too-large");
  let decoded;
  try {
    // A byte order mark stays, and is then no JSON.
    decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return refused("not-utf-8");
  }
  let values;
  try {
    values = JSON.parse(decoded);
  } catch {
    return refused("not-json");
  }
  const place = placeIn(schema(), values) ?? rules(values, unsigned);
  if (place !== null) return refused("form", place);
  // This also refuses a file that names a key twice.
  if (!canonicalBytes(values).equals(bytes)) return refused("not-canonical");
  return { values, sha256: createHash("sha256").update(bytes).digest("hex") };
}

const KINDS = {
  session: { schema: sessionSchema, rules: sessionRules, namespace: SESSION_NAMESPACE },
  approval: { schema: () => APPROVAL_SCHEMA, rules: approvalRules, namespace: APPROVAL_NAMESPACE },
};

/** The steps that need no key: the values of a file that stands, or its refusal. */
function standing(kind, bytes) {
  const read = parse(bytes, KINDS[kind], false);
  // A withdrawal needs no key, and nothing else of the file counts.
  return read.values?.state === "withdrawn"
    ? Object.freeze({ status: "withdrawn", sha256: read.sha256 })
    : read;
}

// Only `signed` carries the values, so no caller can work with ones nobody signed.
function judge(kind, bytes, check) {
  const read = standing(kind, bytes);
  if (read.status !== undefined) return read;
  const { values, sha256 } = read;
  if (kind === "approval" && values.signature === null) {
    return Object.freeze({ status: "unsigned", sha256 });
  }
  const message = canonicalBytes({ ...values, signature: null });
  const checked = check(KINDS[kind].namespace, message, values.signature);
  return checked.ok
    ? Object.freeze({ status: "signed", values, sha256 })
    : Object.freeze({ status: "signature", check: checked.reason, sha256 });
}

function unproven(kind, bytes) {
  const read = standing(kind, bytes);
  return read.status === undefined ? Object.freeze({ status: "unproven", ...read }) : read;
}

/**
 * What a session's file says, whoever wrote it: no signature is looked at. Only
 * the maintainer's tool calls this, to show a person a file.
 * @param {Buffer} bytes
 * @returns {{ status: "unproven", values: object, sha256: string } | { status: string, place?: string }}
 */
export const readSessionUnproven = (bytes) => unproven("session", bytes);

/**
 * The same for an approval. A withdrawn one gives no values here either.
 * @param {Buffer} bytes
 * @returns {{ status: "unproven", values: object, sha256: string } | { status: string, place?: string }}
 */
export const readApprovalUnproven = (bytes) => unproven("approval", bytes);

function toSign(kind, bytes) {
  const read = parse(bytes, KINDS[kind], true);
  return read.status === undefined ? Object.freeze({ status: "to-sign", ...read }) : read;
}

/**
 * A session that is still to be signed. Only the maintainer's tool calls this.
 * @param {Buffer} bytes
 * @returns {{ status: "to-sign", values: object, sha256: string } | { status: string, place?: string }}
 */
export const readSessionToSign = (bytes) => toSign("session", bytes);

/**
 * An approval that is still to be signed, with its use and end already set.
 * Only the maintainer's tool calls this.
 * @param {Buffer} bytes
 * @returns {{ status: "to-sign", values: object, sha256: string } | { status: string, place?: string }}
 */
export const readApprovalToSign = (bytes) => toSign("approval", bytes);

function bind(check) {
  return Object.freeze({
    readSession: (bytes) => judge("session", bytes, check),
    readApproval: (bytes) => judge("approval", bytes, check),
  });
}

/**
 * The factory for suites. The two readings below are its result for the build's
 * own key.
 * @param {string | null} publicKey the base64 part of an Ed25519 public key line
 */
export const createSignedFiles = (publicKey) =>
  bind(createSignatureCheck(publicKey).checkSignature);

/**
 * `readSession` and `readApproval` give the file's status: `signed` with the
 * values and the file's SHA-256, or `signature` with the check's reason; for an
 * approval also `unsigned` or `withdrawn`; or `too-large`, `not-utf-8`,
 * `not-json`, `form` with its place, or `not-canonical`. Neither judges whether
 * a time has come or passed: admission does that.
 */
export const { readSession, readApproval } = bind(checkSignature);
