// What the build Stage's trusted steps write on the issue, and what the sweep
// reads back (spec #500, Building). Pure: no IO. Contract suite:
// scripts/factory-build-notes.test.mjs.
//
// Two comments, both written as the engine and both tied to the Claim they
// answer by its nonce:
//
//   <!-- factory:build-failed v=1 claim=<nonce> -->            one failed Attempt
//   <!-- factory:decision-request v=1 kind=wider-paths claim=<nonce> -->
//                                                         the builder needs wider paths
//
// The wider-paths request itself comes from the builder as data: the Stage's
// result is `{ title, body }`, so a builder that cannot finish inside the
// plan's Allowed paths ends with a title that starts `wider-paths:` and one
// fenced `agent-kit-wider-paths` block of JSON in the body, and commits
// nothing it cannot keep (an empty commit does, since a Stage with no commit
// fails before it has a result).

import { untrustedText } from "../checks/plan-header.mjs";
import { renderDecisionRequest } from "../decision/request.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";

const BUILD_FAILURE_MARKER = new RegExp(
  `^<!-- factory:build-failed${VERSION_PATTERN} claim=([A-Za-z0-9._:+-]+) -->`,
);
const WIDER_PATHS_MARKER = new RegExp(
  `^<!-- factory:decision-request${VERSION_PATTERN} kind=wider-paths claim=([A-Za-z0-9._:+-]+) -->`,
);
const BUILD_QUESTIONS_MARKER = new RegExp(
  `^<!-- factory:build-questions${VERSION_PATTERN} claim=([A-Za-z0-9._:+-]+) -->$`,
  "m",
);
const REQUEST_START = new RegExp(`^<!-- factory:decision-request${VERSION_PATTERN} attempt=`);
const WIDER_PATHS_BLOCK = /^```agent-kit-wider-paths[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;

export const WIDER_PATHS_TITLE = /^\s*wider-paths:/i;
export const MAX_REQUEST_PATHS = 20;
export const REQUEST_PATH_CAP = 200;
export const REQUEST_REASON_CAP = 1500;

/** The failure note's text. `reasons` are kit words or already-cut paths. */
export function renderBuildFailure({ claim, attempt, reasons }) {
  const lines = reasons
    .slice(0, 20)
    .map((r) => `- ${untrustedText(String(r).replace(/`/g, "'"), 240)}`);
  return [
    `<!-- factory:build-failed${VERSION_TOKEN} claim=${claim} -->`,
    `The build Stage's attempt ${attempt} ended without a verified head, so nothing was merged forward and the task is built again. It counts as one failed Attempt.`,
    "",
    ...lines,
  ].join("\n");
}

/** The failed-build note the engine wrote for `claim`, or null. */
export function buildFailureFor(comments, isEngine, claim) {
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const match = BUILD_FAILURE_MARKER.exec(String(comment.body ?? ""));
    if (match && match[1] === claim) return { commentId: comment.id };
  }
  return null;
}

/** The wider-paths Decision Request the engine wrote for `claim`, or null. */
export function widerPathsRequestFor(comments, isEngine, claim) {
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const match = WIDER_PATHS_MARKER.exec(String(comment.body ?? ""));
    if (match && match[1] === claim) return { commentId: comment.id };
  }
  return null;
}

