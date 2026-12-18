// The pull request text of a Stage result, for the normal workflow, the Factory,
// a local session and an Orchestrate Delegation alike. It owns the section order,
// the issue link, the closing keyword and the verified lines; the agent's words
// only ever appear quoted, neutralised and capped, so none can add a section,
// ping anyone or close an issue. Pure text. Contract suite:
// scripts/cli-pull-request-structured.static.test.mjs.
// See ADR 0063.

import { evidenceRecordProblem } from "../evidence/record.mjs";
import { PR_REVERSIBLE_NOT_ASSESSED, renderPullRequestBody } from "./body.mjs";
import { evidenceBlockText, managedBlock } from "./refresh.mjs";

export const STRUCTURED_TITLE_CAP = 200;
export const STRUCTURED_BODY_CAP = 20_000;
const SECTION_TEXT_CAP = 8_000;
const ITEM_TEXT_CAP = 500;

/** Who opened the pull request, as the trusted caller knows it. */
export const PR_SOURCES = Object.freeze({
  normal: {
    verb: "Implement",
    role: "implementer",
    why: "has a verified plan, and this pull request implements it.",
    opened:
      "Opened as a draft by a trusted workflow step. The implementer held no GitHub credential and pushed nothing.",
  },
  factory: {
    verb: "Build",
    role: "builder",
    why: "has a verified plan, and this pull request builds it.",
    opened:
      "Opened by the Factory's build Stage, in a trusted job. The builder held no GitHub credential and pushed nothing.",
  },
  local: {
    verb: "Implement",
    role: "agent",
    why: "asks for this change, and this pull request makes it.",
    opened:
      "Opened from a local session with `agent-kit pr open`. The agent that drafted the text ran with its own credentials, and the kit only checked the shape.",
  },
  orchestrate: {
    verb: "Implement",
    role: "agent",
    why: "asks for this change, and this pull request makes it.",
    opened:
      "Opened by an Orchestrate Delegation with `agent-kit pr open`. The Delegation's agent drafted the text, and the kit only checked the shape.",
  },
});

/**
 * The agent's text made inert on GitHub: no mention notifies, no issue
 * reference or closing keyword links or closes anything, no HTML comment can
 * pass for one of the kit's markers, and no image or HTML tag renders.
 */
