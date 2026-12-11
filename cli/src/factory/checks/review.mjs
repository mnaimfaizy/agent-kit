// The review Stage's check (spec #500, the review Stage; ADR 0035): a pure
// function from the Review report to the `factory/review` Stage check. The
// report's strict header, written by the trusted publish step and never by the
// agent, is one line:
//
//   <!-- agent-kit-review v=1 result=pass|fail head=<40 hex> blocking=<n> -->
//
// `blocking` is the count of open Findings above nit on the head; in factory
// mode the publish step counts each Ruling that does not hold there too (ADR
// 0040, ADR 0054), so the report and this check read one number. The check is
// `pending` at the start, `success` or `failure` only from a valid header for
// this head, and `error` with none. It fails while any open Finding above nit
// remains, whatever `result` says. Fixtures: scripts/fixtures/factory/review/;
// contract suite: scripts/factory-check-review.test.mjs.

import { refusalDescription } from "./refusal.mjs";
import { STAGE_CHECK_CONTEXTS } from "./stage-check.mjs";

export const REVIEW_CONTEXT = STAGE_CHECK_CONTEXTS.review;

const HEADER_LINE =
  /^<!-- agent-kit-review v=1 result=(pass|fail) head=([0-9a-f]{40}) blocking=(0|[1-9][0-9]{0,5}) -->$/;

// The optional line after the header that says declined Blocking threads are all
// that fail the review (docs/factory/review.md, "Held declined threads"): a
// marker of its own, so a reader of the header's `v=1` form is unaffected.
const HELD_LINE = /^<!-- factory:review-held v=1 count=([1-9][0-9]{0,5}) -->$/;

/**
 * The strict header of a Review report, or null. One header line, alone on its
 * line, exactly one in the report: a second one, or any other `agent-kit-review`
 * marker, makes the report unreadable.
 * With a valid held marker line (alone on its line, exactly one, its count equal
 * to `blocking`), the result also has `held`, the number of declined Blocking
 * threads that are the only blockers; without one, the key is absent.
 * @returns {{ result: "pass" | "fail", head: string, blocking: number, held?: number } | null}
 */
export function parseReviewHeader(report) {
  const lines = String(report ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const marked = lines.filter((line) => line.includes("agent-kit-review"));
  if (marked.length !== 1) return null;
  const match = HEADER_LINE.exec(marked[0]);
  if (!match) return null;
  const parsed = { result: match[1], head: match[2], blocking: Number(match[3]) };
  const held = lines.filter((line) => line.includes("factory:review-held"));
  const heldMatch = held.length === 1 ? HELD_LINE.exec(held[0]) : null;
  if (heldMatch && Number(heldMatch[1]) === parsed.blocking) parsed.held = parsed.blocking;
  return parsed;
}

const plural = (n) => `${n} open finding${n === 1 ? "" : "s"} above nit`;

/**
 * The review Stage check.
 * @param {{ started?: boolean, report?: string | null, head?: string, refused?: string }} input
 *   `started`: the Stage has just begun, no result yet. Otherwise `report` is
 *   the Review report's text (or null when the Stage left none) and `head` the
 *   commit the check is for. Unheld Rulings are in the header's `blocking`
 *   already, so nothing adds them again.
 *   `refused` (#687): the reusable's `refused` output, a value of the closed list
 *   (checks/refusal.mjs). The Stage was refused before the Launcher started for a
 *   reason only a maintainer can fix: no report exists, and the check is `error`
 *   with the fixed description naming it. A value outside the list is ignored.
 * @returns {{ context: string, state: "pending" | "success" | "failure" | "error", description: string }}
 */
export function reviewStageCheck({ started = false, report = null, head = "", refused = "" } = {}) {
  const check = (state, description) => ({ context: REVIEW_CONTEXT, state, description });
  if (started) return check("pending", "review started");
  const refusal = refusalDescription(refused);
  if (refusal) return check("error", refusal);
  const header = parseReviewHeader(report);
  if (!header) return check("error", "no valid review result");
  // A header for another commit judged something else: no result for this head.
  if (header.head !== head) return check("error", "review result is for another commit");
  if (header.blocking > 0) return check("failure", `changes requested: ${plural(header.blocking)}`);
  if (header.result === "fail") return check("failure", "changes requested");
  return check("success", "passed");
}