const safeGlob = (p) =>
  typeof p === "string" &&
  p.length > 0 &&
  p.length <= REQUEST_PATH_CAP &&
  !p.startsWith("/") &&
  !/[\\`\0-\x1f\x7f]/.test(p) &&
  p.split("/").every((s) => s !== ".." && s !== ".");

/**
 * The builder's request in its Stage result, or null when the result is not one.
 * A result that claims to be one but cannot be read is `{ error }`.
 * @param {{ title: string, body: string }} result
 * @returns {null | { error: string } | { paths: string[], reason: string }}
 */
export function parseWiderPathsRequest(result) {
  if (!WIDER_PATHS_TITLE.test(String(result?.title ?? ""))) return null;
  const blocks = [...String(result.body ?? "").matchAll(WIDER_PATHS_BLOCK)];
  if (blocks.length !== 1) {
    return { error: "the wider-paths request needs exactly one agent-kit-wider-paths block" };
  }
  let data;
  try {
    data = JSON.parse(blocks[0][1]);
  } catch {
    return { error: "the wider-paths block is not JSON" };
  }
  const keys = data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data) : [];
  if (keys.sort().join(",") !== "paths,reason") {
    return { error: "the wider-paths block is one object with exactly paths and reason" };
  }
  if (
    !Array.isArray(data.paths) ||
    data.paths.length === 0 ||
    data.paths.length > MAX_REQUEST_PATHS ||
    !data.paths.every(safeGlob)
  ) {
    return {
      error: `the wider-paths paths are one to ${MAX_REQUEST_PATHS} relative paths, with no .., backslash or backtick`,
    };
  }
  if (typeof data.reason !== "string" || data.reason.trim() === "") {
    return { error: "the wider-paths reason is empty" };
  }
  return {
    paths: [...new Set(data.paths)],
    reason: untrustedText(data.reason, REQUEST_REASON_CAP),
  };
}

/**
 * The Decision Request a trusted step posts for a wider-paths ending of the build (the default)
 * or resolve `stage`. The paths and the reason are the agent's own words, shown as untrusted text. */
export function renderWiderPathsRequest({ claim, attempt, currentPaths, request, stage }) {
  const list = (paths) => paths.map((p) => `  - \`${p}\``);
  const { name, what, agent, stopped, keep } = widerPathsWords(stage ?? "build");
  return [
    `<!-- factory:decision-request${VERSION_TOKEN} kind=wider-paths claim=${claim} -->`,
    `### Decision Request: widen the Allowed paths of this ${what}?`,
    "",
    `**Task:** ${name} Stage, attempt ${attempt}. The ${agent} ${stopped}; nothing was pushed.`,
    "",
    "**Q1.** Should the plan also allow these paths?",
    "",
    ...list(request.paths),
    "",
    "The plan's Allowed paths now:",
    "",
    ...list(currentPaths),
    "",
    "**Options:**",
    "",
    "1. Widen: ask for a new plan that lists the paths, then set the task back to `factory:planned`.",
    `2. Keep the paths: ${keep}`,
    "",
    `**Recommendation:** decide from the ${agent}'s reason below; the Factory does not judge it.`,
    "",
    `_The ${agent}'s reason, as it wrote it (untrusted):_`,
    "",
    request.reason
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n"),
  ].join("\n");
}

/** The build Stage's `questions` Decision Request, written for `claim`, or null. */
export function buildQuestionsFor(comments, isEngine, claim) {
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const body = String(comment.body ?? "");
    if (!REQUEST_START.test(body)) continue;
    const match = BUILD_QUESTIONS_MARKER.exec(body);
    if (match && match[1] === claim) return { commentId: comment.id };
  }
  return null;
}

/**
 * The Decision Request a factory-mode Chief of Staff's `result: questions` ends the
 * Stage with (ADR 0040): the standard request (`A<n>:` answers, read back by the plan
 * Stage), tied to the Claim it answers so the sweep can release it `question`.
 * @param {{ claim: string, attempt: number, plan: number, questions: Array<{ question: string, options: string[], recommendation: string, evidence: string }> }} input
 */
export function renderBuildQuestions({ claim, attempt, plan, questions }) {
  const request = renderDecisionRequest({
    attempt,
    plan,
    kinds: ["questions"],
    title: "the builder has questions it cannot rule on",
    intro:
      "The Chief of Staff building this task ended its Stage on these questions: none could be settled from evidence GitHub still shows. Nothing was merged forward. The task is planned again with your answers.",
    questions,
  });
  const [first, ...rest] = request.split("\n");
  return [first, `<!-- factory:build-questions${VERSION_TOKEN} claim=${claim} -->`, ...rest].join(
    "\n",
  );
}

/** What the Wider-paths request says of the Stage that stopped. */
const WIDER_PATHS_STAGES = Object.freeze({
  build: {
    what: "build",
    agent: "builder",
    stopped: "could not finish inside the plan's Allowed paths and stopped",
    keep: "close this task, or narrow the issue so the builder can finish inside them.",
  },
  resolve: {
    what: "resolution",
    agent: "resolver",
    stopped: "could not resolve the conflicts inside the plan's Allowed paths and stopped",
    keep: "merge the base into the branch yourself, or close this task.",
  },
});

/** The words of `stage`, with its name. A function, so it can sit below its caller. */
function widerPathsWords(stage) {
  return { name: stage, ...WIDER_PATHS_STAGES[stage] };
}
