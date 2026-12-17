// Reads a plan's text and says whether it can be implemented; both paths call
// it. A plan is versioned (header names `plan_version`), legacy (no header, or
// a header without a version: read as version 1, and replanned when it
// declared no scope or names a sensitive path) or malformed. None throws.

import { checkPlanHeader, parseHeaderBlock, PLAN_VERSION } from "../factory/checks/plan-header.mjs";
import {
  DEFAULT_APPROVAL_REQUIRED_PATHS,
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
export function evaluatePlan(
  planText,
  { policy = {}, criteria = [], specPlan = false, trusted = false } = {},
) {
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
      policy.approvalRequiredPaths ?? DEFAULT_APPROVAL_REQUIRED_PATHS,
      header.allowed_paths,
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
