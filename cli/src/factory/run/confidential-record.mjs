// The Host run record: what the engine knows of one confidential audit, kept so
// that a start after a kill can finish what was left. Only the engine writes it,
// each time as a new file renamed over the old one. This module also reads what
// the audit handed over, and asks whether its process is surely gone. Whatever
// cannot be read is never taken for an answer.

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { TRANSFER_OUTPUT_CAP } from "../../exec.mjs";
import { problems } from "../../harness/custom/schema.mjs";
import { resultFits } from "../../host-check.mjs";
import { runIdOf } from "../records/engine-record.mjs";

const SCHEMA = JSON.parse(
  readFileSync(new URL("../../../host-run-record.schema.json", import.meta.url), "utf8"),
);
const RECORD = "record.json";
/** The most that one JSON file of the engine's or the host's may hold. */
export const MAX_JSON = 64 * 1024;
const PROC = "/proc";

/**
 * What a run's folder holds beside its record: the two files that the sealed
 * audit hands over, and the two private folders, which the Launcher puts beside them.
 */
export const RUN_FILES = Object.freeze({
  sealed: "transfer.age",
  handover: "handover.json",
  plain: "plain",
  sbx: "sbx",
});

/** The key of a Claim's one audit. */
export const executionKey = (source, claim) => `orchestrate:${source}:${claim}`;

export const confidentialDir = (stateDir) => join(stateDir, "confidential");

/** A Claim's folder. It throws for a Claim that could name another folder. */
export function runFolder(stateDir, claim) {
  runIdOf(claim);
  return join(confidentialDir(stateDir), claim);
}

// A new folder's place. No Claim starts with a dot, so a kill leaves nothing that a Claim names.
const unfinished = (stateDir, claim) => join(confidentialDir(stateDir), `.${claim}`);

export const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const whole = (v) => Number.isSafeInteger(v) && v >= 0;
const positive = (v) => whole(v) && v > 0;
export const present = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const ownUid = () => process.getuid();

