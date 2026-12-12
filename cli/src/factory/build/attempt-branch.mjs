// The one rule for what a build Attempt's branch looks like: `factory/<issue>/attempt-<n>`, with
// both numbers positive and unpadded. It lives in a module with no imports so the sweep bundle
// can take it without the build Stage; `build/factory.mjs` re-exports it beside `buildBranchOf`.

const POSITIVE = "[1-9][0-9]*";
const ANY_TASK = new RegExp(`^factory/${POSITIVE}/attempt-(${POSITIVE})$`);

/**
 * The Attempt number a branch names, or null when it is not a build Attempt's branch. With
 * `issue` the branch must be that task's; without it, any task's.
 * @param {unknown} branch
 * @param {number | string} [issue]
 * @returns {number | null}
 */
export function attemptOfBranch(branch, issue) {
  const rule =
    issue === undefined ? ANY_TASK : new RegExp(`^factory/${Number(issue)}/attempt-(${POSITIVE})$`);
  const match = rule.exec(typeof branch === "string" ? branch : "");
  return match ? Number(match[1]) : null;
}

export const isAttemptBranch = (branch, issue) => attemptOfBranch(branch, issue) !== null;
