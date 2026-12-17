// Implementation eligibility: whether the agent can complete the proposed
// work under the repository's permissions. The Risk tier is carried beside the
// outcome and never read to compute it, so merge risk cannot block planning.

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
 * Whether the glob and an Allowed path could name one file. An Allowed path
 * with no wildcard in its last segment may be a folder (`.github` covers
 * `.github/workflows/**`). `*` and `?` stay in one segment; only `**` crosses
 * folders. A leading `**` in an Allowed path could reach anywhere, which counts
 * for a path needing approval but not for a forbidden one, or every wide plan
 * would be refused; the rest of such a path (`**` + `/secrets/key.pem`) still counts. A folder does not reach what a leading `**` in the glob
 * finds below it (`docs/**` is not refused for `**` + `/.env`).
 */
function overlaps(g, a, folder, wide) {
  if (g.length === 0) return true;
  if (a.length === 0) return folder || g.every((x) => x === "**");
  if (g[0] === "**")
    return overlaps(g.slice(1), a, folder, wide) || overlaps(g, a.slice(1), false, wide);
  if (a[0] === "**") {
    return overlaps(g, a.slice(1), folder, wide) || (wide && overlaps(g.slice(1), a, folder, wide));
  }
  const gw = WILD.test(g[0]);
  const aw = WILD.test(a[0]);
  let same;
  if (!gw && !aw) same = g[0] === a[0];
  else if (gw && !aw) same = pathMatchesGlob(g[0], a[0]);
  else if (!gw && aw) same = pathMatchesGlob(a[0], g[0]);
  else same = pathMatchesGlob(g[0], a[0]) || pathMatchesGlob(a[0], g[0]);
  return same && overlaps(g.slice(1), a.slice(1), folder, wide);
}

function touches(glob, allowed, { wideReachesAll }) {
  const raw = segs(allowed);
  const folder = raw.at(-1) === "**" || !WILD.test(raw.at(-1) ?? "");
  const a = raw.at(-1) === "**" ? raw.slice(0, -1) : raw;
  return overlaps(segs(glob), a, folder, wideReachesAll);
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
