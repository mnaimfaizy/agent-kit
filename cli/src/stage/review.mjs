// What the review is as a CI Stage (ADR 0024): its limits, the paths its brief
// names in the sandbox, what the Launcher adds to the trusted step's brief, and
// the shape of its Stage result (ADR 0026). The brief, with the skill, the spec
// and the reviewer's open threads, is built by the trusted step that calls the
// Launcher, and so are the diff and the log it copies in.
//
// The result's shape alone is checked here, to judge completion. The trusted
// step that posts it (.github/agent-runtime/review-threads.mjs `publish`)
// checks the shape again, then the caps and the threads an entry names, and
// scripts/review-publish.test.mjs holds the two to the same shapes.

import { routeSentence } from "./egress-route.mjs";

/** The Stage as `cli/harnesses.json` and the settings name it. */
export const STAGE = "review";

/** Where the sandbox holds the checkout. */
export const WORKSPACE = "/workspace";

/** The folder the brief, the prompt and the trusted step's files go in. */
export const IN_DIR = "/agent-kit/in";
export const BRIEF_PATH = `${IN_DIR}/brief.md`;
/** The one kit-written line the harness gets on its stdin (ADR 0027). */
export const PROMPT_PATH = `${IN_DIR}/prompt.md`;
/** The one result path every review brief names. */
export const RESULT_PATH = "/agent-kit/out/review.json";

/** The most the result holds: past it, nothing is published. */
export const MAX_RESULT_BYTES = 256 * 1024;

/** The most read out of the sandbox, so an oversized result is named as one. */
export const MAX_COPY_BYTES = 10 * 1024 * 1024;

/** The limits a review runs within unless a flag says otherwise. */
export const LIMITS = Object.freeze({
  setupMinutes: 10,
  scanMinutes: 30,
  turns: 120,
  tokens: 10_000_000,
});

/** It takes the files the trusted step prepared (`--input`). */
export const TAKES_INPUTS = true;

/** What the command calls the result in its lines. */
export const RESULT_NAME = "review.json";

/** The page that describes this Stage on the Launcher. */
export const DOCS_PAGE = "plan-implement-review.md#the-review-through-the-launcher";

/** A stopped run's result is left as it is: the trusted step publishes none. */
export const markStopped = (data) => data;
/** What the result's line adds on a run a limit stopped. */
export const stoppedNote = () => "partial, so nothing of it is to be published";

export const PROMPT = `Read the review brief at ${BRIEF_PATH} and follow it exactly. Write your whole review as JSON to the result path it names, and put no finding, file content or review text in your answer.\n`;

const AXES = Object.freeze(["standards", "spec", "correctness"]);
/** A Finding's severity (ADR 0054). */
const SEVERITIES = Object.freeze(["blocking", "nit"]);

/**
 * The Launcher's own opening of the brief, before the trusted step's.
 * @param {{ checkoutConfig: readonly string[], instructionFiles: readonly string[] }} shape
 * @param {readonly string[]} [inputs]  the names of the files copied beside it
 */
