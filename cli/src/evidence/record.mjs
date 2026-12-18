// A revision-specific evidence record: one comparison of a Before and an After,
// each taken on a named revision, with its status, where it is stored, who can
// open it and how long it lasts. Pure data; nothing here reads a file or the
// network. Contract suite: scripts/evidence-record.static.test.mjs.

import { EVIDENCE_STATUSES } from "../stage/result.mjs";

export const EVIDENCE_RECORD_VERSION = 1;
export const EVIDENCE_KINDS = Object.freeze(["cli-output", "web-still", "mobile-still"]);
export const EVIDENCE_STORAGES = Object.freeze(["local-only", "github", "artifact", "consumer"]);
export const EVIDENCE_ACCESS = Object.freeze([
  "this-machine",
  "repository",
  "organization",
  "public",
  "consumer-defined",
]);
export const EVIDENCE_RETENTION = Object.freeze([
  "working-folder",
  "days",
  "until-deleted",
  "consumer-defined",
]);

/** Captured output past this is cut, so one noisy command cannot fill the body. */
export const OBSERVATION_TEXT_CAP = 4_000;
export const MAX_MISSING_TOOLS = 10;

const evidenceMatches = (re, v) => typeof v === "string" && re.test(v);
const EVIDENCE_REVISION = /^[0-9a-f]{40}$/;
/** An https location of plain URL characters: no markup, quote, backtick, space or control character. */
const EVIDENCE_REF = /^https:\/\/[A-Za-z0-9._~:/?#@!$&'()*+,;=%\[\]-]{1,500}$/;
const EVIDENCE_SHA256 = /^[0-9a-f]{64}$/;
const EVIDENCE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const evidenceIsText = (v) => typeof v === "string" && v.trim() !== "";
const evidenceIsObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const evidenceOnlyKeys = (value, allowed) => Object.keys(value).every((k) => allowed.includes(k));

/** A file path that stays under the working folder: relative, no `..`, no backslash. */
const evidenceIsRelativePath = (v) =>
  evidenceIsText(v) &&
  !v.startsWith("/") &&
  !v.includes("\\") &&
  !v.split("/").some((part) => part === ".." || part === "") &&
  !/[\u0000-\u001f]/.test(v);

export const isStill = (kind) => kind === "web-still" || kind === "mobile-still";

/** Why an observation of this kind is not one, or null. */
function evidenceObservationProblem(kind, o) {
  if (!evidenceIsObject(o)) return "is not an object";
  if (kind === "cli-output") {
    if (!evidenceOnlyKeys(o, ["command", "exitCode", "output"]))
      return "has a key it does not define";
    if (!evidenceIsText(o.command) || o.command.length > 500 || /[\u0000-\u001f]/.test(o.command))
      return "has no command of one short line";
    if (!Number.isInteger(o.exitCode)) return "has no integer exit code";
    if (typeof o.output !== "string") return "has no output text";
    if (o.output.length > OBSERVATION_TEXT_CAP) return "has output over the cap";
    return null;
  }
  if (!evidenceOnlyKeys(o, ["file", "sha256"])) return "has a key it does not define";
  if (!evidenceIsRelativePath(o.file)) return "has no file path under the working folder";
  if (!evidenceMatches(EVIDENCE_SHA256, o.sha256)) return "has no sha256 of the file";
  return null;
}

export function evidenceStorageProblem(s) {
  if (!evidenceIsObject(s)) return "has no storage";
  if (!evidenceOnlyKeys(s, ["type", "ref", "access", "retention"]))
    return "has a storage key it does not define";
  if (!EVIDENCE_STORAGES.includes(s.type))
    return `has a storage type that is not ${EVIDENCE_STORAGES.join(", ")}`;
  if (!EVIDENCE_ACCESS.includes(s.access)) return "has no known access";
  const r = s.retention;
  if (
    !evidenceIsObject(r) ||
    !evidenceOnlyKeys(r, ["policy", "days"]) ||
    !EVIDENCE_RETENTION.includes(r.policy)
  )
    return "has no known retention";
  if (
    r.policy === "days" ? !(Number.isInteger(r.days) && r.days >= 1 && r.days <= 400) : "days" in r
  )
    return "has retention days that do not match its policy";
  if ((s.type === "local-only") !== (r.policy === "working-folder"))
    return "has a retention that does not fit its type";
  if (s.type === "local-only") {
    if (s.ref !== undefined || s.access !== "this-machine")
      return "is local-only but says it is reachable";
  } else if (!evidenceIsText(s.ref) || !evidenceMatches(EVIDENCE_REF, s.ref)) {
    return "is stored outside the machine but has no https reference";
  } else if (s.access === "this-machine") {
    return "is stored outside the machine but says only this machine can open it";
  }
  return null;
}

/**
 * Why `value` is no evidence record, or null. The reason is the kit's own words.
 * @param {unknown} value
 */
export function evidenceRecordProblem(value) {
  if (!evidenceIsObject(value)) return "it is not an object";
  if (
    !evidenceOnlyKeys(value, [
      "version",
      "id",
      "kind",
      "status",
      "reason",
      "missingTools",
      "base",
      "head",
      "storage",
    ])
  )
    return "it has a key the record does not define";
  if (value.version !== EVIDENCE_RECORD_VERSION) return "its version is not one this reader knows";
  if (!evidenceMatches(EVIDENCE_ID, value.id)) return "its id is not a lower-case word";
  if (!EVIDENCE_KINDS.includes(value.kind)) return `its kind is not ${EVIDENCE_KINDS.join(", ")}`;
  if (!EVIDENCE_STATUSES.includes(value.status))
    return `its status is not ${EVIDENCE_STATUSES.join(", ")}`;
  if ("reason" in value && !evidenceIsText(value.reason)) return "its reason is not non-empty text";
  if ("missingTools" in value) {
    const t = value.missingTools;
    if (
      !Array.isArray(t) ||
      t.length === 0 ||
      t.length > MAX_MISSING_TOOLS ||
      !t.every((x) => evidenceMatches(/^[\w.+-]{1,64}$/, x))
    )
      return "its missing tools are not a short list of tool names";
  }
  for (const side of ["base", "head"]) {
    const s = value[side];
    if (!evidenceIsObject(s) || !evidenceOnlyKeys(s, ["revision", "observation"]))
      return `its ${side} is not a known object`;
    if (!evidenceMatches(EVIDENCE_REVISION, s.revision)) return `its ${side} has no full revision`;
    if ("observation" in s) {
      const why = evidenceObservationProblem(value.kind, s.observation);
      if (why) return `its ${side} observation ${why}`;
    }
  }
  if (value.base.revision === value.head.revision) return "its base and head are the same revision";
  const sides = ["base", "head"].filter((s) => "observation" in value[s]);
  if (value.status === "verified" && sides.length !== 2)
    return "a verified record needs both observations";
  if (value.status === "partial" && sides.length !== 1)
    return "a partial record has exactly one observation";
  if (
    ["pending", "unavailable", "inapplicable"].includes(value.status) &&
    !evidenceIsText(value.reason)
  )
    return "this status needs a reason";
  if (value.status === "partial" && !evidenceIsText(value.reason))
    return "a partial record needs a reason";
  if (["pending", "unavailable", "inapplicable"].includes(value.status) && sides.length)
    return "this status has no observation";
  if (value.status === "verified" && "reason" in value) return "a verified record has no reason";
  const bad = evidenceStorageProblem(value.storage);
  if (bad) return `its storage ${bad}`;
  return null;
}

/**
 * The record in one shape, or why it is none. Never throws.
 * @param {unknown} value
 * @returns {{ ok: true, record: object } | { ok: false, problem: string }}
 */
export function parseEvidenceRecord(value) {
  const problem = evidenceRecordProblem(value);
  return problem === null ? { ok: true, record: structuredClone(value) } : { ok: false, problem };
}

/** The storage of a capture that has not left the machine. */
export const LOCAL_STORAGE = Object.freeze({
  type: "local-only",
  access: "this-machine",
  retention: Object.freeze({ policy: "working-folder" }),
});
