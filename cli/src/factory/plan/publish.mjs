// The plan Stage's trusted step (ADR 0026, ADR 0034): it runs in a job where no
// agent ran, reads the Stage result as data, checks the Plan header, applies the
// risk rules from the base branch and posts the plan comment itself, as the job
// token's `github-actions[bot]`. The agent never writes to the tracker.
//
//   a valid plan  -> comment `plan=<n>` (the highest `n` plus one), the previous
//                    plan comment marked "Superseded by plan n"
//   anything else -> a failure note for the Claim, which the Dispatcher counts as
//                    one failed Attempt, and the plan is run again
//
// IO is the `gh` function it is given, so scripts/factory-plan-publish.test.mjs
// runs it over a fake. Nothing the agent wrote reaches a log.

import { acceptanceCriteria, checkPlanHeader, parseHeaderBlock } from "../checks/plan-header.mjs";
import {
  nextPlanNumber,
  latestPlan,
  renderPlanComment,
  renderPlanFailure,
  supersededBody,
} from "./comment.mjs";
import { evaluateFactoryPlan } from "../checks/eligibility.mjs";
import { markedWithNoState } from "../labels/timeline.mjs";
import { SPEC_LABEL } from "../sweep/states.mjs";
import { parseRiskRules, riskTier } from "./risk.mjs";

/** Where the Consumer's risk rules live, read from the base branch. */
export const RISK_RULES_PATH = ".github/factory/risk-rules.json";

/** The most a Stage result holds. Past it, nothing is published. */
export const RESULT_BYTES_CAP = 256 * 1024;

const PLAIN = /^[A-Za-z0-9._:+-]+$/;
const ENGINE_LOGIN = "github-actions[bot]";

/**
 * The refusals of a Stage result, in the kit's own words.
 * @returns {{ ok: true, header: object, prose: string } | { ok: false, reasons: string[] }}
 */
export function checkStageResult(result, { criteria, specPlan = false }) {
  if (result === null || result === undefined) {
    return { ok: false, reasons: ["The Stage left no plan."] };
  }
  if (result.length > RESULT_BYTES_CAP) {
    return {
      ok: false,
      reasons: [`The plan is over the size cap of ${RESULT_BYTES_CAP / 1024} KiB.`],
    };
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(result);
  } catch {
    return { ok: false, reasons: ["The plan is not UTF-8."] };
  }
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    return { ok: false, reasons: ["The plan holds a control character."] };
  }
  const block = parseHeaderBlock(text);
  if (!block.ok) return { ok: false, reasons: [`The ${block.error.replace(/^the /, "")}.`] };
  const checked = checkPlanHeader(block.data, { criteria, specPlan });
  if (!checked.ok) return { ok: false, reasons: checked.errors };
  return { ok: true, header: checked.header, prose: block.prose };
}

/**
 * @param {{
 *   tracker: { readIssue: Function, readComments: Function, postComment: Function, editComment: Function, readFile: Function, defaultBranch: Function },
 *   issue: number,
 *   claim: string,
 *   attempt: number,
 *   result: Uint8Array | null,
 *   log: (line: string) => void,
 *   options?: { runUrl?: string },
 * }} deps `result` is the Stage result's bytes, or null when there is none
 * @returns {{ outcome: "published", n: number } | { outcome: "failed", reasons: string[] }}
 */
export function publishFactoryPlan({
  tracker,
  issue,
  claim,
  attempt,
  result,
  log,
  engineLogin = ENGINE_LOGIN,
  options,
}) {
  if (!PLAIN.test(claim)) throw new Error("the claim is not a plain value");
  if (!Number.isInteger(issue) || issue < 1) throw new Error("the issue is not a number");
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("the attempt is not a number");
  const isEngine = (login) => login === engineLogin;

  const failWith = (reasons) => {
    tracker.postComment(issue, renderPlanFailure({ claim, attempt, reasons }));
    log(`The plan could not be published: attempt ${attempt} is recorded as failed.`);
    return { outcome: "failed", reasons };
  };

  const info = tracker.readIssue(issue);
  // A marked issue whose sub-issues were not read cannot be told from a task: fail the Attempt
  // rather than let a plan that builds it whole through.
  if (
    info.labels.includes(SPEC_LABEL) &&
    (info.subIssueCount === undefined || info.timeline === undefined)
  ) {
    return failWith([
      "The issue's sub-issues or label events could not be read, so its plan cannot be checked.",
    ]);
  }
  // A marked issue with no sub-issues and no parent is a Spec plan: it must split, never build.
  // A label put on a task that already had a state is no Spec plan: the sweep leaves it running.
  const specPlan =
    info.labels.includes(SPEC_LABEL) &&
    info.subIssueCount === 0 &&
    info.hasParent === false &&
    markedWithNoState(info.timeline, SPEC_LABEL);
  const checked = checkStageResult(result, {
    // A Spec plan is never built, so the spec's own criteria need no test plan entry.
    criteria: specPlan ? [] : acceptanceCriteria(info.body),
    specPlan,
  });
  if (!checked.ok) return failWith(checked.reasons);

  // The risk rules, from the base branch alone: a person's pull request cannot lower its own risk.
  let rulesText;
  try {
    rulesText = tracker.readFile(RISK_RULES_PATH, tracker.defaultBranch());
  } catch {
    rulesText = UNREADABLE_FILE;
  }
  const { risk, raisedBy } = riskTier({
    planner: checked.header.risk,
    parsed: parseRiskRules(rulesText),
    allowedPaths: checked.header.allowed_paths,
    size: checked.header.size,
    labels: info.labels,
  });
  const header = {
    ...checked.header,
    risk,
    ...(raisedBy.length ? { risk_raised_by: raisedBy } : {}),
  };

  // The same evaluator the normal path asks: eligibility reads the planner's header, never the raised risk.
  const evaluation = evaluateFactoryPlan(new TextDecoder().decode(result), {
    criteria: specPlan ? [] : acceptanceCriteria(info.body),
    specPlan,
  });

  const comments = tracker.readComments(issue);
  const n = nextPlanNumber(comments, isEngine);
  const previous = latestPlan(comments, isEngine);
  let body;
  try {
    body = renderPlanComment({
      n,
      claim,
      header,
      prose: checked.prose,
      evaluation,
      runUrl: options?.runUrl,
      previousBody: comments.find((c) => c.id === previous?.commentId)?.body,
    });
  } catch {
    // A plan too long for one comment is a plan that cannot be published: one failed Attempt.
    return failWith(["The plan is too long to publish as one comment."]);
  }
  const posted = tracker.postComment(issue, body);
  if (previous) {
    // The new plan stands first; marking the old one is best-effort, and only the highest n is read.
    const marked = supersededBody(
      comments.find((c) => c.id === previous.commentId)?.body,
      n,
      posted.url,
    );
    if (marked !== null) {
      try {
        tracker.editComment(previous.commentId, marked);
      } catch {
        log(`Plan ${previous.n} could not be marked superseded; plan ${n} is still the one read.`);
      }
    }
  }
  log(`Plan ${n} published${raisedBy.length ? `, risk raised to ${risk}` : ""}.`);
  return { outcome: "published", n };
}

/** Text no risk rules file can parse from: stands for a file that exists and could not be read. */
const UNREADABLE_FILE = "(the risk rules file could not be read)";
