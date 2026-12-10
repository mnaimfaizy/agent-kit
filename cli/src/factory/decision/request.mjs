// The Factory's Decision Request (spec #500, Contracts): the one comment a task
// asks a person in, and its parser. The renderer is pure, so a fixture holds its
// exact text (scripts/factory-decision-request.test.mjs over
// scripts/fixtures/factory/decision/).
//
//   <!-- factory:decision-request v=1 attempt=<n> -->
//   <!-- factory:decision-context v=1 plan=<p> kinds=<questions|approval|criteria|attempts|security,...> -->
//   ## Decision Request: <title>
//   ### Q1: <question>          options, evidence, recommendation
//   ...
//   ```text
//   A1:
//   ```                         the block a person copies, fills in and posts as a reply
//
// The engine writes it as a new comment. A person never edits it: the answer is
// the person's own reply, and only a write user's reply counts (answers.mjs).

import { untrustedText } from "../checks/plan-header.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";

/** What a request asks: the planner's own questions, plan approval, drafted acceptance criteria, whether to go on after `max_attempts` failed Attempts, or after a security change only a person may apply. */
export const DECISION_KINDS = Object.freeze([
  "questions",
  "approval",
  "criteria",
  "attempts",
  "security", // ADR 0055
]);

export const REQUEST_MARKER = new RegExp(
  `^<!-- factory:decision-request${VERSION_PATTERN} attempt=([1-9][0-9]*) -->`,
);
const CONTEXT_MARKER =
  /^<!-- factory:decision-context v=1 plan=([1-9][0-9]*) kinds=([a-z,]+) -->$/m;
const QUESTION_HEADING = /^### Q([1-9][0-9]*): (.*)$/gm;
const OPTION_LIST = /^\*\*Options:\*\*\n\n((?:[1-9][0-9]*\. .*(?:\n|$))+)/m;

/** The most questions one request holds. */
export const MAX_QUESTIONS = 12;

/** Free text on one line, defused: it cannot pose as a heading, a marker or an `A<n>:` line. */
const line = (text, cap) => untrustedText(text, cap).replace(/\s+/g, " ");

/**
 * The comment a task asks a person in.
 * @param {{
 *   attempt: number,
 *   plan: number,
 *   kinds: string[],
 *   title: string,
 *   intro: string,
 *   questions: Array<{ question: string, options: string[], recommendation: string, evidence: string }>,
 * }} input
 * @returns {string}
 */
export function renderDecisionRequest({ attempt, plan, kinds, title, intro, questions }) {
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new Error("attempt must be a positive integer");
  if (!Number.isInteger(plan) || plan < 1) throw new Error("plan must be a positive integer");
  if (!kinds?.length || !kinds.every((k) => DECISION_KINDS.includes(k))) {
    throw new Error(`kinds must be among ${DECISION_KINDS.join(", ")}`);
  }
  if (!questions?.length || questions.length > MAX_QUESTIONS) {
    throw new Error(`a request holds one to ${MAX_QUESTIONS} questions`);
  }
  const sections = questions.flatMap((q, i) => {
    const evidence = (untrustedText(q.evidence ?? "", 1000) || "none given")
      .split("\n")
      .map((l) => `> ${l}`);
    return [
      `### Q${i + 1}: ${line(q.question, 500)}`,
      "",
      "**Options:**",
      "",
      ...q.options.map((o, j) => `${j + 1}. ${line(o, 200)}`),
      "",
      "**Evidence:**",
      "",
      ...evidence,
      "",
      `**Recommendation:** ${line(q.recommendation, 300)}`,
      "",
    ];
  });
  return [
    `<!-- factory:decision-request${VERSION_TOKEN} attempt=${attempt} -->`,
    `<!-- factory:decision-context v=1 plan=${plan} kinds=${kinds.join(",")} -->`,
    `## Decision Request: ${line(title, 200)}`,
    "",
    line(intro, 600),
    "",
    ...sections,
    "**How to answer.** Reply with a new comment: copy the block below and fill in every `A<n>:`. " +
      "To pick an option, its number (such as `1`) or its word (such as `Yes`) both work. " +
      "Only a reply from someone with write access counts, so do not edit this comment. " +
      "Then swap `factory:needs-decision` for `factory:queued`: answering alone does not restart the task, and an empty answer sends it back here.",
    "",
    "```text",
    ...questions.map((_, i) => `A${i + 1}:`),
    "```",
  ].join("\n");
}

/**
 * What a request comment says, or null when the body is no request.
 * `options` are a question's numbered list in order, so option `<n>` is `options[n - 1]`.
 * @returns {{ attempt: number, plan: number | null, kinds: string[], questions: Array<{ n: number, question: string, options: string[] }> } | null}
 */
export function parseDecisionRequest(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  const marker = REQUEST_MARKER.exec(text);
  if (!marker) return null;
  const context = CONTEXT_MARKER.exec(text);
  const kinds = context ? context[2].split(",").filter((k) => DECISION_KINDS.includes(k)) : [];
  const headings = [...text.matchAll(QUESTION_HEADING)];
  const questions = headings.map((m, i) => {
    const section = text.slice(m.index, headings[i + 1]?.index);
    const list = OPTION_LIST.exec(section)?.[1].trimEnd().split("\n") ?? [];
    return {
      n: Number(m[1]),
      question: m[2],
      options: list.map((o) => o.replace(/^[0-9]+\. /, "")),
    };
  });
  return {
    attempt: Number(marker[1]),
    plan: context ? Number(context[1]) : null,
    kinds,
    questions,
  };
}
