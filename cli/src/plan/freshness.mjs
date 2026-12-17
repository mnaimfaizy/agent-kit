// Whether the latest plan is still fresh before implementation starts: its
// requirements are unchanged, no file it will change moved on the base since
// it was written, and the repository's policy is the one it was judged under.
// A file the plan does not touch may change freely. A plan whose scope cannot
// be read safely is never fresh. The trusted step gathers the facts; this
// decides. The workflow runs the carried copy
// (.github/agent-runtime/plan-freshness.mjs), which a test holds equal.

import { covers } from "../factory/checks/allowed-paths.mjs";
import { isSafeAllowed } from "./scope.mjs";

const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");

/**
 * @param {{
 *   allowedPaths: string[],
 *   requirementsChanged: boolean,
 *   changedFiles?: string[],
 *   policyChanged?: boolean,
 * }} input `changedFiles` are the paths changed on the base since the plan was written
 * @returns {{ fresh: boolean, action: "implement" | "replan", reasons: { kind: string, paths?: string[] }[] }}
 */
export function checkFreshness({
  allowedPaths,
  requirementsChanged,
  changedFiles = [],
  policyChanged = false,
}) {
  if (!isStrings(allowedPaths)) throw new Error("allowedPaths must be a list of strings");
  if (!isStrings(changedFiles)) throw new Error("changedFiles must be a list of strings");
  if (allowedPaths.length === 0 || !allowedPaths.every(isSafeAllowed)) {
    return { fresh: false, action: "replan", reasons: [{ kind: "no_safe_scope" }] };
  }
  const reasons = [];
  if (requirementsChanged) reasons.push({ kind: "requirements" });
  const relevant = changedFiles.filter((f) => allowedPaths.some((a) => covers(a, f)));
  if (relevant.length) reasons.push({ kind: "relevant_file", paths: relevant });
  if (policyChanged) reasons.push({ kind: "policy" });
  const fresh = reasons.length === 0;
  return { fresh, action: fresh ? "implement" : "replan", reasons };
}
