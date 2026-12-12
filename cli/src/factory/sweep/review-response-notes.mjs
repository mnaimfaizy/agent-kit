// What the review-respond Stage's trusted settle job writes on the task's issue before it
// pushes, and what the sweep reads back. Pure.
//
//   <!-- factory:review-response v=1 head=<sha> next=<sha> -->
//       a round pushed `next` on top of the head `head` that failed review

import { parseReleaseComment } from "../claims/release.mjs";
import { VERSION_PATTERN } from "./marker-version.mjs";

/** The Stage's name, as its Claims and its Caller (`factory-review-respond.yml`) carry it. */
export const REVIEW_RESPOND_STAGE = "review-respond";

const RESPONSE_NOTE = new RegExp(
  `^<!-- factory:review-response${VERSION_PATTERN} head=([0-9a-f]{40}) next=([0-9a-f]{40}) -->`,
);

/** Whether the engine runs the review-respond Stage: an engine with no Stage list runs every Stage. */
export function runsReviewRespond(engine) {
  return !Array.isArray(engine.stages) || engine.stages.includes(REVIEW_RESPOND_STAGE);
}

/** The response notes the engine wrote, oldest first. */
export function reviewResponseNotes(comments, isEngine) {
  const out = [];
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const match = RESPONSE_NOTE.exec(String(comment.body ?? ""));
    if (match) out.push({ commentId: Number(comment.id), head: match[1], next: match[2] });
  }
  return out;
}

/** The key of a Stage's row in the factory config's `limits`: `review-respond` is `review_respond`. */
export const limitKeyOf = (stage) => stage.replaceAll("-", "_");

/**
 * How a round's run ended, from the engine's release comment for its Claim: `error` for a run
 * that ended in error (the first is free), `failed` for one that failed or was stopped by a
 * limit, null while there is none. A `done` release is no failure: the head says what it did.
 */
export function reviewRespondOutcome(comments, isEngine, claim) {
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const release = parseReleaseComment(comment.body);
    if (release?.stage !== REVIEW_RESPOND_STAGE || release.claim !== claim) continue;
    if (release.outcome === "done") continue;
    return release.outcome === "error" ? "error" : "failed";
  }
  return null;
}
