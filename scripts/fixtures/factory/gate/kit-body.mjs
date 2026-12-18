// A pull request body the kit wrote, for the head and state a gate test needs.
import { renderStageResult } from "../../../../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../../../../cli/src/stage/result.mjs";

export function kitBody({
  head,
  outcome = "complete",
  risk = "low",
  required = [],
  records = [],
  issue = 7,
} = {}) {
  const result = normaliseStageResult({
    version: 1,
    outcome,
    title: "A change",
    changes: "It changes things.",
    ...(outcome === "complete" ? {} : { outstanding: ["the rest"] }),
    ...(outcome === "failed" ? { diagnostic: "It stopped." } : {}),
  });
  return renderStageResult({
    source: "factory",
    issue,
    result,
    head,
    riskTier: risk,
    requiredEvidence: required,
    revisionEvidence: { head, records },
    mergeRisk: "Low risk.\n\n**Reversible:** yes — a revert undoes it.",
  }).body;
}
