import { evaluatePlan } from "../../plan/evaluate.mjs";

/** The Factory's entry: one evaluator serves both paths, so a plan gets one answer. */
export function evaluateFactoryPlan(planText, options) {
  return evaluatePlan(planText, options);
}
