// The Guarded paths (spec #500, Risk rules): the gate mode, the risk rules, the
// factory config and the workflows, plus the Kit-owned bundle that runs the
// sweep, and the trust anchors the security Stages read from the default
// branch. A pull request that touches one is always `high` and never
// auto-merges. The list is the Kit's, fixed here, so a pull request cannot
// shorten it; the files it names are judged as the base branch has them.

import { pathMatchesGlob } from "../plan/risk.mjs";
import { FINDINGS_LEDGER, THREAT_MODEL } from "../security/threat-pack-paths.mjs";

export const CONTROL_PATHS = Object.freeze([
  ".github/factory/**",
  ".github/workflows/**",
  ".github/agent-factory/**",
]);

// Read only once merged, so a person must merge a change to them: the Scan
// recipe, Custom harnesses and the Factory's Threat pack.
export const TRUST_ANCHOR_PATHS = Object.freeze([
  ".security/**",
  ".agent-kit/harnesses/**",
  THREAT_MODEL,
  FINDINGS_LEDGER,
]);

export const GUARDED_PATHS = Object.freeze([...CONTROL_PATHS, ...TRUST_ANCHOR_PATHS]);

/** The changed paths that fall under a Guarded path. */
export const guardedTouched = (changedPaths) =>
  changedPaths.filter((path) => GUARDED_PATHS.some((glob) => pathMatchesGlob(glob, path)));
