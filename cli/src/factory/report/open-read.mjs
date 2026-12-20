// Kept out of `readTracker`, which the sweep bundle carries, so the sweep's own copy of the report is
// untouched. A failure stays out of `warnings`, so a repository with no CI recovery note prints the
// report it always did.

import { createGithubTracker } from "../tracker/github.mjs";

/**
 * @param {{ gh: Function, repo: string }} input
 * @returns {{ openIssues: object[] | null, openIssuesProblem: string | null }}
 */
export function readOpenTasks({ gh, repo }) {
  try {
    const state = createGithubTracker({ gh, repo }).readState();
    if (state.truncated?.length) {
      return {
        openIssues: null,
        openIssuesProblem: `more than 100 open issues in ${state.truncated.join(", ")}: the rest were not read`,
      };
    }
    return { openIssues: state.issues ?? [], openIssuesProblem: null };
  } catch (error) {
    return {
      openIssues: null,
      openIssuesProblem: `the open tasks could not be read (${error.message})`,
    };
  }
}
