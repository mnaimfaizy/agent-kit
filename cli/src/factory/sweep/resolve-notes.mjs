// What the resolve Stage's trusted publish job writes on the issue, and what the
// sweep reads back (#832), with what the sweep and the report make of a task's
// resolutions (#829). Pure. Each comment is written as the engine and tied
// to the Claim it answers by its nonce:
//
//   <!-- factory:resolved v=1 claim=<nonce> from=<sha> head=<sha> base=<sha> -->
//       the resolved head was pushed: `head` merges `base` into `from`
//   <!-- factory:resolve-failed v=1 claim=<nonce> -->
//       the run ended with nothing pushed: one failed Attempt
//   <!-- factory:decision-request v=1 kind=conflict claim=<nonce> -->
//   <!-- factory:decision-request v=1 kind=wider-paths claim=<nonce> -->
//       the run asked a person, and pushed nothing (decision/conflict.mjs, build/notes.mjs)

import { widerPathsRequestFor } from "../build/notes.mjs";
import { untrustedText } from "../checks/plan-header.mjs";
import { parseDecisionRequest } from "../decision/request.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";
import { ciFailedMarker } from "./markers.mjs";

const RESOLVED_MARKER = new RegExp(
  `^<!-- factory:resolved${VERSION_PATTERN} claim=([A-Za-z0-9._:+-]+) from=([0-9a-f]{40}) head=([0-9a-f]{40}) base=([0-9a-f]{40}) -->`,
);
const RESOLVE_FAILED_MARKER = new RegExp(
  `^<!-- factory:resolve-failed${VERSION_PATTERN} claim=([A-Za-z0-9._:+-]+) -->`,
);

export function renderResolvedNote({ claim, from, head, base, pull }) {
  return [
    `<!-- factory:resolved${VERSION_TOKEN} claim=${claim} from=${from} head=${head} base=${base} -->`,
    `The resolve Stage merged the base (\`${base.slice(0, 7)}\`) into pull request #${pull} and pushed \`${head.slice(0, 7)}\`. Review, QA and security judge that head again.`,
  ].join("\n");
}

/** The resolved notes the engine wrote, oldest first. */
export function resolvedNotes(comments, isEngine) {
  const out = [];
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const match = RESOLVED_MARKER.exec(String(comment.body ?? ""));
    if (!match) continue;
    out.push({ commentId: comment.id, claim: match[1], from: match[2], head: match[3] });
  }
  return out;
}

/**
 * A task's successful resolutions (#829), from its Claims: a resolve Claim released `done`, or
 * one that pushed a head and was released for another reason (a pause) before the sweep could
 * say `done`. One released `failed` or `expired`, or whose head failed CI, is an Attempt.
 */
export function successfulResolutions(claims, comments, isEngine) {
  const pushed = new Map(resolvedNotes(comments, isEngine).map((r) => [r.claim, r.head]));
  const brokeCI = (head) =>
    (comments ?? []).some((c) => isEngine(c.author) && c.body.includes(ciFailedMarker(head)));
  return claims.filter(
    (c) =>
      c.stage === "resolve" &&
      (c.released === "done" ||
        (pushed.has(c.claim) &&
          !["failed", "expired"].includes(c.released) &&
          !brokeCI(pushed.get(c.claim)))),
  );
}

/** The latest `resolutions` Decision Request the engine wrote, or null. */
export function resolutionsRequestOf(comments, isEngine) {
  return (
    (comments ?? []).findLast(
      (c) => isEngine(c.author) && parseDecisionRequest(c.body)?.kinds.includes("resolutions"),
    ) ?? null
  );
}

/** The note's text. `reasons` are kit words or already-cut paths. */
export function renderResolveFailure({ claim, attempt, reasons }) {
  const lines = reasons
    .slice(0, 20)
    .map((r) => `- ${untrustedText(String(r).replace(/`/g, "'"), 240)}`);
  return [
    `<!-- factory:resolve-failed${VERSION_TOKEN} claim=${claim} -->`,
    `The resolve Stage's attempt ${attempt} ended without a resolved head, so nothing was pushed. It counts as one failed Attempt.`,
    "",
    ...lines,
  ].join("\n");
}

/** Whether the engine wrote the failure note for `claim`. */
export const resolveFailed = (comments, isEngine, claim) =>
  (comments ?? []).some(
    (c) => isEngine(c.author) && RESOLVE_FAILED_MARKER.exec(String(c.body ?? ""))?.[1] === claim,
  );

/** What the engine asked for `claim`: the reason of the move to `needs-decision`, or null. */
export function resolveAsked(comments, isEngine, claim) {
  const conflict = (comments ?? []).some(
    (c) => isEngine(c.author) && parseDecisionRequest(c.body)?.claim === claim,
  );
  if (conflict) return "decision-request:conflict";
  return widerPathsRequestFor(comments, isEngine, claim) ? "wider-paths" : null;
}
