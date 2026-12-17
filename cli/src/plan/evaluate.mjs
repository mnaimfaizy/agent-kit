// Reads a plan's text and says whether it can be implemented; both paths call
// it. It never throws: a plan it cannot read is a result that requires replanning.

import { checkPlanHeader, parseHeaderBlock, PLAN_VERSION } from "../factory/checks/plan-header.mjs";
import {
  DEFAULT_APPROVAL_REQUIRED_PATHS,
  allPaths,
  evaluateEligibility,
  OUTCOMES,
  pathsTouching,
} from "./eligibility.mjs";

export { OUTCOMES };

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const replan = (reason, { legacy = false, errors = [], risk } = {}) => ({
  outcome: "ineligible",
  replan: true,
  legacy,
  risk,
  reasons: [reason, ...errors],
  sensitivePaths: [],
  forbiddenPaths: [],
});

/**
 * @param {unknown} planText the plan's Markdown, header block included
 * @param {{ policy?: import("./eligibility.mjs").EligibilityPolicy, criteria?: string[], specPlan?: boolean, trusted?: boolean }} [options]
 */
export function evaluatePlan(planText, options) {
  const { policy, criteria = [], specPlan = false, trusted = false } = options ?? {};
  const block = parseHeaderBlock(typeof planText === "string" ? planText : "");
  if (!block.ok) {
    const none = /has no `agent-kit-plan` block/.test(block.error);
    return replan(none ? "a legacy plan with no header: its scope is undeclared" : block.error, {
      legacy: none,
    });
  }
  if (!isObject(block.data)) return replan("header: must be an object");
  const legacy = !("plan_version" in block.data);
  const candidate = legacy ? { plan_version: PLAN_VERSION, ...block.data } : block.data;
  const checked = checkPlanHeader(candidate, { criteria, specPlan, trusted });
  if (!checked.ok) return replan("the header is refused", { legacy, errors: checked.errors });

  const header = checked.header;
  if (legacy) {
    const sensitive = pathsTouching(
      Array.isArray(policy?.approvalRequiredPaths)
        ? policy.approvalRequiredPaths
        : DEFAULT_APPROVAL_REQUIRED_PATHS,
      allPaths(header),
    );
    if (sensitive.length) {
      return {
        ...replan(
          `a legacy plan names sensitive paths it never declared as such: ${sensitive.join(", ")}`,
          {
            legacy,
            risk: header.risk,
          },
        ),
        sensitivePaths: sensitive,
      };
    }
  }
  return { ...evaluateEligibility(header, policy), replan: false, legacy, header };
}
