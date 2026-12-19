// The build Stage's pull request: the builder's Stage
// result rendered by the shared renderer, so `Closes #<issue>` appears only for
// complete work and the builder's words stay quoted, capped and inert. Pure
// text here; the runner (cli/src/pull-request/) is what opens it. Contract
// suite: scripts/factory-build-pull-request.test.mjs.
// See ADR 0050.

import { renderRulingsBlock } from "../outbox/rulings.mjs";
import { legacyStageResult, normaliseStageResult } from "../../stage/result.mjs";
import { renderStageResult } from "../../pull-request/structured.mjs";

// The renderer's caps, named here for the Snapshot's schema; a test holds them equal.
export const PR_TITLE_CAP = 200;
export const PR_BODY_CAP = 20_000;

/**
 * With the Orchestrate engine's factory mode, `rulings` are the Chief of Staff's
 * checked Rulings: the engine renders them into a trusted block under Decisions,
 * and the builder's own text can never carry one (a `<!--` of its own is
 * defused). The review Stage holds each Ruling against its evidence.
 * With the pushed `head`, the body carries the state line and managed blocks the merge gate
 * reads and a refresh rewrites; `revisionEvidence` (the kit's records for that head) and the
 * `requiredEvidence` kinds put revision-specific evidence in it.
 * @param {{ issue: number, result: object, rulings?: Array<object>, head?: string, revisionEvidence?: {records: object[], head: string}, requiredEvidence?: string[] }} input
 * @returns {{ title: string, body: string }}
 */
export function factoryPullRequestText({
  issue,
  result,
  rulings = [],
  head,
  revisionEvidence,
  requiredEvidence,
}) {
  // The block's own heading would read as a section of the body.
  const decisions = renderRulingsBlock(rulings).replace("\n## Rulings\n", "\n");
  const { title, body } = renderStageResult({
    source: "factory",
    issue,
    // The caller checked a legacy result's two texts, and a blank title takes the kit's.
    result: "version" in result ? normaliseStageResult(result) : legacyStageResult(result),
    decisions,
    ...(head === undefined ? {} : { head }),
    ...(revisionEvidence === undefined ? {} : { revisionEvidence }),
    ...(requiredEvidence === undefined ? {} : { requiredEvidence }),
  });
  return { title, body };
}
