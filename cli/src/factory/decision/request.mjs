// The Factory's Decision Request: the one comment a task asks a person in, and
// its parser. The renderer is pure, so a fixture holds its exact text
// (scripts/factory-decision-request.static.test.mjs over
// scripts/fixtures/factory/decision/).

import { untrustedText } from "../checks/plan-header.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";

/** What a request asks: the planner's own questions, plan approval, drafted acceptance criteria, whether to go on after `max_attempts` failed Attempts, or after a security change only a person may apply, how to resolve a merge conflict, or whether to go on after `max_resolutions` resolutions, or what to do about a failed review no Response round can answer. */
export const DECISION_KINDS = Object.freeze([
  "questions",
  "approval",
  "criteria",
  "attempts",
  "security",
  "conflict",
  "resolutions",
  "review-respond",
]);

export const REQUEST_MARKER = new RegExp(
  `^<!-- factory:decision-request${VERSION_PATTERN} attempt=([1-9][0-9]*) -->`,
);
const CONTEXT_MARKER =
  /^<!-- factory:decision-context v=1 plan=([1-9][0-9]*) kinds=([a-z,-]+) -->$/m;
const CONFLICT_MARKER = new RegExp(
  `^<!-- factory:decision-request${VERSION_PATTERN} kind=conflict claim=([A-Za-z0-9._:+-]+) -->`,
);
const CONFLICT_CONTEXT_MARKER =
  /^<!-- factory:decision-context v=1 kinds=conflict base=([0-9a-f]{40,64}) head=([0-9a-f]{40,64}) -->$/m;
const QUESTION_HEADING = /^### Q([1-9][0-9]*): (.*)$/gm;
const OPTION_LIST = /^\*\*Options:\*\*\n\n((?:[1-9][0-9]*\. .*(?:\n|$))+)/m;

/** The most questions one request holds. */
export const MAX_QUESTIONS = 12;

/** Free text on one line, defused: it cannot pose as a heading, a marker or an `A<n>:` line. */
const line = (text, cap) => untrustedText(text, cap).replace(/\s+/g, " ");

function planMarkers({ attempt, plan, kinds }) {
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new Error("attempt must be a positive integer");
  if (!Number.isInteger(plan) || plan < 1) throw new Error("plan must be a positive integer");
  const asked = DECISION_KINDS.filter((k) => k !== "conflict");
  if (!kinds?.length || !kinds.every((k) => asked.includes(k))) {
    throw new Error(`kinds must be among ${asked.join(", ")}`);
  }
  return [
    `<!-- factory:decision-request${VERSION_TOKEN} attempt=${attempt} -->`,
    `<!-- factory:decision-context v=1 plan=${plan} kinds=${kinds.join(",")} -->`,
  ];
}

function conflictMarkers({ claim, base, head }) {
  const markers = [
    `<!-- factory:decision-request${VERSION_TOKEN} kind=conflict claim=${claim} -->`,
    `<!-- factory:decision-context v=1 kinds=conflict base=${base} head=${head} -->`,
  ];
  if (!CONFLICT_MARKER.test(markers[0]) || !CONFLICT_CONTEXT_MARKER.test(markers[1])) {
    throw new Error("a conflict request needs a plain claim nonce and two full commit shas");
  }
  return markers;
}

// The comment's form:
//
//   <!-- factory:decision-request v=1 attempt=<n> -->
//   <!-- factory:decision-context v=1 plan=<p> kinds=<questions|approval|criteria|attempts|security|resolutions|review-respond,...> -->
//   ## Decision Request: <title>
//   ### Q1: <question>          options, evidence, recommendation
//   ...
//   ```text
//   A1:
//   ```                         the block a person copies, fills in and posts as a reply
//
// A `conflict` request is the same comment under two markers of its own: it
// answers a resolve Claim, not a plan, and names the two commits that conflicted.
//
//   <!-- factory:decision-request v=1 kind=conflict claim=<nonce> -->
//   <!-- factory:decision-context v=1 kinds=conflict base=<sha> head=<sha> -->
//
// The engine writes it as a new comment. A person never edits it: the answer is
// the person's own reply, and only a write user's reply counts (answers.mjs).

/**
 * The comment a task asks a person in. With `conflict`, the request answers that
 * resolve Claim and takes no `attempt`, `plan` or `kinds`.
 * @param {{
 *   conflict?: { claim: string, base: string, head: string },
 *   attempt?: number,
 *   plan?: number,
 *   kinds?: string[],
 *   title: string,
 *   intro: string,
 *   questions: Array<{ question: string, options: string[], recommendation: string, evidence: string, evidenceCap?: number }>,
 * }} input
 * @returns {string}
 */
export function renderDecisionRequest({ conflict, attempt, plan, kinds, title, intro, questions }) {
  const markers = conflict ? conflictMarkers(conflict) : planMarkers({ attempt, plan, kinds });
  if (!questions?.length || questions.length > MAX_QUESTIONS) {
    throw new Error(`a request holds one to ${MAX_QUESTIONS} questions`);
  }
  const sections = questions.flatMap((q, i) => {
    const evidence = (untrustedText(q.evidence ?? "", q.evidenceCap ?? 1000) || "none given")
      .split("\n")
      .map((l) => (l === "" ? ">" : `> ${l}`));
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
    ...markers,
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
 * A `conflict` request has no `attempt` or `plan`, and carries its `claim`, `base` and `head`.
 * @returns {{ attempt: number | null, plan: number | null, kinds: string[], claim?: string, base?: string, head?: string, questions: Array<{ n: number, question: string, options: string[] }> } | null}
 */
export function parseDecisionRequest(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  const marker = REQUEST_MARKER.exec(text);
  const conflict = marker ? null : CONFLICT_MARKER.exec(text);
  if (!marker && !conflict) return null;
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
  if (conflict) {
    const commits = CONFLICT_CONTEXT_MARKER.exec(text);
    return {
      attempt: null,
      plan: null,
      kinds: ["conflict"],
      claim: conflict[1],
      base: commits?.[1],
      head: commits?.[2],
      questions,
    };
  }
  const context = CONTEXT_MARKER.exec(text);
  const kinds = context ? context[2].split(",").filter((k) => DECISION_KINDS.includes(k)) : [];
  return {
    attempt: Number(marker[1]),
    plan: context ? Number(context[1]) : null,
    kinds,
    questions,
  };
}
