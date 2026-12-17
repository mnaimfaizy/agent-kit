// The normal path's entry to the shared evaluator, over a Stage result's bytes.
// It lives apart from cli/src/stage/plan.mjs so the generated runtime bundle can
// carry it without the Launcher's imports.

import { evaluatePlan } from "./evaluate.mjs";

export function evaluateResultBytes(data, options) {
  return evaluatePlan(new TextDecoder("utf-8").decode(data), options);
}
