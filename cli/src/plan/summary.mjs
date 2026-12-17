// The current issue summary: one comment that leads with what a maintainer
// decides on (eligibility, next action, outcome, scope, risk, recovery,
// verification), keeps one line of progress through merge, and folds the plan,
// its diagnosis and earlier revisions. Pure: no IO, and no import, so a
// publisher that runs from a copied folder can carry it. The outcome is the
// shared evaluator's (cli/src/plan/evaluate.mjs); this file only words it.
// Contract suite: scripts/plan-summary.test.mjs.

/** What each eligibility outcome is called in the heading. */
export const OUTCOME_LABELS = Object.freeze({
  eligible: "Eligible",
  approval_required: "Approval required",
  clarification_required: "Questions open",
  split_required: "Split required",
  ineligible: "Not eligible",
});

/** The stages a summary tracks through merge, in order. */
export const STAGES = Object.freeze([
  "plan",
  "approval",
  "implementation",
  "verification",
  "evidence",
  "review",
  "merge",
]);

export const PROGRESS_STATES = Object.freeze([
  "pending",
  "waiting",
  "running",
  "done",
  "failed",
  "not needed",
]);

const SUMMARY_PROGRESS_START = "<!-- agent-kit-progress -->";
const SUMMARY_PROGRESS_END = "<!-- /agent-kit-progress -->";
const SUMMARY_SCOPE_SHOWN = 8;
const SUMMARY_HISTORY_KEPT = 20;
const SUMMARY_REASON_CAP = 300;

const summaryCap = (text, n) => {
  const t = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const inlineCode = (text) => `\`${String(text).replace(/`/g, "'")}\``;
const endSentence = (text) => (/[.!?…]$/.test(text) ? text : `${text}.`);
const capitalised = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The first paragraph of the plan's prose that is not a heading, a fence or a list marker line. */
function firstProseParagraph(prose) {
  let inFence = false;
  const out = [];
  for (const line of String(prose ?? "").split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^\s*#{1,6}\s/.test(line)) {
      if (out.length) break;
      continue;
    }
    if (line.trim() === "") {
      if (out.length) break;
      continue;
    }
    out.push(line.trim());
  }
  return out.join(" ");
}

/** The text of a `Recovery` or `Outcome` line the planner wrote, as `**Recovery** — text` or `Recovery: text`, outside any code fence. */
function labelledLine(prose, names) {
  const text = String(prose ?? "").replace(/^[ \t]*```[\s\S]*?^[ \t]*```[ \t]*$/gm, "");
  const re = new RegExp(
    `^[ \\t]*(?:[-*][ \\t]+)?(?:\\*\\*)?(?:${names})(?:\\*\\*)?[ \\t]*(?:[:\u2014]|-(?=[ \\t]))(?:\\*\\*)?[ \\t]*(\\S.*)$`,
    "im",
  );
  const m = re.exec(text);
  return m ? summaryCap(m[1].replace(/\*\*/g, ""), 300) : "";
}

/** The next action for an outcome, in the words a maintainer acts on. */
export function nextAction({ outcome, evaluation, n, paths = [] }) {
  const shown = paths.slice(0, 3).map(inlineCode).join(", ");
  switch (outcome) {
    case "eligible":
      return "Apply `agent:implement` to start implementation.";
    case "approval_required":
      return `Review ${shown || "the added paths"}${paths.length > 3 ? " and others" : ""} and reply \`/agent approve ${n}\` to resume.`;
    case "clarification_required":
      return "Answer the open questions on this issue, then apply `agent:plan` again.";
    case "split_required":
      return `Review the proposed split and reply \`/agent approve ${n}\` to create the sub-issues.`;
    default:
      return evaluation?.replan
        ? "Revise the issue or plan, then apply `agent:plan` again."
        : "A person implements this work; the agent cannot publish it.";
  }
}

const progressText = (progress) =>
  STAGES.map((stage) => {
    const { state, url } = progress[stage];
    const label = url ? `[${state}](${url})` : state;
    return `${capitalised(stage)}: ${label}`;
  }).join(" · ");

