/**
 * Whether a factory config's text switches CI repair on: only a literal `true`, so a damaged
 * file, a string or a missing key never asks setup or doctor for the repair label or Caller.
 * @param {string | null | undefined} text
 */
export function ciRepairEnabled(text) {
  if (!text) return false;
  try {
    return JSON.parse(text)?.ci_repair?.enabled === true;
  } catch {
    return false;
  }
}

/**
 * What the repair agent may be given of the failed logs: `sanitised` only for a literal
 * `ci_repair.evidence: "sanitised"`. A missing, damaged or unknown value (the recovery policy's
 * `excerpts` included) is `metadata`, which sends nothing; the doctor names an invalid one.
 * @param {string | null | undefined} text
 * @returns {"metadata" | "sanitised"}
 */
export function ciRepairEvidence(text) {
  if (typeof text !== "string" || !text) return "metadata";
  try {
    return JSON.parse(text)?.ci_repair?.evidence === "sanitised" ? "sanitised" : "metadata";
  } catch {
    return "metadata";
  }
}
