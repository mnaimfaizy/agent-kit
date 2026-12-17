// What the plan is as a CI Stage (ADR 0024): its limits, the paths its brief
// names in the sandbox, what the Launcher adds to the trusted step's brief, and
// the shape of its Stage result (ADR 0026). The brief, with the planner prompt
// and the fenced issue text, is built by the trusted step that calls the
// Launcher.
//
// The result is one Markdown file containing a plan or questions. The Launcher
// checks its shape to judge completion. The trusted publishing step
// (.github/agent-runtime/plan-comment.mjs `publish`) checks the shape again,
// then the caps, and scripts/plan-publish.test.mjs holds the two to the same
// shapes.

import { evaluatePlan } from "../plan/evaluate.mjs";
import { routeSentence } from "./egress-route.mjs";

/** The Stage as `cli/harnesses.json` and the settings name it. */
export const STAGE = "plan";

/** Where the sandbox holds the checkout. */
export const WORKSPACE = "/workspace";

/** The folder the brief and the prompt go in. */
export const IN_DIR = "/agent-kit/in";
export const BRIEF_PATH = `${IN_DIR}/brief.md`;
/** The one kit-written line the harness gets on its stdin (ADR 0027). */
export const PROMPT_PATH = `${IN_DIR}/prompt.md`;
/** The one result path every plan brief names. */
export const RESULT_PATH = "/agent-kit/out/plan.md";

/** The most the result holds: past it, nothing is published. */
export const MAX_RESULT_BYTES = 256 * 1024;

/** The most read out of the sandbox, so an oversized result is named as one. */
export const MAX_COPY_BYTES = 10 * 1024 * 1024;

/** The limits a plan runs within unless a flag says otherwise. */
export const LIMITS = Object.freeze({
  setupMinutes: 10,
  scanMinutes: 20,
  turns: 60,
  tokens: 5_000_000,
});

/** What the command calls the result in its lines. */
export const RESULT_NAME = "plan.md";

/** The page that describes this Stage on the Launcher. */
export const DOCS_PAGE = "plan-implement-review.md#the-plan-through-the-launcher";

/** A stopped run's result is left as it is: the trusted step publishes none. */
export const markStopped = (data) => data;
/** What the result's line adds on a run a limit stopped. */
export const stoppedNote = () => "partial, so nothing of it is to be published";

export const PROMPT = `Read the plan brief at ${BRIEF_PATH} and follow it exactly. Write the result to the path it names, and put no file content in your answer.\n`;

/** The Launcher's own opening of the brief, before the trusted step's. */
export function briefPreamble(shape) {
  const { checkoutConfig, instructionFiles } = shape;
  const listed = (paths) => paths.map((p) => `\`${p}\``).join(", ");
  return [
    "# Stage brief, from the agent-kit Launcher",
    "",
    "You are planning an issue inside a closed, disposable sandbox. " +
      routeSentence(shape) +
      ", and the harness's own web and server-side tools are off. You hold no GitHub credential and post nothing: a trusted step posts your plan from your result file after you finish. Nothing you change here is kept.",
    "",
    `- The repository: \`${WORKSPACE}\`, a copy of the checked-out commit, with no \`.git\` folder.`,
    `- Your result: write it to \`${RESULT_PATH}\`, whatever file name the text below uses. It is the one result that leaves the sandbox. Write it early and keep it whole as you add to it.`,
    `- The harness's own config is not in the copy (${listed(checkoutConfig)}), so none of it could configure you.`,
    `- The files the harness loads by itself (${listed(instructionFiles)}) are the trusted commit's.`,
    "",
    "## The result file",
    "",
    "Markdown. Start with `## Agent plan` followed by the plan, or use `## Agent plan: questions` followed by questions when the brief below offers that outcome. Caps: 256 KiB, 60000 characters and 2000 lines. An invalid result fails the Stage.",
    "",
    "-----",
    "",
    "",
  ].join("\n");
}

const HEADING = /^## Agent plan(?:: questions)?[ \t]*$/;
/** Any control character but a tab, a line feed and a carriage return. */
const CONTROL = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/**
 * Why `data` is no Stage result, or null for a plan or questions under their
 * heading. The reason is the kit's own words alone.
 * @param {Buffer} data
 * @returns {string | null}
 */
export function invalid(data) {
  if (data.length > MAX_RESULT_BYTES) {
    return `the file there is over the size cap of ${MAX_RESULT_BYTES / 1024} KiB`;
  }
  const bad = (what) => `the file there is not a plan: ${what}`;
  let text;
  try {
    // A leading byte order mark is dropped by the decoder.
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return bad("it is not UTF-8");
  }
  if (CONTROL.test(text)) return bad("it holds a control character");
  const lines = text.split(/\r\n|\r|\n/);
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1 || !HEADING.test(lines[first])) {
    return bad("its first line is not a plan or questions heading");
  }
  if (!lines.slice(first + 1).some((line) => line.trim() !== "")) {
    return bad("nothing follows its heading");
  }
  return null;
}

/**
 * Whether a plan result can be implemented, through the evaluator
 * the Factory shares. A result `invalid` refuses is never evaluated.
 * @param {Buffer} data
 * @param {Parameters<typeof evaluatePlan>[1]} [options]
 */
export function evaluatePlanResult(data, options = {}) {
  return evaluatePlan(new TextDecoder("utf-8").decode(data), options);
}
