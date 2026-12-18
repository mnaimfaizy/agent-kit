// A Stage's result as data: a legacy title and body, or the version 1 shape
// with an outcome and each section's text. Readers take both and no producer
// writes version 1 yet. All of it is the agent's, so a reader decides nothing
// from it. implement-publish.mjs holds a copy of the check, because a workflow
// stages it alone; scripts/stage-result.static.test.mjs holds the two equal.
// See ADR 0063.

export const STAGE_RESULT_VERSION = 1;
export const STAGE_OUTCOMES = Object.freeze(["complete", "partial", "blocked", "failed"]);
export const EVIDENCE_STATUSES = Object.freeze([
  "verified",
  "partial",
  "pending",
  "unavailable",
  "inapplicable",
]);
/** The most the result holds: past it, nothing is published. */
export const MAX_RESULT_BYTES = 64 * 1024;
export const MAX_OUTSTANDING = 20;

const RESULT_KEYS = [
  "version",
  "outcome",
  "title",
  "why",
  "summary",
  "changes",
  "evidence",
  "decisions",
  "tests",
  "risk",
  "outstanding",
  "diagnostic",
];
const EVIDENCE_OBJECT_KEYS = ["status", "before", "after", "reason"];
const RESULT_TEXT_KEYS = ["why", "summary", "changes", "decisions", "tests", "risk", "diagnostic"];

const isResultText = (v) => typeof v === "string" && v.trim() !== "";
const isResultObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOnlyKeys = (value, allowed) => Object.keys(value).every((k) => allowed.includes(k));

/**
 * Why `value` is no Stage result, or null when it is one. The reason is the
 * kit's own words: nothing of the agent's goes into it.
 * @param {unknown} value
 */
function shapeProblem(value) {
  if (!isResultObject(value)) return "it is not one object";
  if (!("version" in value)) {
    return Object.keys(value).sort().join(",") === "body,title" &&
      isResultText(value.title) &&
      isResultText(value.body)
      ? null
      : "it is not one object with a title and a body";
  }
  if (!hasOnlyKeys(value, RESULT_KEYS)) return "it has a key the result does not define";
  if (value.version !== STAGE_RESULT_VERSION) return "its version is not one this reader knows";
  if (!STAGE_OUTCOMES.includes(value.outcome)) {
    return `its outcome is not ${STAGE_OUTCOMES.join(", ")}`;
  }
  if (!isResultText(value.title)) return "its title is not non-empty text";
  for (const key of RESULT_TEXT_KEYS) {
    if (key in value && !isResultText(value[key])) return `its ${key} is not non-empty text`;
  }
  if ("outstanding" in value) {
    const list = value.outstanding;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_OUTSTANDING) {
      return `its outstanding list is not one to ${MAX_OUTSTANDING} items`;
    }
    if (!list.every(isResultText)) return "an outstanding item is not non-empty text";
  }
  if ("evidence" in value) {
    const e = value.evidence;
    if (!isResultObject(e) || !hasOnlyKeys(e, EVIDENCE_OBJECT_KEYS))
      return "its evidence is not a known object";
    if (!EVIDENCE_STATUSES.includes(e.status)) {
      return `its evidence status is not ${EVIDENCE_STATUSES.join(", ")}`;
    }
    for (const key of ["before", "after", "reason"]) {
      if (key in e && !isResultText(e[key])) return `its evidence ${key} is not non-empty text`;
    }
    if (
      ["verified", "partial"].includes(e.status) &&
      !(isResultText(e.before) && isResultText(e.after))
    ) {
      return "its evidence has a status that needs both a before and an after";
    }
    if (["pending", "unavailable", "inapplicable"].includes(e.status) && !isResultText(e.reason)) {
      return "its evidence has a status that needs a reason";
    }
  }
  // Each outcome has to say what it is about, or the page would show it blank.
  if (value.outcome === "complete" && !isResultText(value.changes))
    return "complete work has no changes";
  if (value.outcome === "partial" && !("outstanding" in value)) {
    return "partial work does not list what is outstanding";
  }
  if (value.outcome === "blocked" && !("outstanding" in value)) {
    return "blocked work does not say what blocks it";
  }
  if (value.outcome === "failed" && !isResultText(value.diagnostic)) {
    return "failed work has no diagnostic";
  }
  return null;
}

/**
 * Why `data` is no Stage result, or null when it is one.
 * @param {Buffer | string} data
 * @returns {string | null}
 */
export function invalidStageResult(data) {
  const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.length;
  if (bytes > MAX_RESULT_BYTES) {
    return `the file there is over the size cap of ${MAX_RESULT_BYTES / 1024} KiB`;
  }
  let value;
  try {
    value = JSON.parse(data.toString("utf8"));
  } catch {
    return "the file there is not JSON";
  }
  const problem = shapeProblem(value);
  return problem === null
    ? null
    : `the file there does not match the Stage result's schema: ${problem}`;
}

/** A legacy title and body as complete work, with no check of either: the caller has its own. */
export function legacyStageResult({ title, body }) {
  return { legacy: true, outcome: "complete", title, changes: body, outstanding: [] };
}

/**
 * The result in one shape, whichever it was written in.
 * @param {unknown} value an object `invalidStageResult` accepted
 */
export function normaliseStageResult(value) {
  if (shapeProblem(value) !== null) throw new Error("not a Stage result");
  if (!("version" in value)) return legacyStageResult(value);
  return { legacy: false, outstanding: [], ...value };
}

/**
 * @param {Buffer | string} data
 * @returns {{ ok: true, result: ReturnType<typeof normaliseStageResult> } | { ok: false, reason: string }}
 */
export function parseStageResult(data) {
  const reason = invalidStageResult(data);
  if (reason !== null) return { ok: false, reason };
  return { ok: true, result: normaliseStageResult(JSON.parse(data.toString("utf8"))) };
}
