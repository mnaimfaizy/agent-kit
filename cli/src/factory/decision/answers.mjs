// How the sweep reads the answer to a Decision Request. Pure: no IO.
//
// Only a reply counts, and only a reply from a write user: the engine's own
// comment (the request itself, edited or not) is never read for answers, and
// neither is a comment from anyone without write access. Replies are read in
// order after the latest request, and an `A<n>:` that is filled in replaces an
// earlier one, so a person may answer in more than one comment. An answer that
// is empty, or missing, is named, and sends the task back. An answer that is
// only the number of one of its question's options is read as that option: the
// answer's `reading`, beside the `answer` as written.

import { untrustedText } from "../checks/plan-header.mjs";
import { parseDecisionRequest } from "./request.mjs";

const ANSWER_LINE = /^A([1-9][0-9]*):[ \t]*(.*)$/;
const AFFIRMATIVE = /^(?:y|yes|approve|approved|ok|okay|accept|accepted)\b/i;
const OPTION_NUMBER = /^([1-9][0-9]*)\.?$/;

/** The most one answer holds. Past it, it is cut. */
export const ANSWER_CAP = 2000;

/**
 * The `A<n>:` answers in one reply: `Map<n, text>`, text trimmed (empty when blank).
 * An answer runs to the next `A<n>:` line; a bare code fence ends it.
 */
export function parseAnswers(body) {
  const answers = new Map();
  let current = null;
  for (const raw of String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")) {
    const match = ANSWER_LINE.exec(raw);
    if (match) {
      current = Number(match[1]);
      answers.set(current, match[2]);
    } else if (current !== null && !/^```/.test(raw)) {
      answers.set(current, `${answers.get(current)}\n${raw}`);
    } else if (/^```/.test(raw)) {
      current = null;
    }
  }
  for (const [n, text] of answers) answers.set(n, text.trim());
  return answers;
}

/** The latest request the engine wrote, with where it sits in the comments, or null. */
export function latestDecisionRequest(comments, isEngine) {
  let best = null;
  (comments ?? []).forEach((comment, index) => {
    if (!isEngine(comment.author)) return;
    const request = parseDecisionRequest(comment.body);
    if (request) best = { ...request, commentId: comment.id, index };
  });
  return best;
}

/** Whether an answer says yes, as `A1: yes` does. */
export const isAffirmative = (answer) => AFFIRMATIVE.test(String(answer ?? "").trim());

/** The option a bare number (`2`, `2.`) names, or the answer as it was written. */
export const pickedOption = (answer, options) =>
  options[Number(OPTION_NUMBER.exec(answer)?.[1]) - 1] ?? answer;

/** An answer as every reader reads it: control characters out, trimmed and cut (`untrustedText`),
 * with `reading` the option a bare number picks. The one place that says so. */
export const answerReading = (answer, options = []) => ({
  answer: untrustedText(answer, ANSWER_CAP),
  reading: untrustedText(pickedOption(answer, options), ANSWER_CAP),
});

/**
 * Where the latest request stands.
 *  - `none`      there is no request
 *  - `unknown`   write access could not be read, so no reply can be judged
 *  - `empty`     an answer is empty or missing: `empty` names each, as `A2`
 *  - `answered`  every question has an answer: `reading` is the option a bare
 *                number picked, else the `answer` itself
 * @param {Array<{ id: string|number, author: string, body: string }>} comments
 * @param {{ isEngine: (login: string) => boolean, writers: string[] | null | undefined }} who
 */
export function readAnswers(comments, { isEngine, writers }) {
  const request = latestDecisionRequest(comments, isEngine);
  if (!request) return { status: "none" };
  if (!Array.isArray(writers)) return { status: "unknown", request };
  const write = new Set(writers.map((w) => String(w).toLowerCase()));
  const given = new Map();
  for (const comment of (comments ?? []).slice(request.index + 1)) {
    if (isEngine(comment.author) || !write.has(String(comment.author).toLowerCase())) continue;
    for (const [n, text] of parseAnswers(comment.body)) if (text !== "") given.set(n, text);
  }
  const numbers = request.questions.length
    ? request.questions.map((q) => q.n)
    : [...given.keys()].sort((a, b) => a - b);
  const empty = numbers.filter((n) => !given.has(n)).map((n) => `A${n}`);
  if (empty.length || numbers.length === 0) {
    return { status: "empty", request, empty: empty.length ? empty : ["A1"] };
  }
  const answers = request.questions.map((q) => ({
    n: q.n,
    question: q.question,
    ...answerReading(given.get(q.n), q.options),
  }));
  return {
    status: "answered",
    request,
    answers,
    affirmative: request.questions.every((q) =>
      isAffirmative(pickedOption(given.get(q.n), q.options)),
    ),
  };
}

/** The answered block as the next plan Stage's brief carries it: each question, then its `A<n>:`. */
export function renderAnsweredBrief(answered) {
  return answered.answers.map((a) => `Q${a.n}: ${a.question}\nA${a.n}: ${a.reading}`).join("\n\n");
}

/** `A2`, `A1 and A2`, `A1, A2 and A3`. */
export function nameAnswers(names) {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
