// The one rule for what a build Attempt's branch looks like: `factory/<issue>/attempt-<n>`, with
// both numbers positive and unpadded. It lives in a module with no imports so the sweep bundle
// can take it without the build Stage.

const POSITIVE = "[1-9][0-9]*";
const ANY_TASK = new RegExp(`^factory/${POSITIVE}/attempt-(${POSITIVE})$`);

const attemptIn = (rule, branch) => {
  const match = rule.exec(typeof branch === "string" ? branch : "");
  return match ? Number(match[1]) : null;
};

/**
 * The Attempt number a branch names for task `issue`, or null when it is not that task's build
 * Attempt's branch. An issue that is not a positive whole number (missing, NaN, "") matches
 * nothing, so a guard fed a missing issue refuses rather than accepts another task's branch.
 * @param {unknown} branch
 * @param {number | string | undefined} issue
 * @returns {number | null}
 */
export function attemptOfBranch(branch, issue) {
  const n = typeof issue === "string" && /^[1-9][0-9]*$/.test(issue) ? Number(issue) : issue;
  if (!Number.isInteger(n) || n < 1) return null;
  return attemptIn(new RegExp(`^factory/${n}/attempt-(${POSITIVE})$`), branch);
}

export const isAttemptBranch = (branch, issue) => attemptOfBranch(branch, issue) !== null;

/** Whether `branch` is any task's build Attempt's branch (a CLI argument check, no task known). */
export const isAnyAttemptBranch = (branch) => attemptIn(ANY_TASK, branch) !== null;

/**
 * The earlier Attempts' branches of task `issue` among `branches`, newest first: each one's
 * Attempt number is lower than `attempt`. A build Attempt that adds to an active pull request
 * keeps these as its history (the branches are never deleted); anything that is not a branch
 * of this task's, a later Attempt's or a malformed name is left out.
 * @param {unknown} branches
 * @param {number | string | undefined} issue
 * @param {number} attempt
 * @returns {{ branch: string, attempt: number }[]}
 */
export function priorAttemptBranches(branches, issue, attempt) {
  if (!Array.isArray(branches) || !Number.isInteger(attempt) || attempt < 1) return [];
  const found = new Map();
  for (const branch of branches) {
    const n = attemptOfBranch(branch, issue);
    if (n !== null && n < attempt) found.set(branch, n);
  }
  return [...found]
    .map(([branch, n]) => ({ branch, attempt: n }))
    .sort((a, b) => b.attempt - a.attempt);
}

/** The newest of those branches, or null when no earlier Attempt left one. */
export const latestAttemptBranch = (branches, issue, attempt) =>
  priorAttemptBranches(branches, issue, attempt)[0] ?? null;
