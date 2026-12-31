// The canonical byte form of a JSON value and the Delivery identity built from
// it. It loads no schema, so that the Dispatcher's bundle can hold it.
// See ADR 0075

import { createHash } from "node:crypto";

const isPlainJsonObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// UTF-8 byte order is code-point order.
const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isPlainJsonObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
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
export function canonicalBytes(payload) {
  return Buffer.from(canonical(payload), "utf8");
}

/**
 * The delivery identity: bound to the execution and the destination, not to the
 * digest, so other content for the same delivery is a conflict and not a second delivery.
 * @param {object} execution the execution identity
 * @param {number} destination the Reporting destination's numeric id
 * @returns {string}
 */
export function deliveryIdentity(execution, destination) {
  const bytes = canonicalBytes({ version: 1, execution, destination });
  return createHash("sha256").update(bytes).digest("hex");
}
