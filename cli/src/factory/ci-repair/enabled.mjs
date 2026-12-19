/**
 * Whether a factory config's text switches CI repair on: only a literal `true`, so a damaged
 * file, a string or a missing key leaves setup and doctor as they were before the Stage.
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
