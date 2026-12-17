// The Factory's entry to Implementation eligibility. The Factory
// holds a plan to its stricter checks (the trusted step's `specPlan` and
// `trusted` flags) and leaves the evaluation to the one evaluator the normal
// path also calls.

import { evaluatePlan } from "../../plan/evaluate.mjs";

/**
 * @param {string} planText
 * @param {Parameters<typeof evaluatePlan>[1]} [options]
 */
export function evaluateFactoryPlan(planText, options = {}) {
  return evaluatePlan(planText, options);
}
