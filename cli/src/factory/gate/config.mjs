// `merge` in the factory config (spec #500, Factory config): `mode` (`off`),
// `auto_tiers` (`[low]`) and `method` (`squash`). Read from the default branch
// with the rest of the config, a Guarded path. Pure: the shell hands the text in.
// A file or value the gate cannot read leaves the mode `off`, so a typo never
// turns the gate on, and says why in `problem`.

import { MERGE_MODES } from "./gate-core.mjs";

export const DEFAULT_MERGE = Object.freeze({ mode: "off", auto_tiers: ["low"], method: "squash" });
const METHODS = ["squash", "merge", "rebase"];

/**
 * @param {string | null | undefined | symbol} text the config file's text; null or undefined when it is missing
 * @returns {{ value: { mode: string, auto_tiers: string[], method: string }, problem?: string }}
 */
export function mergeFromConfig(text) {
  const off = (problem) => ({ value: { ...DEFAULT_MERGE, auto_tiers: ["low"] }, problem });
  if (text === null || text === undefined)
    return { value: { ...DEFAULT_MERGE, auto_tiers: ["low"] } };
  if (typeof text !== "string") return off("the factory config could not be read");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return off("the factory config is not JSON");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return off("the factory config is not an object");
  }
  if (!("merge" in data)) return { value: { ...DEFAULT_MERGE, auto_tiers: ["low"] } };
  const merge = data.merge;
  if (merge === null || typeof merge !== "object" || Array.isArray(merge)) {
    return off("merge is not an object");
  }
  const value = { ...DEFAULT_MERGE, auto_tiers: ["low"] };
  if ("mode" in merge) {
    if (!MERGE_MODES.includes(merge.mode)) {
      return off(
        `merge.mode is ${JSON.stringify(merge.mode)}, not one of ${MERGE_MODES.join(", ")}`,
      );
    }
    value.mode = merge.mode;
  }
  if ("auto_tiers" in merge) {
    const t = merge.auto_tiers;
    if (!Array.isArray(t) || !t.every((x) => ["low", "medium", "high"].includes(x))) {
      return off("merge.auto_tiers is not a list of tiers");
    }
    // `high` is refused: the riskiest work always has a person merge it.
    value.auto_tiers = t.filter((x) => x !== "high");
  }
  if ("method" in merge) {
    if (!METHODS.includes(merge.method)) return off("merge.method is not squash, merge or rebase");
    value.method = merge.method;
  }
  return { value };
}
