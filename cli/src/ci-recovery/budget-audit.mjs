// The audit record of a recovery decision, written even when no model ran, and the
// estimated price beside the measured tokens. A record is built from an allowlist: raw logs,
// evidence and anything shaped like a credential never reach it. Money is informational and
// lives only here; budget.mjs never reads a price.

import { priceOf, SHIPPED_PRICE_LIST } from "../factory/prices/prices.mjs";

export const AUDIT_VERSION = 1;
export const WITHHELD = "[withheld]";
export const AUDIT_TEXT_FIELDS = Object.freeze([
  "trigger",
  "actor",
  "repository",
  "branch",
  "pullRequest",
  "commit",
  "category",
  "origin",
  "policy",
  "decision",
  "outcome",
  "harness",
  "model",
  "effort",
  "verification",
]);
export const AUDIT_LIST_FIELDS = Object.freeze(["approvals", "validation"]);
export const AUDIT_COUNT_FIELDS = Object.freeze(["rounds", "retries"]);

const CREDENTIAL = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-[A-Za-z0-9_-]{16,}/,
  /AKIA[0-9A-Z]{16}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  /Bearer\s+[A-Za-z0-9._-]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const MAX_TEXT = 200;
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const safeText = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string" || v.length > MAX_TEXT || /[\r\n]/.test(v)) return WITHHELD;
  return CREDENTIAL.some((p) => p.test(v)) ? WITHHELD : v;
};

/**
 * One audit record. Only allowlisted fields are copied, and a value that is long, multi-line or
 * credential-shaped becomes `[withheld]`. `omitted` names the fields that were dropped, never
 * their values. `reservation` and `refusal` come from budget.mjs.
 */
export function auditRecord(input, { reservation, refusal } = {}) {
  const record = { version: AUDIT_VERSION };
  for (const key of AUDIT_TEXT_FIELDS)
    if (input[key] !== undefined) record[key] = safeText(input[key]);
  for (const key of AUDIT_LIST_FIELDS)
    if (Array.isArray(input[key])) record[key] = input[key].map(safeText);
  for (const key of AUDIT_COUNT_FIELDS)
    if (Number.isSafeInteger(input[key]) && input[key] >= 0) record[key] = input[key];
  record.modelRan = Boolean(input.model) && !refusal;
  if (reservation) {
    record.usage = {
      reserved: reservation.tokens,
      measured: reservation.measured ?? null,
      charged: reservation.charged ?? null,
    };
    if (reservation.overrun) record.usage.overrun = true;
  }
  if (refusal) {
    record.hold = {
      reasons: refusal.reasons.map(safeText),
      cap: count(refusal.cap),
      spent: count(refusal.spent),
      reserved: count(refusal.reserved),
      requested: count(refusal.requested),
    };
    record.monitoring = refusal.monitoring;
  }
  const known = new Set([
    "version",
    ...AUDIT_TEXT_FIELDS,
    ...AUDIT_LIST_FIELDS,
    ...AUDIT_COUNT_FIELDS,
  ]);
  const dropped = Object.keys(input).filter((k) => !known.has(k));
  if (dropped.length) record.omitted = dropped.map((k) => (SAFE_KEY.test(k) ? k : WITHHELD));
  return record;
}

/**
 * The estimated price of a settled run, shown beside its measured tokens and enforced nowhere. A
 * model with no price, or tokens never measured, says so and never guesses.
 */
export function estimateCost({ reservation, split, model, credential, list = SHIPPED_PRICE_LIST }) {
  const base = { informational: true };
  if (reservation.measured === "unknown") return { ...base, kind: "unknown-usage" };
  if (!split) return { ...base, kind: "no-price", why: "split" };
  return { ...base, ...priceOf({ split, model, credential, list }) };
}
