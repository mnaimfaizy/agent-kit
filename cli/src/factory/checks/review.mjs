// The review Stage's check (spec #500, the review Stage; ADR 0035): a pure
// function from the Review report to the `factory/review` Stage check. The
// report's strict header, written by the trusted publish step and never by the
// agent, is one line:
//
//   <!-- agent-kit-review v=1 result=pass|fail head=<40 hex> blocking=<n> -->
//
// `blocking` is the count of open Findings above nit on the head. The check is
// `pending` at the start, `success` or `failure` only from a valid header for
// this head, and `error` with none. It fails while any open Finding above nit
// remains, whatever `result` says. Fixtures: scripts/fixtures/factory/review/;
// contract suite: scripts/factory-check-review.test.mjs.

import { rulingFindings } from "../outbox/rulings.mjs";
import { refusalDescription } from "./refusal.mjs";
import { STAGE_CHECK_CONTEXTS } from "./stage-check.mjs";

export const REVIEW_CONTEXT = STAGE_CHECK_CONTEXTS.review;

const HEADER_LINE =
  /^<!-- agent-kit-review v=1 result=(pass|fail) head=([0-9a-f]{40}) blocking=(0|[1-9][0-9]{0,5}) -->$/;

/**
 * The strict header of a Review report, or null. One header line, alone on its
 * line, exactly one in the report: a second one, or any other `agent-kit-review`
 * marker, makes the report unreadable.
 * @returns {{ result: "pass" | "fail", head: string, blocking: number } | null}
 */
export function parseReviewHeader(report) {
  const lines = String(report ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const marked = lines.filter((line) => line.includes("agent-kit-review"));
  if (marked.length !== 1) return null;
  const match = HEADER_LINE.exec(marked[0]);
  if (!match) return null;
  return { result: match[1], head: match[2], blocking: Number(match[3]) };
}

const plural = (n) => `${n} open finding${n === 1 ? "" : "s"} above nit`;

/**
 * The review Stage check.
 * @param {{ started?: boolean, report?: string | null, head?: string, unheld?: number }} input
 *   `started`: the Stage has just begun, no result yet. Otherwise `report` is
 *   the Review report's text (or null when the Stage left none) and `head` the
 *   commit the check is for. `unheld` (factory mode, ADR 0040): the Rulings in
 *   the pull request's trusted block that do not hold against the evidence they
 *   cite (`unheldRulings`); each is a Finding above nit, so any fails the check.
 *   `refused` (#687): the reusable's `refused` output, a value of the closed list
 *   (checks/refusal.mjs). The Stage was refused before the Launcher started for a
 *   reason only a maintainer can fix: no report exists, and the check is `error`
 *   with the fixed description naming it. A value outside the list is ignored.
 * @returns {{ context: string, state: "pending" | "success" | "failure" | "error", description: string }}
 */
export function reviewStageCheck({
  started = false,
  report = null,
  head = "",
  unheld = 0,
  refused = "",
} = {}) {
  const check = (state, description) => ({ context: REVIEW_CONTEXT, state, description });
  if (started) return check("pending", "review started");
  const refusal = refusalDescription(refused);
  if (refusal) return check("error", refusal);
  const header = parseReviewHeader(report);
  if (!header) return check("error", "no valid review result");
  // A header for another commit judged something else: no result for this head.
  if (header.head !== head) return check("error", "review result is for another commit");
  const open = header.blocking + (Number.isInteger(unheld) && unheld > 0 ? unheld : 0);
  if (open > 0) return check("failure", `changes requested: ${plural(open)}`);
  if (header.result === "fail") return check("failure", "changes requested");
  return check("success", "passed");
}

/**
 * The Rulings a pull request body carries in its trusted block that do not hold
 * against the evidence they cite: the count the review Stage adds to `blocking`.
 * A Ruling is unheld once, however many of its pieces of evidence fail.
 * @param {string} prBody
 * @param {string} repo `owner/name`
 */
export function unheldRulings(prBody, repo) {
  return new Set(rulingFindings(prBody, { repo }).map((f) => f.id)).size;
}