/** Where each stage starts for a revision whose outcome is `outcome`. */
export function initialProgress(outcome) {
  const progress = Object.fromEntries(STAGES.map((s) => [s, { state: "pending" }]));
  progress.plan = { state: "done" };
  if (outcome === "eligible") progress.approval = { state: "not needed" };
  if (outcome === "approval_required" || outcome === "split_required") {
    progress.approval = { state: "waiting" };
  }
  return progress;
}

function progressBlock(progress) {
  return [
    SUMMARY_PROGRESS_START,
    `**Progress** — ${progressText(progress)}`,
    SUMMARY_PROGRESS_END,
  ].join("\n");
}

const SUMMARY_PROGRESS_BLOCK = new RegExp(
  `${SUMMARY_PROGRESS_START}\\n\\*\\*Progress\\*\\* — ([^\\n]*)\\n${SUMMARY_PROGRESS_END}`,
);
const PROGRESS_PART = /^(\w+): (?:\[([a-z ]+)\]\((https:\/\/[^\s)]+)\)|([a-z ]+))$/;

/** The progress a summary body holds, or null when it holds none. */
export function parseProgress(body) {
  const m = SUMMARY_PROGRESS_BLOCK.exec(String(body ?? ""));
  if (!m) return null;
  const progress = {};
  for (const part of m[1].split(" · ")) {
    const p = PROGRESS_PART.exec(part);
    if (!p) return null;
    const stage = p[1].toLowerCase();
    const state = p[2] ?? p[4];
    if (!STAGES.includes(stage) || !PROGRESS_STATES.includes(state)) return null;
    progress[stage] = p[3] ? { state, url: p[3] } : { state };
  }
  return STAGES.every((s) => progress[s]) ? progress : null;
}

/**
 * The summary body with one stage's state set. A link must be an https GitHub
 * URL; a stage or state outside the closed lists is refused.
 * @returns {string | null} null when the body holds no progress to change
 */
