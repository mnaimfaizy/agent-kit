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

/** Paths whose change needs a person's approval of the plan revision. */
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

const WILD = /[*?[{]/;
const segs = (path) =>
  String(path)
    .toLowerCase()
    .split("/")
    .filter((x) => x !== "" && x !== ".");

/**
 * Whether an Allowed path could name a file the glob covers. An Allowed path
 * may be a folder, so `.github` covers `.github/workflows/**`; one that opens
 * with a wildcard could reach anywhere, so it counts for a path that needs
 * approval but not for a forbidden one, which would refuse every wide plan.
 */
function touches(glob, allowed, { wideReachesAll }) {
  const a = segs(allowed.replace(/\/\*\*$/, ""));
  const g = segs(glob);
  if (pathMatchesGlob(glob.toLowerCase(), String(allowed).toLowerCase())) return true;
  const literal = a.findIndex((x) => WILD.test(x));
  if (literal === 0) return wideReachesAll;
  const prefix = literal === -1 ? a : a.slice(0, literal);
  const lead = g.findIndex((x) => WILD.test(x));
  const fixed = lead === -1 ? g : g.slice(0, lead);
  const startsWith = (long, short) => short.every((x, i) => long[i] === x);
  return startsWith(fixed, prefix) || (literal !== -1 && startsWith(prefix, fixed));
}

/** The paths of `paths` that any glob in `globs` covers, in order. */
export function pathsTouching(globs, paths, { wideReachesAll = true } = {}) {
  return paths.filter((p) => globs.some((g) => touches(g, p, { wideReachesAll })));
}

const listOr = (value, fallback) => (Array.isArray(value) ? value : fallback);

export const allPaths = (header) => [
  ...(header.allowed_paths ?? []),
  ...(header.split ?? []).flatMap((s) => s.allowed_paths ?? []),
];

/**
 * @param {object} header a header `checkPlanHeader` accepted
 * @param {EligibilityPolicy} [policy]
 * @returns {{ outcome: string, risk: string, reasons: string[], sensitivePaths: string[], forbiddenPaths: string[] }}
 */
export function evaluateEligibility(header, rawPolicy) {
  const policy = rawPolicy ?? {};
  const paths = allPaths(header);
  const forbiddenPaths = pathsTouching(
    listOr(policy.forbiddenPaths, DEFAULT_FORBIDDEN_PATHS),
    paths,
    {
      wideReachesAll: false,
    },
  );
  const sensitivePaths = pathsTouching(
    listOr(policy.approvalRequiredPaths, DEFAULT_APPROVAL_REQUIRED_PATHS),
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
