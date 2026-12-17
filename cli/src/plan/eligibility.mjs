// Implementation eligibility: whether the agent can complete the proposed
// work under the repository's permissions. The Risk tier is carried beside the
// outcome and never read to compute it, so merge risk cannot block planning.
// Both paths reach this one function through cli/src/plan/evaluate.mjs.

import { pathMatchesGlob } from "../factory/plan/risk.mjs";

export const OUTCOMES = Object.freeze([
  "eligible",
  "approval_required",
  "clarification_required",
  "split_required",
  "ineligible",
]);

/** Paths whose change needs a person's approval of the plan revision . */
export const DEFAULT_APPROVAL_REQUIRED_PATHS = Object.freeze([
  ".github/workflows/**",
  ".github/agent-runtime/**",
]);

/** Paths no scope grants: the repository's history and secrets. */
export const DEFAULT_FORBIDDEN_PATHS = Object.freeze([
  ".git/**",
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
]);

/**
 * @typedef {object} EligibilityPolicy
 * @property {string[]} [approvalRequiredPaths] globs needing approval; replaces the defaults
 * @property {string[]} [forbiddenPaths] globs no plan may touch; replaces the defaults
 * @property {boolean} [approved] a trusted step has validated an approval of this plan revision
 */

/** Whether an Allowed path, a file or a folder or a glob, names anything the glob covers. */
function touches(glob, allowed) {
  const folder = allowed.replace(/\/\*\*$/, "").replace(/\/$/, "");
  return (
    pathMatchesGlob(glob, allowed) ||
    pathMatchesGlob(glob, folder) ||
    pathMatchesGlob(glob, `${folder}/x`) ||
    (allowed.endsWith("**") && pathMatchesGlob(allowed, glob.replace(/\*\*.*$/, "x")))
  );
}

/** The paths of `paths` that any glob in `globs` covers, in order. */
export function pathsTouching(globs, paths) {
  return paths.filter((p) => globs.some((g) => touches(g, p)));
}

const allPaths = (header) => [
  ...(header.allowed_paths ?? []),
  ...(header.split ?? []).flatMap((s) => s.allowed_paths ?? []),
];

/**
 * @param {object} header a header `checkPlanHeader` accepted
 * @param {EligibilityPolicy} [policy]
 * @returns {{ outcome: string, risk: string, reasons: string[], sensitivePaths: string[], forbiddenPaths: string[] }}
 */
export function evaluateEligibility(header, policy = {}) {
  const paths = allPaths(header);
  const forbiddenPaths = pathsTouching(policy.forbiddenPaths ?? DEFAULT_FORBIDDEN_PATHS, paths);
  const sensitivePaths = pathsTouching(
    policy.approvalRequiredPaths ?? DEFAULT_APPROVAL_REQUIRED_PATHS,
    paths,
  );
  const base = { risk: header.risk, sensitivePaths, forbiddenPaths };
  if (forbiddenPaths.length) {
    return {
      ...base,
      outcome: "ineligible",
      reasons: [`the plan names paths no scope grants: ${forbiddenPaths.join(", ")}`],
    };
  }
  if (header.questions?.length) {
    return {
      ...base,
      outcome: "clarification_required",
      reasons: [`${header.questions.length} unresolved question(s)`],
    };
  }
  if (header.split?.length) {
    return {
      ...base,
      outcome: "split_required",
      reasons: [`the plan proposes ${header.split.length} sub-issues`],
    };
  }
  if (sensitivePaths.length && policy.approved !== true) {
    return {
      ...base,
      outcome: "approval_required",
      reasons: [`approval needed for: ${sensitivePaths.join(", ")}`],
    };
  }
  return { ...base, outcome: "eligible", reasons: [] };
}