/** Makes a new or a renamed entry of the folder outlive a crash of the computer. */
export function flushFolder(folder) {
  const fd = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Whether a record breaks a rule that its schema cannot state. */
function contradicts(r) {
  const numbers = [r.source, r.issue, r.started_at];
  if (r.child !== undefined) numbers.push(r.child.pid);
  if (r.destination !== undefined) numbers.push(r.destination);
  if (r.ended_at !== undefined) numbers.push(r.ended_at);
  if (!numbers.every(positive)) return true;
  const admitted = r.destination !== undefined;
  const over = r.state !== undefined;
  const { runtime, template, volumes } = r.sandbox ?? {};
  return (
    admitted !== (r.transfer_key !== undefined) ||
    (!admitted && [r.sandbox, r.teardown, r.state].some((v) => v !== undefined)) ||
    (template !== undefined && runtime !== "sbx") ||
    (volumes !== undefined && runtime === "sbx") ||
    over !== (r.ended_at !== undefined) ||
    over !== (r.plaintext_gone !== undefined) ||
    (r.word !== undefined && r.state !== "ended") ||
    (r.handed_over !== undefined && !over) ||
    (r.package !== undefined && !resultFits(r.package.result))
  );
}

const valid = (record, claim) =>
  problems(SCHEMA, record).length === 0 &&
  !contradicts(record) &&
  record.key === executionKey(record.source, claim);

function write(folder, record) {
  const next = join(folder, `.${RECORD}`);
  rmSync(next, { force: true });
  const fd = openSync(next, "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, `${JSON.stringify(record)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(next, join(folder, RECORD));
  flushFolder(folder);
}

/**
 * Makes a Claim's folder with its first record in it, in one step: a folder
 * without a record would tell nobody what it is. It throws when the Claim has a
 * folder already, since one Claim has one audit.
 * @param {string} stateDir
 * @param {string} claim
 * @param {object} record
 */
export function createRecord(stateDir, claim, record) {
  if (!valid(record, claim)) throw new Error("the record does not have its form");
  const folder = runFolder(stateDir, claim);
  const all = confidentialDir(stateDir);
  mkdirSync(all, { recursive: true, mode: 0o700 });
  const found = lstatSync(all);
  if (!found.isDirectory() || found.uid !== ownUid()) {
    throw new Error("the folder of the records is not the engine's own");
  }
  chmodSync(all, 0o700);
  if (present(folder)) throw new Error("the Claim has a record already");
  const making = unfinished(stateDir, claim);
  rmSync(making, { recursive: true, force: true });
  mkdirSync(making, { mode: 0o700 });
  chmodSync(making, 0o700);
  write(making, record);
  renameSync(making, folder);
  flushFolder(all);
}

/** Writes a Claim's record over the last one. When it returns, the record is on the disk. */
export function storeRecord(stateDir, claim, record) {
  if (!valid(record, claim)) throw new Error("the record does not have its form");
  write(runFolder(stateDir, claim), record);
}

/**
 * The bytes of a regular file that `fits` accepts, or null: a link, a larger
 * file or no file.
 * @param {string} path
 * @param {number} limit
 * @param {(info: import("node:fs").Stats) => boolean} fits
 */
export function readPlainFile(path, limit, fits) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit || !fits(info)) return null;
    return readFileSync(fd);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

const ownFile = (path, limit, uid) => readPlainFile(path, limit, (info) => info.uid === uid);

/** The value of a JSON text in UTF-8, or undefined. */
export function parsed(bytes) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

/**
 * A Claim's record, or null when it is missing, malformed, or not this
 * account's. Nothing may touch the folder then.
 * @param {string} stateDir
 * @param {string} claim
 * @param {{ uid?: number }} [opts]  `uid` is the engine's account; only tests pass one
 * @returns {object | null}
 */
export function readRecord(stateDir, claim, { uid = ownUid() } = {}) {
  try {
    const folder = runFolder(stateDir, claim);
    const found = lstatSync(folder);
    if (!found.isDirectory() || found.uid !== uid) return null;
    const bytes = ownFile(join(folder, RECORD), MAX_JSON, uid);
    const record = bytes === null ? undefined : parsed(bytes);
    return isRecord(record) && valid(record, claim) ? record : null;
  } catch {
    return null;
  }
}

/**
 * Every folder that has the form of a Claim, with its record, or null for one
 * that cannot be read.
 * @returns {{ claim: string, record: object | null }[]}
 */
export function listRecords(stateDir, opts) {
  let names;
  try {
    names = readdirSync(confidentialDir(stateDir)).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((claim) => {
    try {
      runIdOf(claim);
    } catch {
      return [];
    }
    return [{ claim, record: readRecord(stateDir, claim, opts) }];
  });
}

/** Removes a Claim's folder with everything in it. */
export function removeRecord(stateDir, claim) {
  const folder = runFolder(stateDir, claim);
  // Out of its name first, so that a kill half way never leaves a folder without its record.
  const leaving = unfinished(stateDir, claim);
  rmSync(leaving, { recursive: true, force: true });
  renameSync(folder, leaving);
  rmSync(leaving, { recursive: true, force: true, maxRetries: 3 });
  flushFolder(confidentialDir(stateDir));
}

/** Removes the folders that a kill left half made or half removed. Only a start may, before any run. */
export function removeUnfinished(stateDir) {
  if (!present(confidentialDir(stateDir))) return;
  for (const name of readdirSync(confidentialDir(stateDir))) {
    if (!name.startsWith(".")) continue;
    try {
      runIdOf(name.slice(1));
    } catch {
      continue;
    }
    rmSync(unfinished(stateDir, name.slice(1)), { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Whether the run's private folder is gone. A folder that cannot be looked at is not. */
export function plaintextGone(folder) {
  try {
    return !present(join(folder, RUN_FILES.plain));
  } catch {
    return false;
  }
}

const holds = (value, names) =>
  isRecord(value) && Object.keys(value).sort().join() === [...names].sort().join();
const counted = (v) => v === null || whole(v);

/** Whether a hand-over has the form that the confidential workflow accepts. */
function handoverFits(h) {
  if (!holds(h, ["ciphertext", "expires_at", "usage", "word"])) return false;
  const { ciphertext, usage } = h;
  if (!["clean", "held", "incomplete"].includes(h.word) || !positive(h.expires_at)) return false;
  if (ciphertext === "none") {
    if (h.word !== "incomplete") return false;
  } else if (
    !holds(ciphertext, ["size", "sha256"]) ||
    !positive(ciphertext.size) ||
    typeof ciphertext.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(ciphertext.sha256)
  ) {
    return false;
  }
  return (
    holds(usage, ["credential", "model", "split", "stopped", "tokens"]) &&
    ["api-key", "subscription"].includes(usage.credential) &&
    (usage.model === null || typeof usage.model === "string") &&
    usage.stopped === null &&
    counted(usage.tokens) &&
    holds(usage.split, ["cache_read", "cache_write", "input", "output"]) &&
    Object.values(usage.split).every(counted)
  );
}

/**
 * What the audit left to hand over, or null when its file is missing or
 * malformed. `ciphertext` holds the sealed bytes only when they fit the file;
 * `fits` is also true when the file says that there are none.
 * @param {string} folder the Claim's folder
 * @param {{ uid?: number }} [opts]
 * @returns {{ handover: object, ciphertext: Buffer | null, fits: boolean } | null}
 */
export function readHandover(folder, { uid = ownUid() } = {}) {
  const bytes = ownFile(join(folder, RUN_FILES.handover), MAX_JSON, uid);
  const handover = bytes === null ? undefined : parsed(bytes);
  if (!handoverFits(handover)) return null;
  if (handover.ciphertext === "none") return { handover, ciphertext: null, fits: true };
  const sealed = ownFile(join(folder, RUN_FILES.sealed), TRANSFER_OUTPUT_CAP, uid);
  const fits =
    sealed !== null &&
    sealed.length === handover.ciphertext.size &&
    createHash("sha256").update(sealed).digest("hex") === handover.ciphertext.sha256;
  return { handover, ciphertext: fits ? sealed : null, fits };
}

/**
 * The fields of a run's end. A run that the engine cancelled stays cancelled,
 * whatever it left, and only one that ended has a word.
 * @param {object} record
 * @param {string} folder the Claim's folder
 * @param {{ ended: boolean, now: number, uid?: number }} end
 */
export function endOf(record, folder, { ended, now, uid }) {
  const state = ended && record.cancelled === undefined ? "ended" : "cancelled";
  const left = state === "ended" ? readHandover(folder, { uid }) : null;
  return {
    ended_at: now,
    state,
    ...(left?.fits ? { word: left.handover.word } : {}),
    plaintext_gone: plaintextGone(folder),
  };
}

/** The id of this boot of the computer. Another text would pass for another boot, so it throws. */
function bootOf(proc) {
  const text = readFileSync(join(proc, "sys/kernel/random/boot_id"), "utf8").trim();
  if (!new RegExp(SCHEMA.properties.child.properties.boot.pattern).test(text)) {
    throw new Error("the boot's id could not be read");
  }
  return text;
}

/**
 * One process as /proc shows it, or null when there is none. The name in field
 * 2 can hold spaces and brackets, so the fields count from its last bracket.
 * https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html
 */
function processOf(proc, pid) {
  let text;
  try {
    text = readFileSync(join(proc, String(pid), "stat"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ESRCH") return null;
    throw error;
  }
  const fields = text
    .slice(text.lastIndexOf(")") + 1)
    .trim()
    .split(" ");
  const [state, , group] = fields;
  const start = fields[19];
  const ended = state === "Z" || state === "X";
  // Linux shows the group -1 for a process that it is just removing.
  const hasGroup = /^\d+$/.test(group) || (ended && group === "-1");
  if (!/^[A-Za-z]$/.test(state) || !hasGroup || !/^\d+$/.test(start ?? "")) {
    throw new Error("a process could not be read");
  }
  return { ended, group: Number(group), start };
}

/**
 * How a record names a process. It throws when /proc cannot say it.
 * @param {number} pid
 * @param {{ proc?: string }} [opts]  `proc` is the folder of /proc; only tests pass one
 */
export function identityOf(pid, { proc = PROC } = {}) {
  const found = processOf(proc, pid);
  if (found === null) throw new Error("the process is gone");
  return { pid, start: found.start, boot: bootOf(proc) };
}

/**
 * Whether a run's child and every process of its group are surely gone. A
 * record without a child has none: it does nothing before its id is stored.
 * @param {{ pid: number, start: string, boot: string } | undefined} child
 * @param {{ proc?: string }} [opts]
 */
export function childGone(child, { proc = PROC } = {}) {
  if (child === undefined) return true;
  try {
    if (bootOf(proc) !== child.boot) return true;
    const own = processOf(proc, child.pid);
    // Linux gives out no number again that a group still has.
    if (own !== null && own.start !== child.start) return true;
    if (own !== null && !own.ended) return false;
    return !readdirSync(proc)
      .filter((name) => /^\d+$/.test(name))
      .map((name) => processOf(proc, name))
      .some((other) => other !== null && !other.ended && other.group === child.pid);
  } catch {
    return false;
  }
}