export function briefPreamble(shape, inputs = []) {
  const { checkoutConfig, instructionFiles } = shape;
  const listed = (paths) => paths.map((p) => `\`${p}\``).join(", ");
  return [
    "# Stage brief, from the agent-kit Launcher",
    "",
    "You are reviewing a pull request inside a closed, disposable sandbox. " +
      routeSentence(shape) +
      ", and the harness's own web and server-side tools are off. You hold no GitHub credential and post nothing: a trusted step posts your review from your result file after you finish. Nothing you change here is kept.",
    "",
    `- The repository: \`${WORKSPACE}\`, a copy of the head under review, with no \`.git\` folder.`,
    ...(inputs.length
      ? [`- Files prepared for you: ${listed(inputs.map((name) => `${IN_DIR}/${name}`))}.`]
      : []),
    `- Your result: write it to \`${RESULT_PATH}\`. It is the one result that leaves the sandbox. Write it early and keep it whole and valid as you add to it.`,
    `- The harness's own config is not in the copy (${listed(checkoutConfig)}), so none of it could configure you.`,
    `- The files the harness loads by itself (${listed(instructionFiles)}) are the trusted commit's, whatever the pull request holds.`,
    "- Without a subagent tool, run the three axes one after another yourself.",
    "",
    "## The result file",
    "",
    "One JSON object with exactly these four keys, and no Markdown around it:",
    "",
    "```json",
    JSON.stringify(
      {
        entries: [
          {
            axis: "standards | spec | correctness",
            severity: "blocking | nit",
            path: "path/from/the/repository/root",
            line: 12,
            summary: "one line",
            body: "the finding, in Markdown",
          },
          {
            axis: "standards | spec | correctness",
            severity: "blocking | nit",
            summary: "one line",
            thread: "the url of one of your open threads, listed below",
          },
        ],
        fixed: { standards: [], spec: [], correctness: ["an earlier finding the head fixed"] },
        checked: { standards: [], spec: ["what you confirmed"], correctness: [] },
        replies: [{ thread: "the url of an open thread", reply: "why you disagree" }],
      },
      null,
      2,
    ),
    "```",
    "",
    "- `entries`: one for each finding that stands. A new finding has `axis`, `severity`, `path`, `line`, `summary` and `body`, with `line` a line of the head's version of `path`. A finding one of your open threads already holds has `axis`, `severity`, `summary` and `thread`, and nothing else. An empty array means no findings.",
    "- `severity`: `nit` for a style or naming preference, or a small wording fix, that no reader would be misled by; `blocking` for anything else, whatever its axis. The review passes only while no blocking finding is open, so never mark a finding a nit to get it through. Give an existing entry the severity its thread should have now: a different one than its thread's changes it.",
    "- `fixed` and `checked`: short notes per axis; an axis with none may be left out.",
    "- `replies`: your disagreements with a Verdict; an empty array when there are none.",
    "- Caps: 100 entries, 100 replies, 50 notes in each list, 500 characters in a summary or a note, 1000 in a path, 10000 in a body, 4000 in a reply, 256 KiB in the file, and 60000 characters for the report your summaries and notes make up. A summary or a note over 500 characters is cut short in the report, so keep each within it. Over any other cap, or with a `thread` that is not one of your open threads, nothing is published and the review fails.",
    "",
    "-----",
    "",
    "",
  ].join("\n");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasKeys = (v, keys) =>
  isObject(v) && Object.keys(v).sort().join(",") === [...keys].sort().join(",");
const isText = (v) => typeof v === "string" && v.trim() !== "";

/** Whether `entry` is a new finding or one an open thread already holds. */
function isEntry(entry) {
  if (
    !isObject(entry) ||
    !AXES.includes(entry.axis) ||
    !isText(entry.summary) ||
    !SEVERITIES.includes(entry.severity)
  ) {
    return false;
  }
  if (hasKeys(entry, ["axis", "severity", "summary", "thread"])) return isText(entry.thread);
  return (
    hasKeys(entry, ["axis", "severity", "path", "line", "summary", "body"]) &&
    isText(entry.path) &&
    !/[\0-\x1f]/.test(entry.path) &&
    Number.isSafeInteger(entry.line) &&
    entry.line > 0 &&
    isText(entry.body)
  );
}

const isNotes = (notes) =>
  isObject(notes) &&
  Object.entries(notes).every(
    ([axis, list]) => AXES.includes(axis) && Array.isArray(list) && list.every(isText),
  );

/**
 * Why `data` is no Stage result, or null when it is one. The reason is the
 * kit's own words alone: nothing of the agent's goes into it.
 * @param {Buffer} data
 * @returns {string | null}
 */
export function invalid(data) {
  if (data.length > MAX_RESULT_BYTES) {
    return `the file there is over the size cap of ${MAX_RESULT_BYTES / 1024} KiB`;
  }
  let value;
  try {
    value = JSON.parse(data.toString("utf8"));
  } catch {
    return "the file there is not JSON";
  }
  const bad = (what) => `the file there does not match the review result's schema: ${what}`;
  if (!hasKeys(value, ["entries", "fixed", "checked", "replies"])) {
    return bad("it is one object with the keys entries, fixed, checked and replies");
  }
  if (!Array.isArray(value.entries)) return bad("entries is an array");
  const at = value.entries.findIndex((entry) => !isEntry(entry));
  if (at !== -1) return bad(`entry ${at} is neither a new finding nor an existing one`);
  for (const key of ["fixed", "checked"]) {
    if (!isNotes(value[key])) return bad(`${key} holds lists of notes by axis`);
  }
  if (
    !Array.isArray(value.replies) ||
    !value.replies.every(
      (r) => hasKeys(r, ["thread", "reply"]) && isText(r.thread) && isText(r.reply),
    )
  ) {
    return bad("replies is an array of { thread, reply }");
  }
  return null;
}
