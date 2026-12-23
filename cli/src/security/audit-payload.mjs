// The audit payload: one versioned, typed form of a security audit's result,
// with the host's facts (the envelope) kept apart from what the agent wrote.
// Its reading rules and refusals are in docs/design/audit-payload.md.
// See ADR 0075

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";
import { readMarkdownReport } from "./audit-markdown.mjs";
import { contradicts } from "./audit-report.mjs";
import { readStructuredReport } from "./audit-structured.mjs";

const ENVELOPE_SCHEMA = JSON.parse(
  readFileSync(new URL("../../audit-envelope.schema.json", import.meta.url), "utf8"),
);

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const counting = (v, min, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(v) && v >= min && v <= max;

// The one copy every check and the payload read, so that a getter or a proxy
// cannot show one value to the checks and another to the payload.
function copied(value) {
  try {
    return { value: structuredClone(value) };
  } catch {
    return null;
  }
}

// Only the reason leaves here: the schema's own messages can quote a key the
// caller passed.
function envelopeFault(e) {
  if (!isObject(e) || e.version !== 1) return "unknown-version";
  if (problems(ENVELOPE_SCHEMA, e).length) return "envelope-invalid";
  const { source, mode, completion, input } = e;
  const fits =
    counting(source.id, 1) &&
    (mode === "pr") === Object.hasOwn(e, "base") &&
    (completion.state !== "failed" || counting(completion.exit_code, 1)) &&
    (input === undefined || counting(input.size, 1)) &&
    (completion.state !== "completed" || input !== undefined) &&
    (completion.state !== "no-report" || input === undefined);
  return fits ? null : "envelope-invalid";
}

function frozen(value) {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

/**
 * An envelope from the host's own state, frozen, or an Error whose `reason` is
 * `unknown-version` or `envelope-invalid`. Its message names no value.
 * @param {object} fields
 * @returns {Readonly<object>}
 */
export function auditEnvelope(fields) {
  const copy = copied(fields);
  const reason = copy === null ? "envelope-invalid" : envelopeFault(copy.value);
  if (reason !== null) {
    throw Object.assign(new Error(`the audit envelope is refused: ${reason}`), { reason });
  }
  return frozen(copy.value);
}

const refuse = (part, reason) => ({ ok: false, part, reason });

/**
 * Validates one audit's result. Checks run in a fixed order and the first
 * failure is returned; a refusal holds only `part` and `reason`.
 * @param {object} envelope from `auditEnvelope`, or the same fields
 * @param {Uint8Array} bytes the report file as the host read it
 * @returns {{ ok: true, payload: object } | { ok: false, part: string, reason: string }}
 */
export function auditPayload(envelope, bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("the report must be given as bytes");
  const copy = copied(envelope);
  if (copy === null) return refuse("envelope", "envelope-invalid");
  const fault = envelopeFault(copy.value);
  if (fault !== null) return refuse("envelope", fault);
  envelope = copy.value;
  // Copied before the digest, so that the bytes read are the bytes checked.
  bytes = new Uint8Array(bytes);
  // A run that did not complete is never read: its report is neither valid nor invalid.
  if (envelope.completion.state !== "completed") return refuse("run", "run-not-completed");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== envelope.input.size || digest !== envelope.input.sha256) {
    return refuse("input", "input-mismatch");
  }
  const read =
    envelope.input.format === "markdown" ? readMarkdownReport(bytes) : readStructuredReport(bytes);
  if (read.reason !== undefined) return refuse("report", read.reason);
  if (contradicts(read.report, envelope.mode)) return refuse("report", "contradictory");
  return {
    ok: true,
    payload: { version: 1, envelope, report: read.report },
  };
}

// UTF-8 byte order is code-point order.
const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const keys = Object.keys(value).sort(byCodePoint);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  throw new TypeError("a payload holds only JSON values");
}

/**
 * The payload's one canonical byte form: UTF-8 JSON, keys in code-point order,
 * no whitespace outside strings, arrays in report order.
 * @param {object} payload
 * @returns {Buffer}
 */
export function serialise(payload) {
  return Buffer.from(canonical(payload), "utf8");
}
