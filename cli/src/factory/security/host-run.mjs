// The host reader: from the engine's own record and the receipts folder, whether
// the confidential audit of one Claim on the Orchestrate engine is the one asked
// for, how it ended, and the receipt of its delivery. It writes nothing and
// starts nothing, and the first row that is no clear yes holds the answer with
// its reason alone. A missing package check is the last row: it holds only a
// completed audit, and that answer keeps what was read, so that a delivery that
// arrived is not shown as missing. The sweep's bundle does not hold this reader.
// See ADR 0075

import { isAbsolute, join } from "node:path";

import {
  FILE_MODE,
  isReceipt,
  permissions,
  receiptFits,
  requestName,
  sharedFolder,
} from "../../security/local-request.mjs";
import {
  isRecord,
  MAX_JSON,
  parsed,
  present,
  readPlainFile,
  readRecord,
} from "../run/confidential-record.mjs";

const COMMIT = /^[0-9a-f]{40}$/;
const NONCE = /^[A-Za-z0-9._:+-]+$/;
const DIGEST = /^[0-9a-f]{64}$/;
/** The item's implementation when no package check names the archive. */
const UNPROVEN = "unproven";

const matching = (pattern) => (v) => typeof v === "string" && pattern.test(v);
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;
const path = (v) => typeof v === "string" && isAbsolute(v);
const commit = matching(COMMIT);
/** A record that holds each of `form`'s keys in its form, and may hold others. */
const shaped = (form) => (v) =>
  isRecord(v) && Object.entries(form).every(([k, check]) => Object.hasOwn(v, k) && check(v[k]));
const exactly = (form) => (v) =>
  shaped(form)(v) && Reflect.ownKeys(v).length === Object.keys(form).length;

const INPUT = exactly({
  claim: shaped({
    engine: (v) => v === "orchestrate",
    stage: (v) => v === "security",
    claim: matching(NONCE),
  }),
  issue: positiveId,
  source: positiveId,
  revision: exactly({ mode: (v) => v === "pr", head: commit, base: commit }),
  stateDir: path,
  host: shaped({ receipts: path, publisher: positiveId, group: Number.isSafeInteger }),
  // Judged by its own row.
  checked: () => true,
});
const CHECKED = exactly({ archive: exactly({ sha256: matching(DIGEST) }) });

class Held extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
const need = (holds, reason) => {
  if (!holds) throw new Held(reason);
};

/** The receipt in its form, whatever run it is of, or null when there is none. */
function receiptIn({ receipts, publisher, group }, name, look) {
  need(sharedFolder(receipts, publisher, look)?.group === group, "receipt-unsafe");
  const at = join(receipts, name);
  try {
    if (!present(at)) return null;
  } catch {
    throw new Held("receipt-unsafe");
  }
  const bytes = readPlainFile(at, MAX_JSON, (info) => {
    const seen = look(at, info);
    return seen.uid === publisher && permissions(seen) === FILE_MODE;
  });
  const receipt = bytes === null ? undefined : parsed(bytes);
  need(isReceipt(receipt), "receipt-unsafe");
  return receipt;
}

function found({ claim: { claim }, issue, source, revision, stateDir, host, checked }, owners) {
  const { uid, look = (_, info) => info } = owners;
  const record = readRecord(stateDir, claim, { uid });
  need(record !== null, "record-missing");
  const { mode, head, base } = revision;
  // The record's reader takes only the key of this Claim and the record's own source.
  need(
    record.issue === issue &&
      record.source === source &&
      record.head === head &&
      record.base === base,
    "record-foreign",
  );
  need(record.teardown === "confirmed" && record.plaintext_gone === true, "teardown");

  const { key } = record;
  const receipt = receiptIn(host, requestName(key), look);
  const execution = { version: 1, source, mode, head, base, execution: key };
  const isDelivered = receipt !== null && receiptFits(receipt, execution, record.destination);
  const isProven = CHECKED(checked);
  const item = Object.freeze({
    kind: "host",
    claim,
    source,
    mode,
    head,
    base,
    key,
    implementation: isProven ? `sha256:${checked.archive.sha256}` : UNPROVEN,
    attempt: 1,
    completed: record.state === "ended" && record.word !== undefined,
    at: record.ended_at,
  });
  const { destination } = record;
  if (!isProven && item.completed) {
    const reason = "implementation-unproven";
    return Object.freeze({ state: "held", reason, item, receipt, destination });
  }
  const passed = { clean: "pass", held: "held" }[record.word];
  const result = item.completed && isDelivered && passed ? passed : "no-pass";
  return Object.freeze({ state: "found", item, receipt, result, destination });
}

/**
 * Finds and judges the confidential audit that the engine ran for a Claim. It throws, before it
 * reads anything, on an input out of its form; what the disk holds, or does not, ends in one of
 * the two states.
 * @param {{ claim: { engine: string, claim: string, stage: string }, issue: number, source: number,
 *   revision: { mode: "pr", head: string, base: string }, stateDir: string,
 *   host: import("../run/confidential-handover.mjs").HostSettings,
 *   checked: { archive: { sha256: string } } | null }} input
 *   `source` is the repository's id, `stateDir` the engine's state folder and `host` its checked
 *   settings. `checked` holds the `archive` of the result line that the package check gave for the
 *   installed Kit. It proves nothing by itself: the caller answers for it.
 * @param {{ uid?: number, look?: (path: string, info: import("node:fs").Stats) => { uid: number, gid: number, mode: number } }} [owners]
 *   only tests pass one: the engine's account, and how the publisher's files are seen
 * @returns {{ state: "found", item: object, receipt: object | null, result: "pass" | "held" | "no-pass", destination: number }
 *   | { state: "held", reason: "implementation-unproven", item: object, receipt: object | null, destination: number }
 *   | { state: "held", reason: string }}
 *   `destination` is the Host run record's, also without a receipt.
 */
export function readHostRun(input, owners = {}) {
  if (!INPUT(input)) throw new TypeError("readHostRun: the input is not in its form");
  try {
    return found(input, owners);
  } catch (error) {
    if (!(error instanceof Held)) throw error;
    return Object.freeze({ state: "held", reason: error.reason });
  }
}
