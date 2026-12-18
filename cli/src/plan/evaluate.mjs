// It never throws: a plan it cannot read is a result that requires replanning.

import { checkPlanHeader, parseHeaderBlock, PLAN_VERSION } from "../factory/checks/plan-header.mjs";
import {
  DEFAULT_APPROVAL_REQUIRED_PATHS,
  allPaths,
  evaluateEligibility,
  pathsTouching,
} from "./eligibility.mjs";
import { resolvePolicy } from "./scope-mode.mjs";

const isPlanObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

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
 * @param {{ policy?: import("./eligibility.mjs").EligibilityPolicy, policyText?: string | null, criteria?: string[], specPlan?: boolean, trusted?: boolean }} [options]
 *   `policyText` is the trusted base's policy file (cli/src/plan/scope-mode.mjs), `null` when the
 *   file does not exist, which is restricted mode. A file that is not valid refuses the plan.
 */
export function evaluatePlan(planText, options) {
  const { criteria = [], specPlan = false, trusted = false, policyText } = options ?? {};
  let policy = options?.policy;
  if (policyText !== undefined) {
    const read = resolvePolicy(policyText);
    if (!read.ok) return replan("the implementation policy is refused", { errors: read.errors });
    policy = { ...policy, ...read.policy, approved: policy?.approved };
  } else if (policy?.mode === undefined) {
    // A caller that has not read the trusted policy only describes the plan, and keeps the answer
    // it always gave: approval, not refusal. Each caller that gates work passes `policyText`.
    policy = { ...policy, mode: "supervised", canPushWorkflows: true };
  }
  const block = parseHeaderBlock(typeof planText === "string" ? planText : "");
  if (!block.ok) {
    const none = /has no `agent-kit-plan` block/.test(block.error);
    return replan(none ? "a legacy plan with no header: its scope is undeclared" : block.error, {
      legacy: none,
    });
  }
  if (!isPlanObject(block.data)) return replan("header: must be an object");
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
  return {
    ...evaluateEligibility(header, policy),
    identity: policy?.identity,
    replan: false,
    legacy,
    header,
  };
}
