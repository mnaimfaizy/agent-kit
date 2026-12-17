// Scope after the build: every changed path of every commit against the plan's
// Allowed paths and the forbidden list. A request for more scope is the agent
// stopping before the edit; a violation is a submitted commit that touched a
// path outside the scope. A violation is never an approved checkpoint, even
// when a later commit puts the path back, because the commit exists.
// Groundwork: no run calls it yet; the publish step refuses any path outside the scope.

import { covers, isForbiddenPath } from "../factory/checks/allowed-paths.mjs";
import { DEFAULT_FORBIDDEN_PATHS, pathsTouching } from "./eligibility.mjs";

export const isSafeAllowed = (allowed) => {
  const glob = String(allowed).replace(/^\.\//, "").replace(/\/+$/, "");
  return (
    glob !== "" &&
    !glob.startsWith("/") &&
    // eslint-disable-next-line no-control-regex
    !/[\\\u0000-\u001f\u007f]/.test(glob) &&
    glob.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
};

const isSafePath = (path) =>
  path !== "" &&
  !path.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");

/**
 * @param {{
 *   allowedPaths: string[],
 *   commits: { sha: string, paths: string[] }[],
 *   forbiddenPaths?: readonly string[],
 *   request?: { paths: string[] },
 * }} input
 * @returns {{
 *   outcome: "within" | "violation" | "scope_request" | "fresh_plan_required",
 *   action: "publish" | "replan" | "ask" | "refuse",
 *   violations: { commit: string, path: string, reason: "outside" | "forbidden" }[],
 *   requested: string[],
 *   refused: string[],
 *   checkpoint: boolean,          true only for commits that passed: never for a violation
 *   checkpointCommits: string[],
 *   reasons: string[],
 * }}
 */
export function checkScope({ allowedPaths, commits, forbiddenPaths, request }) {
  if (!isStrings(allowedPaths)) throw new Error("allowedPaths must be a list of strings");
  if (
    !Array.isArray(commits) ||
    !commits.every((c) => typeof c?.sha === "string" && isStrings(c.paths))
  ) {
    throw new Error("commits must be a list of { sha, paths } with paths a list of strings");
  }
  const none = {
    violations: [],
    requested: [],
    refused: [],
    checkpoint: false,
    checkpointCommits: [],
  };
  if (allowedPaths.length === 0 || !allowedPaths.every(isSafeAllowed)) {
    return {
      ...none,
      outcome: "fresh_plan_required",
      action: "replan",
      reasons: ["safe scope cannot be established from the plan's Allowed paths"],
    };
  }

  const violations = [];
  for (const { sha, paths } of commits) {
    for (const path of paths) {
      if (isSafePath(path) && !isForbiddenPath(path, forbiddenPaths)) {
        if (allowedPaths.some((allowed) => covers(allowed, path))) continue;
        violations.push({ commit: sha, path, reason: "outside" });
      } else {
        violations.push({
          commit: sha,
          path,
          reason: isSafePath(path) ? "forbidden" : "outside",
        });
      }
    }
  }
  if (violations.length) {
    return {
      ...none,
      outcome: "violation",
      action: "refuse",
      violations,
      reasons: [
        `${violations.length} path(s) changed outside the plan's scope: a submitted commit is not a request`,
      ],
    };
  }

  const asked = request?.paths ?? [];
  if (asked.length) {
    // As the plan's own check reads a wildcard: it names no dotfile, so `docs/**` is no `.env`.
    const refused = pathsTouching(forbiddenPaths ?? DEFAULT_FORBIDDEN_PATHS, asked, {
      noDot: true,
    });
    return {
      ...none,
      outcome: "scope_request",
      action: "ask",
      requested: asked.filter((p) => !refused.includes(p)),
      refused,
      checkpoint: true,
      checkpointCommits: commits.map((c) => c.sha),
      reasons: ["the agent stopped before the edit and asked for more scope"],
    };
  }
  return {
    ...none,
    outcome: "within",
    action: "publish",
    checkpoint: true,
    checkpointCommits: commits.map((c) => c.sha),
    reasons: [],
  };
}
