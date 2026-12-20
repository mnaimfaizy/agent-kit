// `max_running`, `max_attempts`, `max_resolutions`, `review_respond.findings` and the Claim-expiry minutes of `limits` in
// the factory config, read from the default branch with the rest of the
// file (a Guarded path). Pure: the shell hands the text in. A key that is absent keeps the
// default. A key that is present but wrong keeps the default too, and says why in
// `problems` (the sweep logs each one as a notice): the defaults are the shipped values
// (3, 3, and the example's minutes), so a typo can never loosen a cap beyond them.
// A file that cannot be read, or is not a JSON object, keeps every default and says nothing
// here: the readers of `plan_approval`, `merge` and `budget` already say so.

import { LIMIT_MAX_MINUTES, LIMIT_STAGES, TASK_SIZES } from "../limits/limits.mjs";

/** The threads a round answers: the Blocking ones, or every one. The Caller reads the same value itself. */
const REVIEW_RESPOND_FINDINGS = Object.freeze(["blocking", "all"]);
/** What the repair agent may be given of the failed logs: nothing beyond check names, or sanitised excerpts. */
const CI_REPAIR_EVIDENCE = Object.freeze(["metadata", "sanitised"]);
const knobIsObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const knobWhole = (v) => Number.isSafeInteger(v) && v >= 1;
// The same ceiling `stage-limits` holds a Stage's minutes to, so a Claim's expiry is a real date.
const knobMinutes = (v) => knobWhole(v) && v <= LIMIT_MAX_MINUTES;

/**
 * @param {string | null | undefined | symbol} text the config file's text; null or undefined when it is missing
 * @returns {{ value: { max_running?: number, max_attempts?: number, max_resolutions?: number, review_respond?: { findings: string }, limits?: object }, problems: string[] }}
 *   `limits` holds only `{ minutes }` rows, by Stage (`build` by Task size `s|m|l`), and only
 *   those that are valid.
 */
export function sweepKnobsFromConfig(text) {
  const none = { value: {}, problems: [] };
  if (text === null || text === undefined) return none;
  if (typeof text !== "string") return none;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return none;
  }
  if (!knobIsObject(data)) return none;
  const value = {};
  const problems = [];
  for (const key of ["max_running", "max_attempts", "max_resolutions"]) {
    if (!(key in data)) continue;
    if (knobWhole(data[key])) value[key] = data[key];
    else problems.push(`${key} is ${JSON.stringify(data[key])}, not a whole number of 1 or more`);
  }
  if ("review_respond" in data) {
    if (!knobIsObject(data.review_respond)) {
      problems.push("review_respond is not an object");
    } else if ("findings" in data.review_respond) {
      const findings = data.review_respond.findings;
      if (REVIEW_RESPOND_FINDINGS.includes(findings)) value.review_respond = { findings };
      else
        problems.push(
          `review_respond.findings is ${JSON.stringify(findings)}, not ${REVIEW_RESPOND_FINDINGS.join(" or ")}`,
        );
    }
  }
  if ("inherited_holds" in data) {
    const holds = data.inherited_holds;
    if (!knobIsObject(holds)) {
      problems.push("inherited_holds is not an object");
    } else {
      const given = {};
      // Only a literal `true` turns holds on: any other value reads as off.
      if ("enabled" in holds) {
        if (typeof holds.enabled === "boolean") given.enabled = holds.enabled;
        else
          problems.push(
            `inherited_holds.enabled is ${JSON.stringify(holds.enabled)}, not true or false`,
          );
      }
      if ("escalate_after_hours" in holds) {
        if (knobWhole(holds.escalate_after_hours))
          given.escalate_after_hours = holds.escalate_after_hours;
        else
          problems.push(
            `inherited_holds.escalate_after_hours is ${JSON.stringify(holds.escalate_after_hours)}, not a whole number of 1 or more`,
          );
      }
      if (Object.keys(given).length) value.inherited_holds = given;
    }
  }
  if ("ci_repair" in data) {
    const repair = data.ci_repair;
    if (!knobIsObject(repair)) {
      problems.push("ci_repair is not an object");
    } else {
      const given = {};
      // Only a literal `true` turns the repair on: any other value reads as off.
      if ("enabled" in repair) {
        if (typeof repair.enabled === "boolean") given.enabled = repair.enabled;
        else
          problems.push(
            `ci_repair.enabled is ${JSON.stringify(repair.enabled)}, not true or false`,
          );
      }
      // Only a literal `sanitised` sends excerpts; the doctor names any other value.
      if ("evidence" in repair) {
        if (CI_REPAIR_EVIDENCE.includes(repair.evidence)) given.evidence = repair.evidence;
        else
          problems.push(
            `ci_repair.evidence is ${JSON.stringify(repair.evidence)}, not ${CI_REPAIR_EVIDENCE.join(" or ")}`,
          );
      }
      // Extra limits: the sweep only ever tightens the built-in rounds with them.
      for (const key of ["rounds_per_attempt", "rounds_per_task"]) {
        if (!(key in repair)) continue;
        if (knobWhole(repair[key])) given[key] = repair[key];
        else
          problems.push(
            `ci_repair.${key} is ${JSON.stringify(repair[key])}, not a whole number of 1 or more`,
          );
      }
      if (Object.keys(given).length) value.ci_repair = given;
    }
  }
  if ("limits" in data) {
    if (!knobIsObject(data.limits)) {
      problems.push("limits is not an object");
    } else {
      const limits = {};
      const minutesOf = (row, where) => {
        if (!knobIsObject(row) || !("minutes" in row)) return undefined;
        if (knobMinutes(row.minutes)) return { minutes: row.minutes };
        problems.push(
          `${where}.minutes is ${JSON.stringify(row.minutes)}, not a whole number of 1 to ${LIMIT_MAX_MINUTES}`,
        );
        return undefined;
      };
      for (const stage of LIMIT_STAGES) {
        if (!(stage in data.limits)) continue;
        if (stage !== "build") {
          const row = minutesOf(data.limits[stage], `limits.${stage}`);
          if (row) limits[stage] = row;
          continue;
        }
        if (!knobIsObject(data.limits.build)) {
          problems.push("limits.build is not an object");
          continue;
        }
        const sizes = {};
        for (const size of TASK_SIZES) {
          const row = minutesOf(data.limits.build[size], `limits.build.${size}`);
          if (row) sizes[size] = row;
        }
        if (Object.keys(sizes).length) limits.build = sizes;
        else if (Object.keys(data.limits.build).length)
          problems.push("limits.build has no row keyed s, m or l");
      }
      if (Object.keys(limits).length) value.limits = limits;
    }
  }
  return { value, problems };
}
