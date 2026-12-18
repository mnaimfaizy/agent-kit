// Doctor's view of a resolved CI recovery policy. Nothing calls it yet, so no
// installation's `doctor` output changes until a later ticket opts in.

import { result } from "./result.mjs";

const ID = "ci-recovery-policy";
const TITLE = "CI recovery policy";

/**
 * @param {{ status: string, problems: string[], automation: { allowed: boolean, reasons: string[] } }} resolved
 *   what the policy reader returned for the trusted base.
 */
export function checkCiRecoveryPolicy(resolved) {
  if (resolved.status === "absent") {
    return result(
      ID,
      TITLE,
      "skip",
      "no ci-recovery.config.yml on the trusted base; CI recovery is not set up",
    );
  }
  if (resolved.status !== "valid") {
    return result(
      ID,
      TITLE,
      "fail",
      `the policy is ${resolved.status}; automated changes are blocked`,
      {
        details: resolved.problems,
      },
    );
  }
  if (!resolved.automation.allowed) {
    return result(ID, TITLE, "warn", "the policy is valid; automation is off", {
      details: resolved.automation.reasons,
    });
  }
  return result(ID, TITLE, "pass", "the policy is valid and automation is enabled");
}
