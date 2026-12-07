// The feed of recent pauses, refusals and escalations (#720, part of #705), pure: the tracker
// read the sweep and the dashboard already hold in, a newest-first list out. It reads no
// tracker, no clock and writes nothing; `now` is an input. Every marker is read with the parser
// that already reads it, and only comments written by an engine identity count (anyone can type
// a marker); a comment edited by anyone else counts for nothing. A pause with no time in the
// read has `at: null`: it is kept (it is still paused), shown last, and never ages out. This file is not imported by the
// sweep, so the Kit-owned bundle does not carry it.
//
// The kinds, and where each comes from:
//   paused            an issue holding `factory:paused` (the label is a fact, not a marker: it is
//                     listed whoever added it), with the refusal the engine's release comment
//                     names (`parseReleaseComment`), if any
//   released-paused   a Claim comment edited to `released=paused` (`parseClaim`)
//   refused           a release comment with a `Refused:` line (`parseReleaseComment`)
//   stopped           a release comment whose outcome is `stopped:<limit>` (`parseReleaseComment`)
//   decision-request  the newest Decision Request on a task in `factory:needs-decision`
//                     (`parseDecisionRequest`); the build Stage's wider-paths request is not listed
//   budget-notice     a Daily cap notice on the control issue (`parseBudgetNotice`)
//   gate-trip         a gate trip on the control issue, while it says `tripped` (`parseTripComment`)
//
// The time of a Claim or a release is its comment's `createdAt` (the tracker read does not carry
// when a Claim was edited). The bound: only items from the last FEED_WINDOW_DAYS days, and at
// most FEED_MAX_ITEMS of them, the newest.

import { parseBudgetNotice } from "../budget/budget.mjs";
import { parseReleaseComment } from "../claims/release.mjs";
import { parseDecisionRequest } from "../decision/request.mjs";
import { parseTripComment } from "../gate/trip.mjs";
import { parseClaim } from "./markers.mjs";
import { PAUSED_LABEL, stateLabel } from "./states.mjs";

/** Items older than this many days are not in the feed. */
export const FEED_WINDOW_DAYS = 7;
/** The most items the feed holds (the newest). */
export const FEED_MAX_ITEMS = 50;

/** Every kind of item the feed holds, in the order the docs list them. */
export const FEED_KINDS = [
  "paused",
  "released-paused",
  "refused",
  "stopped",
  "decision-request",
  "budget-notice",
  "gate-trip",
];

/**
 * @typedef {{
 *   kind: "paused" | "released-paused" | "refused" | "stopped" | "decision-request" | "budget-notice" | "gate-trip",
 *   at: string | null, issue: number, reason: string, url: string,
 * }} FeedItem  `at` is an ISO time (null only for a pause whose label time is not in the read)
 */

const bare = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/**
 * @param {{
 *   read: { issues?: object[], control?: { number: number, comments: object[] } | null },
 *   identities: string[], repo: string, now: number,
 * }} input  `identities` are the engine logins whose markers count
 * @returns {FeedItem[]} newest first, at most FEED_MAX_ITEMS, none older than FEED_WINDOW_DAYS
 */
export function feedOf({ read, identities, repo, now }) {
  const logins = identities.filter(Boolean).map(bare);
  const isEngine = (login) => logins.includes(bare(login));
  const trusted = (comment) =>
    isEngine(comment.author) && (!comment.editor || isEngine(comment.editor));
  const issueUrl = (n) => `https://github.com/${repo}/issues/${n}`;
  const items = [];
  const add = (kind, issue, comment, reason, at = comment?.createdAt) =>
    items.push({
      kind,
      at: at ?? null,
      issue,
      reason,
      url: comment?.id == null ? issueUrl(issue) : `${issueUrl(issue)}#issuecomment-${comment.id}`,
    });

  for (const issue of read.issues ?? []) {
    const comments = issue.comments ?? [];
    let refusal = null;
    for (const comment of comments) {
      if (!trusted(comment)) continue;
      const claim = parseClaim(comment.body);
      if (claim?.released === "paused") {
        add(
          "released-paused",
          issue.number,
          comment,
          `${claim.stage} Stage, Attempt ${claim.attempt}: Claim released paused`,
        );
      }
      const rel = parseReleaseComment(comment.body);
      if (!rel) continue;
      if (rel.refused) {
        refusal = rel.refused;
        add("refused", issue.number, comment, `${rel.stage} Stage refused: ${rel.refused}`);
      } else if (rel.outcome.startsWith("stopped:")) {
        add(
          "stopped",
          issue.number,
          comment,
          `${rel.stage} Stage, Attempt ${rel.attempt}: ${rel.outcome}`,
        );
      }
    }
    const labels = issue.labels ?? [];
    if (labels.includes(PAUSED_LABEL)) {
      const labeled = (issue.timeline ?? []).filter(
        (e) => e.kind === "labeled" && e.label === PAUSED_LABEL,
      );
      const at = labeled.at(-1)?.at ?? null;
      add(
        "paused",
        issue.number,
        null,
        refusal ? `${PAUSED_LABEL}, refused: ${refusal}` : `${PAUSED_LABEL}: the task is frozen`,
        at,
      );
    }
    if (labels.includes(stateLabel("needs-decision"))) {
      const request = comments.filter((c) => trusted(c) && parseDecisionRequest(c.body)).at(-1);
      if (request) {
        const parsed = parseDecisionRequest(request.body);
        const first = parsed.questions[0]?.question;
        add(
          "decision-request",
          issue.number,
          request,
          first
            ? `Decision Request: ${first}`
            : `Decision Request (${parsed.kinds.join(", ") || "attempt " + parsed.attempt})`,
        );
      }
    }
  }

  // The control issue's own markers.
  const control = read.control;
  for (const comment of control?.comments ?? []) {
    if (!trusted(comment)) continue;
    const notice = parseBudgetNotice(comment.body);
    if (notice) {
      add(
        "budget-notice",
        control.number,
        comment,
        `Daily cap notice: ${notice.threshold}% of the cap on ${notice.day}`,
      );
    }
    // Only `tripped` is listed: a person clears a trip by editing it, and then it is not a trip.
    const trip = parseTripComment(comment.body);
    if (trip?.state === "tripped") {
      add("gate-trip", control.number, comment, `the merge gate tripped at ${trip.atIso}`);
    }
  }

  const since = now - FEED_WINDOW_DAYS * 86_400_000;
  const time = (item) => (item.at ? Date.parse(item.at) : Number.NEGATIVE_INFINITY);
  return items
    .filter((item) => !item.at || Date.parse(item.at) >= since)
    .sort((a, b) => time(b) - time(a) || b.issue - a.issue)
    .slice(0, FEED_MAX_ITEMS);
}
