// The one reader of the reporting policy's text, apart from Reporting
// eligibility so that the Dispatcher's bundle can hold it: it needs no file
// but the two schemas, which the bundler writes in.
// See ADR 0075

import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";
import { hasRepeatedKey } from "./repeated-key.mjs";
import { transferKeySet } from "./transfer-key-set.mjs";

const POLICY_SCHEMA = JSON.parse(
  readFileSync(new URL("../../reporting-policy.schema.json", import.meta.url), "utf8"),
);

export const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export const positiveId = (v) => Number.isSafeInteger(v) && v > 0;

// Every number a valid policy holds is a positive id, the version or a key's
// `until`, so any other spelling (`1.0`, `1e0`) is refused: a reader that
// keeps the fraction would read another number than JSON.parse rounds it to.
function digitsOnly(text) {
  const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, "");
  return (bare.match(/[^\s{}[\]:,]+/g) ?? []).every((t) => /^[1-9][0-9]*$/.test(t));
}

/**
 * The reporting policy as Reporting eligibility reads it: `{ doc }`, or
 * `{ reason }` with `settings-invalid` or `unknown-version`.
 * @param {string} text
 * @returns {{ doc: object } | { reason: string }}
 */
export function readReportingPolicy(text) {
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
  if (problems(POLICY_SCHEMA, doc).length || hasRepeatedKey(text) || !digitsOnly(text)) {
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
