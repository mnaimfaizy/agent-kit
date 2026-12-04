// The Guarded paths (spec #500, Risk rules): the gate mode, the risk rules, the
// factory config and the workflows, plus the Kit-owned bundle that runs the
// sweep. A pull request that touches one is always `high` and never auto-merges.
// The list is the Kit's, fixed here, so a pull request cannot shorten it; the
// files it names are judged as the base branch has them.

import { pathMatchesGlob } from "../plan/risk.mjs";

export const GUARDED_PATHS = Object.freeze([
  ".github/factory/**",
  ".github/workflows/**",
  ".github/agent-factory/**",
]);

/** The changed paths that fall under a Guarded path. */
export const guardedTouched = (changedPaths) =>
  changedPaths.filter((path) => GUARDED_PATHS.some((glob) => pathMatchesGlob(glob, path)));
