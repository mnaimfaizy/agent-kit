// The one module that calls the run reader and Execution authority, so that
// every reader of a confidential audit's evidence judges it the same way. No
// sweep or gate asks it yet.
// See ADR 0035

import { executionAuthority } from "./attribution.mjs";
import { readWorkflowRun } from "./workflow-run.mjs";

/**
 * Test only: the function with the given evaluator, so that a suite can hold a
 * profile as shown. Only suites under scripts/ may call it.
 * @param {{ judge: typeof executionAuthority }} options
 */
export function createSecurityEvidence({ judge }) {
  return (deps, { run, facts }) => {
    const found = readWorkflowRun(deps, run);
    const execution = found.state === "found" ? [...facts.execution, found.item] : facts.execution;
    return Object.freeze({ run: found, authority: judge({ ...facts, execution }) });
  };
}

export const securityEvidence = createSecurityEvidence({ judge: executionAuthority });
