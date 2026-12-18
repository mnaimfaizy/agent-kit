// The comparison of a Before and an After, per kind, and the status the two
// observations add up to. Pure. Contract suite: scripts/evidence-record.static.test.mjs.
//

import {
  EVIDENCE_RECORD_VERSION,
  LOCAL_STORAGE,
  evidenceRecordProblem,
  isStill,
} from "./record.mjs";

// eslint-disable-next-line no-control-regex
const CLI_OUTPUT_ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** Output with what differs by terminal alone taken out: colour codes, CRLF, trailing blanks. */
export function normaliseCliOutput(text) {
  return String(text)
    .replace(CLI_OUTPUT_ANSI, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
}

/**
 * How two observations of one kind differ.
 * @returns {{ outcome: "changed" | "unchanged", differences: string[] }}
 */
export function compareObservations(kind, before, after) {
  const differences = [];
  if (isStill(kind)) {
    if (before.sha256 !== after.sha256) differences.push("the image differs");
  } else {
    if (before.command !== after.command) differences.push("the commands differ");
    if (before.exitCode !== after.exitCode)
      differences.push(`the exit code went from ${before.exitCode} to ${after.exitCode}`);
    if (normaliseCliOutput(before.output) !== normaliseCliOutput(after.output))
      differences.push("the output differs");
  }
  return { outcome: differences.length ? "changed" : "unchanged", differences };
}

/**
 * One record from what was collected. The status follows from it: both
 * observations is `verified`; one is `partial`; none with a missing tool is
 * `unavailable`; none otherwise `pending`; a change this kind of evidence
 * does not apply to is `inapplicable`.
 * @param {object} input
 * @param {string} input.id
 * @param {string} input.kind
 * @param {{revision: string, observation?: object}} input.base
 * @param {{revision: string, observation?: object}} input.head
 * @param {string[]} [input.missingTools]
 * @param {string} [input.reason]
 * @param {string} [input.inapplicable] why the evidence does not apply, when it does not
 * @param {object} [input.storage]
 */
export function buildEvidenceRecord({
  id,
  kind,
  base,
  head,
  missingTools = [],
  reason,
  inapplicable,
  storage = LOCAL_STORAGE,
}) {
  const tools = [...new Set(missingTools)];
  const have = [base, head].filter((s) => s.observation !== undefined).length;
  let status;
  let why = reason;
  if (inapplicable !== undefined) {
    status = "inapplicable";
    why = inapplicable;
    base = { revision: base.revision };
    head = { revision: head.revision };
  } else if (have === 2) {
    status = "verified";
    why = undefined;
  } else if (have === 1) {
    status = "partial";
    why ??= `only the ${base.observation === undefined ? "after" : "before"} was observed`;
  } else if (tools.length) {
    status = "unavailable";
    why ??= `a tool is missing: ${tools.join(", ")}`;
  } else {
    status = "pending";
    why ??= "no observation has been taken yet";
  }
  const record = {
    version: EVIDENCE_RECORD_VERSION,
    id,
    kind,
    status,
    ...(why === undefined ? {} : { reason: why }),
    ...(tools.length ? { missingTools: tools } : {}),
    base,
    head,
    storage,
  };
  const problem = evidenceRecordProblem(record);
  if (problem) throw new Error(`not an evidence record: ${problem}`);
  return record;
}

/** The comparison a verified record carries, computed on read so it can never disagree with its observations. */
export function recordComparison(record) {
  if (record.status !== "verified") return null;
  return compareObservations(record.kind, record.base.observation, record.head.observation);
}
