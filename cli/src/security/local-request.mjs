// What the two accounts of a local publication must agree on: the modes and the
// check of the folders they share, a request's name, and when a receipt is the
// one of a run. The engine imports this module, so it names nothing that only
// the publisher's account may know.
// See ADR 0075

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { problems } from "../harness/custom/schema.mjs";
import { deliveryIdentity } from "./audit-delivery.mjs";

const RECEIPT_SCHEMA = JSON.parse(
  readFileSync(new URL("../../delivery-receipt.schema.json", import.meta.url), "utf8"),
);

export const FOLDER_MODE = 0o2750;
export const FILE_MODE = 0o640;
const NAME = /^[0-9a-f]{64}$/;

export const permissions = (info) => info.mode & 0o7777;

/** The name of an execution's request, and of its receipt. */
export const requestName = (key) => createHash("sha256").update(key).digest("hex");
export const isRequestName = (name) => NAME.test(name);

export const isInside = (path, other) => path === other || path.startsWith(`${other}${sep}`);

/**
 * One of the two shared folders, or null when it is a link, is not `owner`'s or
 * has another mode.
 * @param {unknown} path
 * @param {number} owner
 * @param {(path: string, info: import("node:fs").Stats) => { uid: number, gid: number, mode: number }} look
 * @returns {{ real: string, group: number } | null}
 */
export function sharedFolder(path, owner, look) {
  try {
    if (typeof path !== "string" || !isAbsolute(path)) return null;
    const info = lstatSync(path);
    const seen = look(path, info);
    if (!info.isDirectory() || seen.uid !== owner || permissions(seen) !== FOLDER_MODE) return null;
    return { real: realpathSync(path), group: seen.gid };
  } catch {
    return null;
  }
}

/** Whether a value has the form of a Delivery receipt, whatever run it is of. */
export const isReceipt = (value) =>
  problems(RECEIPT_SCHEMA, value).length === 0 && Number.isSafeInteger(value.confirmed);

/**
 * Whether a receipt has its form and is the one of this execution and destination.
 * @param {unknown} receipt
 * @param {object} execution the Execution identity
 * @param {number} destination
 * @returns {boolean}
 */
export function receiptFits(receipt, execution, destination) {
  return (
    isReceipt(receipt) &&
    receipt.delivery === deliveryIdentity(execution, destination) &&
    isDeepStrictEqual(receipt.execution, execution) &&
    receipt.destination === destination
  );
}
