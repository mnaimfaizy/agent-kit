// Doctor's view of CI monitoring health. Nothing calls it yet, so no installation's `doctor` output
// changes until a later ticket opts in.

import { healthLines } from "./remind.mjs";
import { result } from "../checks/result.mjs";

const ID = "ci-recovery-health";
const TITLE = "CI recovery monitoring health";

/** @param {ReturnType<import("./remind.mjs").monitoringHealth> | undefined} health */
export function checkCiRecoveryHealth(health) {
  if (!health) return result(ID, TITLE, "skip", "CI recovery monitoring is not set up");
  const details = healthLines(health);
  if (health.status === "pass")
    return result(ID, TITLE, "pass", "monitoring is healthy", { details });
  if (health.status === "fail")
    return result(ID, TITLE, "fail", "monitoring has a permission problem", { details });
  return result(ID, TITLE, "warn", "monitoring is stale or a notice failed to send", { details });
}
