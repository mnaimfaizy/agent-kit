// The Verified plan comment (spec #500, Contracts): the existing planner marker
// plus `plan=<n>`, a fenced `agent-kit-plan` block holding the Plan header, then
// the planner's prose. The trusted step writes it; the sweep reads it. Each
// version of a plan is its own comment, numbered `plan=<n>`; a new plan marks
// the previous one "Superseded by plan n+1" in its first line, and only the
// highest `n` is read. Pure: no IO. Contract suite:
// scripts/factory-plan-comment.test.mjs.
//
//   <!-- agent-kit-plan v=1 plan=2 claim=<nonce> -->**Plan 2**
//   ```agent-kit-plan
//   { ...the header, as JSON... }
//   ```
//   <the prose>
//
// A superseded comment's first line is
// `<!-- agent-kit-plan v=1 plan=1 claim=<nonce> superseded_by=2 -->[Superseded by plan 2](<url>)`,
// and its header gains `superseded_by`.

import { checkPlanHeader, parseHeaderBlock, untrustedText } from "../checks/plan-header.mjs";
import { historyOf, renderSummary } from "../../plan/summary.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";

/** The plan comment's marker, the existing planner marker with the plan number and the Claim it answers. */
const PLAN_MARKER = new RegExp(
  `^<!-- agent-kit-plan${VERSION_PATTERN} plan=([1-9][0-9]*) claim=([A-Za-z0-9._:+-]+)(?: superseded_by=([1-9][0-9]*))? -->`,
);

/** The note the trusted step leaves when a Stage ends with no usable plan: one failed Attempt. */
const FAILURE_MARKER = new RegExp(
  `^<!-- factory:plan-failed${VERSION_PATTERN} claim=([A-Za-z0-9._:+-]+) -->`,
);

/** The most the plan comment holds, as GitHub caps a comment at 65536 characters. */
export const PLAN_COMMENT_CAP = 65_536;
export const PROSE_CAP = 55_000;

const planMarker = (n, claim, supersededBy) =>
  `<!-- agent-kit-plan${VERSION_TOKEN} plan=${n} claim=${claim}${supersededBy ? ` superseded_by=${supersededBy}` : ""} -->`;

/** The header as JSON that cannot close its own fence or open markup. */
function headerJson(header) {
  return JSON.stringify(header, null, 2).replace(/`/g, "\\u0060").replace(/</g, "\\u003c");
}

/** Prose that cannot ping, pose as a marker or open a second header block. */
export function neutralisedProse(prose) {
  return untrustedText(prose, PROSE_CAP).replace(
    /^([ \t]*)```agent-kit-plan/gm,
    "$1``` agent-kit-plan",
  );
}

/**
 * The whole plan comment. With an `evaluation` (the shared evaluator's answer)
 * it leads with the issue summary and folds the header and the prose; without
 * one it is the bare form: the header, then the prose.
 * @param {{ n: number, claim: string, header: object, prose: string, evaluation?: object, runUrl?: string, previousBody?: string }} input a checked header
 */
export function renderPlanComment({ n, claim, header, prose, evaluation, runUrl, previousBody }) {
  const marker = planMarker(n, claim, header.superseded_by);
  const fenced = ["```agent-kit-plan", headerJson(header), "```"];
  const safe = neutralisedProse(prose);
  const lines = evaluation
    ? [
        `${marker}${renderSummary({
          n,
          evaluation: { ...evaluation, header },
          prose: safe,
          runUrl,
          history: historyOf(previousBody),
          headerBlock: fenced.join("\n"),
        })}`,
      ]
    : [`${marker}**Plan ${n}**`, ...fenced, "", safe];
  const body = lines.join("\n");
  if (body.length > PLAN_COMMENT_CAP) {
    throw new Error(`the plan comment would be over ${PLAN_COMMENT_CAP} characters`);
  }
  return body;
}

/**
 * A plan comment's marker and header, or null when the body is no plan comment.
 * The header is the data in the block, not yet checked.
 * @returns {{ n: number, claim: string, supersededBy: number | null, data: unknown } | null}
 */
export function parsePlanComment(body) {
  const text = String(body ?? "");
  const match = PLAN_MARKER.exec(text);
  if (!match) return null;
  const block = parseHeaderBlock(text);
  return {
    n: Number(match[1]),
    claim: match[2],
    supersededBy: match[3] ? Number(match[3]) : null,
    data: block.ok ? block.data : undefined,
    blockError: block.ok ? undefined : block.error,
  };
}

/**
 * The plan the sweep reads: the highest `n` among the plan comments the engine
 * wrote. Anyone else's comment, a forged marker included, is no plan.
 * @param {Array<{ id: string|number, author: string, body: string }>} comments
 * @param {(login: string) => boolean} isEngine
 */
export function latestPlan(comments, isEngine) {
  let best = null;
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const plan = parsePlanComment(comment.body);
    if (plan && (best === null || plan.n > best.n)) best = { ...plan, commentId: comment.id };
  }
  return best;
}

/** The failed-plan note the engine wrote for `claim`, or null. */
export function planFailureFor(comments, isEngine, claim) {
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const match = FAILURE_MARKER.exec(String(comment.body ?? ""));
    if (match && match[1] === claim) return { commentId: comment.id };
  }
  return null;
}

/** The number the next plan takes: one above the highest the engine wrote. */
export function nextPlanNumber(comments, isEngine) {
  return (latestPlan(comments, isEngine)?.n ?? 0) + 1;
}

/** The comment a failed Stage leaves: kit-written words, with the refusals cut and defused. */
export function renderPlanFailure({ claim, attempt, reasons }) {
  const lines = reasons
    .slice(0, 10)
    .map((r) => `- ${untrustedText(String(r).replace(/`/g, "'"), 200)}`);
  return [
    `<!-- factory:plan-failed${VERSION_TOKEN} claim=${claim} -->`,
    `The plan Stage's attempt ${attempt} left no usable plan, so nothing was published and planning runs again. It counts as one failed Attempt.`,
    "",
    ...lines,
  ].join("\n");
}

/**
 * The previous plan's comment, marked superseded: its first line becomes the
 * link and its header gains `superseded_by`. Null when the body is no plan the
 * trusted step wrote (a body that does not parse is left as it is).
 * @returns {string | null}
 */
export function supersededBody(body, newN, url) {
  if (!/^https:\/\/[A-Za-z0-9.-]+\/[\w./#-]+$/.test(String(url))) {
    throw new Error(`not a comment url: ${JSON.stringify(url)}`);
  }
  const text = String(body ?? "");
  const plan = parsePlanComment(text);
  if (!plan || plan.supersededBy !== null || plan.data === undefined) return null;
  const checked = checkPlanHeader(plan.data, { trusted: true });
  if (!checked.ok) return null;
  // The summary's lead is current-plan text: the superseded comment keeps the header and prose, folded.
  const afterMarker = text.slice(text.indexOf("\n") + 1);
  const lead = afterMarker.search(/^<details>$/m);
  const rest =
    /^\*\*Plan \d+ · /.test(text.slice(text.indexOf("-->") + 3)) && lead > 0
      ? afterMarker.slice(lead)
      : afterMarker;
  const header = { ...checked.header, superseded_by: newN };
  const lines = rest.split("\n");
  const open = lines.findIndex((l) => l.startsWith("```agent-kit-plan"));
  const close = lines.findIndex((l, i) => i > open && l.startsWith("```"));
  const next = [...lines.slice(0, open + 1), headerJson(header), ...lines.slice(close)];
  return `${planMarker(plan.n, plan.claim, newN)}[Superseded by plan ${newN}](${url})\n${next.join("\n")}`;
}
