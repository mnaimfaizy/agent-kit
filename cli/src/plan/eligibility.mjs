// Implementation eligibility: whether the agent can complete the proposed
// work under the repository's permissions. The Risk tier is carried beside the
// outcome and never read to compute it, so merge risk cannot block planning.

import { pathMatchesGlob } from "../factory/plan/risk.mjs";

export const PLAN_OUTCOMES = Object.freeze([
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

const WILD = /[*?]/;
const segs = (path) =>
  String(path)
    .toLowerCase()
    .replace(/^\.\//, "")
    .split("/")
    .filter((x) => x !== "");

/** Whether two single-segment patterns (`*` and `?`, as in pathMatchesGlob) can name one name. */
function segmentsMeet(p, q, noDot) {
  // A wildcard that opens an Allowed segment does not name a dotfile, as in a shell.
  if (noDot && /^[*?]/.test(q) && /^\./.test(p)) return false;
  const seen = new Map();
  const walk = (i, j) => {
    const key = i * (q.length + 1) + j;
    if (seen.has(key)) return seen.get(key);
    let out;
    if (i === p.length && j === q.length) out = true;
    else {
      out = false;
      if (p[i] === "*") out = walk(i + 1, j) || (j < q.length && walk(i, j + 1));
      if (!out && q[j] === "*") out = walk(i, j + 1) || (i < p.length && walk(i + 1, j));
      if (!out && i < p.length && j < q.length && p[i] !== "*" && q[j] !== "*") {
        out = (p[i] === "?" || q[j] === "?" || p[i] === q[j]) && walk(i + 1, j + 1);
      }
    }
    seen.set(key, out);
    return out;
  };
  return walk(0, 0);
}

/**
 * Whether some path matches both the glob and an Allowed path, by the same
 * rules as pathMatchesGlob: `*` and `?` stay in one segment, `**` crosses
 * folders and may match none. An Allowed path with no wildcard in its last
 * segment may name a folder, so it also covers what is below it. `noDot` is
 * for the forbidden check: a wildcard in an Allowed path does not name a
 * dotfile or dot-folder, so `docs/*`, `docs/**` and `**` alike are not refused
 * for `**` + `/.env`; write `.env` or `.git` to name one.
 */
function touches(glob, allowed, { noDot }) {
  const g = segs(glob);
  const raw = segs(allowed);
  const a = raw.length && !WILD.test(raw.at(-1)) ? [...raw, "**"] : raw;
  const seen = new Map();
  const walk = (i, j) => {
    const key = i * (a.length + 1) + j;
    if (seen.has(key)) return seen.get(key);
    let out;
    if (i === g.length) out = a.slice(j).every((x) => x === "**");
    else if (j === a.length) out = g.slice(i).every((x) => x === "**");
    else if (g[i] === "**") {
      out = walk(i + 1, j) || walk(i, j + 1);
    } else if (a[j] === "**") {
      out = walk(i, j + 1) || ((!noDot || !g[i].startsWith(".")) && walk(i + 1, j));
    } else out = segmentsMeet(g[i], a[j], noDot) && walk(i + 1, j + 1);
    seen.set(key, out);
    return out;
  };
  return walk(0, 0);
}

/** The paths of `paths` that any glob in `globs` covers, in order. */
export function pathsTouching(globs, paths, { noDot = false } = {}) {
  return paths.filter((p) => globs.some((g) => touches(g, p, { noDot })));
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
      noDot: true,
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