export function neutralisePullRequestText(text) {
  const gap = "​";
  return (
    String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      // An entity would spell any of the characters below.
      .replace(/&(?=#|commat;|num;)/gi, "&amp;")
      .replace(/@(?=[A-Za-z0-9])/g, `@${gap}`)
      .replace(/#(?=[0-9])/g, `#${gap}`)
      .replace(/\b(GH-)(?=[0-9])/gi, `$1${gap}`)
      .replace(/\/(issues|pull|discussions)\/(?=[0-9])/gi, `/$1/${gap}`)
      .replace(/<!--/g, "&lt;!--")
      // GitHub fetches an image's URL for whoever views the page.
      .replace(/!(?=\[)/g, `!${gap}`)
      // A tag would close the quote the body sits in, or fold away what follows.
      .replace(/<(?=[A-Za-z/!?])/g, `<${gap}`)
  );
}

const quotedLines = (text) =>
  text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

/** A quote of the agent's text, with the kit's own notice after it when it was cut. */
function quoteAgentText(text, cap = SECTION_TEXT_CAP) {
  const clean = neutralisePullRequestText(text);
  const cut = clean.length > cap;
  return `${quotedLines(clean.slice(0, cap))}${cut ? "\n\n_(truncated by agent-kit)_" : ""}`;
}

/** One line of the agent's text, for a list item. */
const itemLine = (text) =>
  neutralisePullRequestText(text).replace(/\s+/g, " ").trim().slice(0, ITEM_TEXT_CAP);

const agentNote = (what) => `_${what} the agent's own text, not checked by agent-kit._`;

/** The closing keywords GitHub acts on, followed by an issue reference. */
const CLOSING_KEYWORD =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]+(?:[\w.-]+\/[\w.-]+)?#\d/i;

function issuesSection(outcome, issue, result) {
  if (outcome === "complete") return `Closes #${issue}`;
  const lines = [`Related to #${issue}`, ""];
  if (outcome === "partial") {
    lines.push("This work is partial, so it does not close the issue. Still outstanding:");
  } else if (outcome === "blocked") {
    lines.push("This work is blocked, so it does not close the issue. What blocks it:");
  } else {
    lines.push("This run failed, so it does not close the issue.");
  }
  if (result.outstanding?.length) {
    lines.push("", ...result.outstanding.map((item) => `- ${itemLine(item)}`));
  }
  if (outcome === "failed" && result.diagnostic) {
    lines.push("", "Diagnostic:", "", quoteAgentText(result.diagnostic));
  }
  return lines.join("\n");
}

/** How the evidence block quotes a command's output and names a one-line value: inert, as the rest of the body is. */
export const EVIDENCE_TEXT = Object.freeze({
  quote: (s) => quoteAgentText(s, ITEM_TEXT_CAP * 4),
  line: itemLine,
});

/** The head a body is written for, when the caller gave one. */
function bodyStateOf({ result, head, revisionEvidence, riskTier, requiredEvidence }) {
  const at = head ?? revisionEvidence?.head;
  if (at === undefined) return null;
  if (!/^[0-9a-f]{40}$/.test(at)) throw new Error("the head is not a full revision");
  return {
    head: at,
    outcome: result.outcome,
    risk: riskTier,
    required: [...new Set(revisionEvidence?.requirements?.required ?? requiredEvidence)],
    records: revisionEvidence?.records ?? [],
  };
}

function evidenceSection(result, revisionEvidence, state) {
  const e = result.evidence;
  if (revisionEvidence) {
    if (!/^[0-9a-f]{40}$/.test(revisionEvidence.head ?? ""))
      throw new Error("the evidence head is not a full revision");
    for (const record of revisionEvidence.records) {
      const problem = evidenceRecordProblem(record);
      if (problem) throw new Error(`an evidence record is not valid: ${problem}`);
    }
  }
  // The kit's own block: refreshed after a push, a QA result or a conflict resolution.
  const recorded = state
    ? managedBlock("revision-evidence", evidenceBlockText({ state, text: EVIDENCE_TEXT }))
    : "";
  const withRecorded = (text) => (recorded ? `${text}\n\n${recorded}` : text);
  if (!e) {
    return withRecorded(
      [
        "_Evidence status: unavailable. This result carries no before and after comparison._",
        "",
        "### Before",
        "",
        "_Not provided._",
        "",
        "### After",
        "",
        "_Not provided._",
      ].join("\n"),
    );
  }
  const reason = e.reason ? ["", "Reason:", "", quoteAgentText(e.reason)] : [];
  const part = (text) => (text ? quoteAgentText(text) : "_Not provided._");
  return withRecorded(
    [
      `_Evidence status: ${e.status}, as the agent reports it. agent-kit has not compared the revisions._`,
      ...reason,
      "",
      "### Before",
      "",
      part(e.before),
      "",
      "### After",
      "",
      part(e.after),
    ].join("\n"),
  );
}

function testPlanSection(source, verified, result) {
  const lines =
    source === "factory"
      ? [
          "- This pull request's CI is the build Stage's check. Review, QA and security come next, each as its own Stage.",
        ]
      : verified === "passed"
        ? [
            "- The caller's verify commands passed on the pushed commit, in a job with no write credential.",
          ]
        : verified === "none"
          ? ["- No verify commands are configured, so none ran."]
          : ["- agent-kit ran nothing for this pull request: its CI is the only verified check."];
  if (result.tests) {
    lines.push("- Agent report, not verified:", "", quoteAgentText(result.tests));
  } else if (source === "factory") {
    lines.push("- Anything the builder's description says it ran is not checked by agent-kit.");
  }
  if (source === "normal") lines.push("- Do not merge without a human review.");
  return lines.join("\n");
}

function changesSection(source, result) {
  const { role, opened } = PR_SOURCES[source];
  const lines = ["Written by agent-kit:", "", `- ${opened}`];
  if (source === "normal" || source === "factory") {
    lines.push(
      source === "factory"
        ? "- Its commits were validated before the push against the repository's implementation scope mode: no secrets, `.git` or path that runs on checkout, no merge, symbolic link or submodule, and every path inside the plan's Allowed paths."
        : "- Its commits were validated before the push against the repository's implementation scope mode: no secrets, `.git` or path that runs on checkout, no merge, symbolic link or submodule.",
    );
  }
  lines.push("", `### The ${role}'s description`, "");
  if (!result.changes) {
    lines.push("_The agent wrote no description of the change._");
    return lines.join("\n");
  }
  // A legacy body keeps the one cap it always had.
  lines.push(
    agentNote("The quote below is"),
    "",
    quoteAgentText(result.changes, result.legacy ? STRUCTURED_BODY_CAP : SECTION_TEXT_CAP),
  );
  return lines.join("\n");
}

function mergeRiskSection(result, trusted, managed) {
  // The kit's assessment, or its "not assessed" line, is the block a refresh rewrites; it ends the section.
  const kit = (text) => (managed ? managedBlock("merge-risk", text) : text);
  if (trusted) return kit(trusted);
  if (!result.risk) return kit(PR_REVERSIBLE_NOT_ASSESSED);
  return [
    agentNote("The risk note below is"),
    "",
    quoteAgentText(result.risk),
    "",
    kit(PR_REVERSIBLE_NOT_ASSESSED),
  ].join("\n");
}

/**
 * The title and body of a pull request from a Stage result. `outcome` alone
 * decides whether a closing keyword appears. `trusted` text is the caller's:
 * `decisions` (checked Rulings) and `mergeRisk` (an assessment ending in the
 * `**Reversible:**` line).
 * @param {object} input
 * @param {keyof typeof PR_SOURCES} input.source
 * @param {number} input.issue
 * @param {import("../stage/result.mjs").normaliseStageResult extends (...a: any) => infer R ? R : never} input.result
 * @param {"passed" | "none" | "unknown"} [input.verified]
 * @param {string} [input.decisions]
 * @param {string} [input.mergeRisk]
 * @param {{records: object[], head: string, requirements?: {required: string[]}}} [input.revisionEvidence]
 *   the kit's own evidence records (`cli/src/evidence/`), for the head the body is written for
 * @param {string} [input.head] the head the body is written for; with it the body carries the
 *   state line and managed blocks a refresh and the merge gate read (`refresh.mjs`)
 * @param {"low" | "medium" | "high" | "unknown"} [input.riskTier] the Risk tier the Merge risk states
 * @param {string[]} [input.requiredEvidence] the evidence kinds this change owes
 * @returns {{ title: string, body: string, outcome: string }}
 */
export function renderStageResult({
  source,
  issue,
  result,
  verified = "unknown",
  decisions = "",
  mergeRisk = "",
  revisionEvidence,
  head,
  riskTier = "unknown",
  requiredEvidence = [],
}) {
  if (!Object.hasOwn(PR_SOURCES, source))
    throw new Error(`unknown pull request source "${source}"`);
  if (!Number.isInteger(issue) || issue < 1) throw new Error("the issue number is not valid");
  const { verb, why } = PR_SOURCES[source];
  const { outcome } = result;
  const line = neutralisePullRequestText(result.title)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, STRUCTURED_TITLE_CAP);
  const title = line || `${verb} the verified plan for #${issue}`;

  const state = bodyStateOf({ result, head, revisionEvidence, riskTier, requiredEvidence });
  const agentDecisions = result.decisions
    ? [agentNote("The decisions below are"), "", quoteAgentText(result.decisions)].join("\n")
    : "";
  const body = renderPullRequestBody({
    why: result.why
      ? [agentNote("The reason below is"), "", quoteAgentText(result.why)].join("\n")
      : `Issue #${issue} ${why}`,
    summary: [
      `Outcome: ${outcome}.`,
      "",
      ...(result.summary
        ? [agentNote("The summary below is"), "", quoteAgentText(result.summary)]
        : ["What changed is the agent's own account, quoted under Changes."]),
    ].join("\n"),
    changes: changesSection(source, result),
    evidence: evidenceSection(result, revisionEvidence, state),
    issues: issuesSection(outcome, issue, result),
    decisions: [decisions.trim(), agentDecisions].filter(Boolean).join("\n\n"),
    testPlan: testPlanSection(source, verified, result),
    mergeRisk: mergeRiskSection(result, mergeRisk.trim(), state !== null),
  });
  if (outcome !== "complete" && CLOSING_KEYWORD.test(body)) {
    throw new Error("the rendered body would close an issue for work that is not complete");
  }
  return { title, body, outcome };
}
