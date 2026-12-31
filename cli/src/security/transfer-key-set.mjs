// The Transfer key set's rules and a key's id, apart from the sealed transfer
// so that Reporting eligibility can check a policy's key set without
// importing the module that runs age. It starts no process and reaches no
// network. The key set's place in the reporting policy is in
// docs/design/reporting-eligibility.md.
// See ADR 0075

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";

// The bundle writes the schema in this place, on one line.
// prettier-ignore
const SCHEMA = JSON.parse(
  readFileSync(new URL("../../transfer-key-set.schema.json", import.meta.url), "utf8"),
);

const whole = (v) => Number.isSafeInteger(v) && v >= 0;

function frozen(value) {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

function copied(value) {
  try {
    return { value: structuredClone(value) };
  } catch {
    return null;
  }
}

/**
 * A key's id: `sha256:` and the hex SHA-256 of its recipient's UTF-8 bytes.
 * @param {string} recipient
 * @returns {string}
 */
export function keyId(recipient) {
  if (typeof recipient !== "string") throw new TypeError("a recipient is a string");
  return `sha256:${createHash("sha256").update(Buffer.from(recipient, "utf8")).digest("hex")}`;
}

function keySetFits(set) {
  if (problems(SCHEMA, set).length) return false;
  const ids = new Set(set.keys.map((k) => k.id));
  const recipients = new Set(set.keys.map((k) => k.recipient));
  return (
    ids.size === set.keys.length &&
    recipients.size === set.keys.length &&
    set.keys.filter((k) => k.state === "active").length <= 1 &&
    set.keys.every(
      (k) =>
        k.id === keyId(k.recipient) &&
        (k.state === "retiring") === Object.hasOwn(k, "until") &&
        (k.until === undefined || whole(k.until)),
    )
  );
}

/**
 * The Transfer key set, checked and frozen. It throws a `TypeError` that names
 * no value on anything else.
 * @param {object} value
 * @returns {Readonly<{ version: 1, keys: ReadonlyArray<{ id: string, recipient: string, state: string, until?: number }> }>}
 */
export function transferKeySet(value) {
  const copy = copied(value);
  if (copy === null || !keySetFits(copy.value)) {
    throw new TypeError("the transfer key set is not valid");
  }
  return frozen(copy.value);
}
