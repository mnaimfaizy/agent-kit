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