export function withProgress(body, stage, state, url) {
  if (!STAGES.includes(stage)) throw new Error(`not a stage: ${stage}`);
  if (!PROGRESS_STATES.includes(state)) throw new Error(`not a state: ${state}`);
  if (url !== undefined && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/[\w./#?=&-]+$/.test(url)) {
    throw new Error("a progress link must be an https://github.com URL");
  }
  const progress = parseProgress(body);
  if (!progress) return null;
  progress[stage] = url ? { state, url } : { state };
  return String(body).replace(SUMMARY_PROGRESS_BLOCK, () => progressBlock(progress));
}

function scopeText(paths) {
  if (!paths.length) return "None declared.";
  const shown = paths.slice(0, SUMMARY_SCOPE_SHOWN).map(inlineCode).join(", ");
  const more = paths.length - SUMMARY_SCOPE_SHOWN;
  return more > 0 ? `${shown} and ${more} more.` : `${shown}.`;
}

function verificationText(header) {
  const parts = [];
  if (header.qa) parts.push(`QA: ${endSentence(summaryCap(header.qa, 200))}`);
  const checks = header.test_plan ?? [];
  if (checks.length) {
    const kinds = [...new Set(checks.map((c) => c.check))].join(", ");
    parts.push(
      `${checks.length} acceptance ${checks.length === 1 ? "check" : "checks"} (${kinds}).`,
    );
  }
  return parts.join(" ") || "None stated.";
}

function decisionLines(evaluation, header) {
  const lines = [];
  if (evaluation.sensitivePaths?.length) {
    lines.push(
      `- Sensitive paths need approval: ${evaluation.sensitivePaths.map(inlineCode).join(", ")}`,
    );
  }
  for (const q of header?.questions ?? []) lines.push(`- Question: ${summaryCap(q.question, 200)}`);
  for (const s of header?.split ?? [])
    lines.push(`- Proposed sub-issue: ${summaryCap(s.title, 120)}`);
  for (const reason of evaluation.reasons ?? [])
    lines.push(`- ${summaryCap(reason, SUMMARY_REASON_CAP)}`);
  return lines.length ? ["**Decisions**", ...lines, ""] : [];
}

/** A line per earlier revision, kept from the summary this one replaces. */
export function historyOf(previousBody) {
  const text = String(previousBody ?? "");
  const lines = [];
  const title = /^(?:<!--[^\n]*?-->)?\*\*Plan (\d+) · ([^*\n]+)\*\*/m.exec(text);
  if (title) {
    const risk = /^\*\*Risk tier\*\* — ([^\n]*?)\s*$/m.exec(text);
    lines.push(
      `- Plan ${title[1]} · ${title[2]}${risk ? ` · risk ${summaryCap(risk[1], 80)}` : ""}`,
    );
  }
  const earlier = /<summary>Earlier revisions<\/summary>\n\n([\s\S]*?)\n\n<\/details>/.exec(text);
  if (earlier) lines.push(...earlier[1].split("\n").filter((l) => l.startsWith("- Plan ")));
  return lines.slice(0, SUMMARY_HISTORY_KEPT);
}

/** The number of the summary body, or 0. */
export const revisionOf = (body) =>
  Number(/^(?:<!--[^\n]*?-->)?\*\*Plan (\d+)(?: ·|\*\*)/m.exec(String(body ?? ""))?.[1] ?? 0);

/**
 * The plan summary.
 * @param {{
 *   n: number,
 *   evaluation: { outcome: string, replan?: boolean, header?: object, reasons?: string[], sensitivePaths?: string[], risk?: string },
 *   prose: string,
 *   history?: string[],
 *   runUrl?: string,
 *   progress?: object,
 *   headerBlock?: string
 * }} input `prose` is already safe to publish; `history` is from `historyOf`
 */
export function renderSummary(input) {
  const { n, evaluation, prose, history = [], runUrl, progress, headerBlock } = input;
  const header = evaluation.header;
  const outcome = evaluation.outcome;
  const risk = header?.risk ?? evaluation.risk;
  const paths = header?.allowed_paths ?? [];
  const outcomeText =
    labelledLine(prose, "Outcome") ||
    summaryCap(firstProseParagraph(prose), 300) ||
    "The planner stated no outcome.";
  const recovery =
    labelledLine(prose, "Recovery|Rollback") ||
    "Not stated by the planner. A person assesses recovery at review.";
  const riskLine = risk
    ? `${capitalised(risk)}.${header?.risk_reason ? ` ${endSentence(summaryCap(header.risk_reason, 300))}` : ""}${risk === "high" ? " Human merge approval required." : ""}`
    : "Not stated.";
  const lines = [
    `**Plan ${n} · ${OUTCOME_LABELS[outcome] ?? "Not eligible"}**  `,
    `**Next action** — ${nextAction({ outcome, evaluation, n, paths: evaluation.sensitivePaths?.length ? evaluation.sensitivePaths : paths })}  `,
    `**Outcome** — ${endSentence(outcomeText)}  `,
    `**Scope** — ${scopeText(paths)}  `,
    `**Risk tier** — ${riskLine}  `,
    `**Recovery** — ${endSentence(recovery)}  `,
    `**Verification** — ${header ? verificationText(header) : "Not stated."}`,
    "",
    ...decisionLines(evaluation, header),
    ...(runUrl ? [`**Links** — [Plan run](${runUrl})`, ""] : []),
    progressBlock(progress ?? initialProgress(outcome)),
    "",
    ...(headerBlock
      ? ["<details>", "<summary>Plan header</summary>", "", headerBlock, "", "</details>", ""]
      : []),
    "<details>",
    "<summary>Plan, diagnosis and alternatives</summary>",
    "",
    prose,
    "",
    "</details>",
  ];
  if (history.length) {
    lines.push(
      "",
      "<details>",
      "<summary>Earlier revisions</summary>",
      "",
      history.join("\n"),
      "",
      "</details>",
    );
  }
  return lines.join("\n");
}

/** The questions-only summary: the questions stay visible, since they are what is asked. */
export function renderQuestionsSummary({ questions, runUrl }) {
  return [
    "**Plan questions · Answers needed**  ",
    "**Next action** — Add the answers to the issue description, then apply `agent:plan` again. Implementation waits for a newer plan; no earlier plan can be used.",
    "",
    ...(runUrl ? [`**Links** — [Plan run](${runUrl})`, ""] : []),
    "**Questions**",
    "",
    questions,
  ].join("\n");
}
