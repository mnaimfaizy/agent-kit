// Reads the CI recovery records a person points the report at: one JSON file holding them all, or a
// folder with one `<key>.json` each. No store is chosen for them yet, so a local copy is the
// only way to supply them. It only reads: it never follows a link, and a
// file that is too big, damaged or not a plain file is unknown rather than an error that hides the
// rest of the report.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { UNREADABLE, recoveryRecordsReport, unreadableRecord } from "../../ci-recovery/report.mjs";
import { unknown } from "./recovery-figure.mjs";

export const MAX_RECORD_BYTES = 2 * 1024 * 1024;
export const RECORD_KEYS = Object.freeze([
  "incidents",
  "budget",
  "history",
  "controls",
  "proposals",
  "audits",
  "estimates",
  "lastObservation",
  "permissionProblems",
]);

/** The parsed file, or an `unreadableRecord` that says why not. */
function readJson(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    return unreadableRecord("unreadable");
  }
  if (!stat.isFile()) return unreadableRecord("not a plain file");
  if (stat.size > MAX_RECORD_BYTES) return unreadableRecord("oversized");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return unreadableRecord("unreadable");
  }
}

/**
 * @param {string} path a file or a folder
 * @returns {{ records: object } | { refusal: string }} `refusal` when the path names nothing
 */
export function readRecoveryFiles(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return { refusal: `${path} does not exist` };
  }
  if (stat.isSymbolicLink()) return { refusal: `${path} is a link, not a file or folder` };
  if (stat.isFile()) {
    const whole = readJson(path);
    const plain = whole !== null && typeof whole === "object" && !Array.isArray(whole);
    if (!plain || typeof whole[UNREADABLE] === "string") {
      // One damaged bundle leaves every record in it unknown, each with the same reason.
      const reason = plain ? whole[UNREADABLE] : "unreadable";
      return { records: Object.fromEntries(RECORD_KEYS.map((k) => [k, unreadableRecord(reason)])) };
    }
    return {
      records: Object.fromEntries(
        RECORD_KEYS.filter((k) => Object.hasOwn(whole, k)).map((k) => [k, whole[k]]),
      ),
    };
  }
  if (!stat.isDirectory()) return { refusal: `${path} is not a file or folder` };
  let present;
  try {
    present = new Set(readdirSync(path));
  } catch {
    return { refusal: `${path} could not be listed` };
  }
  const records = {};
  for (const key of RECORD_KEYS) {
    if (!present.has(`${key}.json`)) continue;
    const found = readJson(join(path, `${key}.json`));
    if (found !== undefined) records[key] = found;
  }
  return { records };
}

/**
 * The records model for the report or the dashboard.
 * @param {{ path: string, now: number, days: number, recoveryIdentity?: string, comments?: object[] }} input
 *   `comments` are the pull request comments of the tasks read, for the proposal decision lines
 * @returns {{ refusal: string } | { report: object }} the model, or one `unknown` figure when nothing could be read
 */
export function loadRecoveryRecords({ path, now, days, recoveryIdentity, comments }) {
  const read = readRecoveryFiles(path);
  if (read.refusal) return { refusal: read.refusal };
  const bare = (login) =>
    String(login ?? "")
      .toLowerCase()
      .replace(/\[bot\]$/, "");
  try {
    const { report } = recoveryRecordsReport({
      ...read.records,
      now,
      days,
      // Without a login to trust, no decision line can be told from a forged one: none is read.
      ...(recoveryIdentity
        ? { comments, isRecovery: (login) => bare(login) === bare(recoveryIdentity) }
        : {}),
    });
    return { report };
  } catch {
    return { report: unknown("the recovery records could not be put together") };
  }
}
