// The Decision Request of a failed review that needs a person instead of another Response
// round, and how an answer to it is read. Pure: no IO. Every word is the Kit's own, and the
// request quotes no thread text: a person reads the threads on the pull request itself.

import { renderDecisionRequest } from "./request.mjs";
import { pickedOption } from "./answers.mjs";
import { stateLabel } from "../sweep/states.mjs";

/** What a person may choose, in the order the request lists them. */
export const REVIEW_RESPOND_CHOICES = Object.freeze(["re-review", "round", "rebuild"]);

export const REVIEW_RESPOND_OPTIONS = [
  "Re-review: I resolved or answered the threads. Queue the task and a new review runs on the same head.",
  "Another round: my replies on the threads are the guidance. Queue the task and the Factory runs one more Response round on this pull request.",
  "Rebuild: queue the task and the Factory plans and builds it again from `main`, as it did before Response rounds.",
];

const CHOICE_WORDS = [
  [/^re-?review\b/i, "re-review"],
  [/^(?:another\s+)?round\b/i, "round"],
  [/^rebuild\b/i, "rebuild"],
];

const WHY = {
  held: (held) =>
    `Every thread that still fails the review is a Blocking thread the Review responder declined, and a declined Blocking thread holds until a person with write access replies on it or resolves it (${held} held). No Response round started: another one would answer nothing new.`,
  "no-head": () =>
    "The last Response round pushed nothing: it ended with no new head, so the review still fails on the same head. That round counted one Attempt.",
};

/**
 * @param {{ attempt: number, plan: number, pull: number, head: string, reason: "held" | "no-head", held?: number }} input
 * @returns {string}
 */
export function renderReviewRespondRequest({ attempt, plan, pull, head, reason, held = 0 }) {
  if (!Number.isInteger(pull) || pull < 1) throw new Error("pull must be a positive integer");
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("head must be a full commit sha");
  if (!WHY[reason]) throw new Error("reason must be held or no-head");
  const evidence =
    reason === "held"
      ? `Pull request #${pull} at ${head.slice(0, 7)}. Held declined Blocking threads: ${held}. They are listed under "Held declined threads" in the latest Review report on it.`
      : `Pull request #${pull} at ${head.slice(0, 7)}. The Response round pushed nothing. The open review threads on it are the ones the review still counts.`;
  return renderDecisionRequest({
    attempt,
    plan,
    kinds: ["review-respond"],
    title: "The review still fails and the Factory needs you to say what happens next",
    intro: `${WHY[reason](held)} The task is moved to ${stateLabel("needs-decision")}. To withdraw it, remove its factory label instead of answering.`,
    questions: [
      {
        question: `How should the failed review of pull request #${pull} be answered?`,
        options: REVIEW_RESPOND_OPTIONS,
        recommendation:
          "1 if you resolved or answered the threads, 2 if you replied to them with what the round should do, and 3 only if the pull request cannot be worked on.",
        evidence,
      },
    ],
  });
}

/**
 * Which of the three options an answered `review-respond` request chose, or null when the
 * answer names none of them. An option is chosen by its number or by its first words.
 * @returns {"re-review" | "round" | "rebuild" | null}
 */
export function reviewRespondChoice(answered) {
  const answer = answered?.answers?.[0];
  if (!answer) return null;
  const text = String(pickedOption(answer.answer, REVIEW_RESPOND_OPTIONS)).trim();
  return CHOICE_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}
