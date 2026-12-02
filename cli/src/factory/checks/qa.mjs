// The QA Stage's check (spec #500, the QA Stage; ADR 0035, ADR 0033): a pure
// function from the QA Report comment to the `factory/qa` Stage check. The
// comment is the one `manual-qa` posts, its first line the marker and its next
// line the strict header, one of two fixed forms:
//
//   QA Report: result=passed|failed; commit=<sha>; left-for-person=<n>; deferred=<n>
//   QA Report: no manual QA needed; commit=<sha>
//
// The check is `pending` at the start, `success` or `failure` only from a valid
// header whose commit is the head, and `error` with none. Items left for a
// person are not a failure: the status is `success`, `passed; held <n>`, so the
// gate reads the held count from the status alone. Deferred items never hold.
// This reads the same two forms as `.claude/skills/manual-qa/report.mjs`
// (`parseHeader`), but not its optional `**Stale:**` line: a report `qa-plan`
// marked stale after a plan revision is no result for the head, so it is an
// `error` here (the safe side). A test holds the two readers to each other, so the
// bundle needs no skill. Fixtures: scripts/fixtures/factory/qa/; contract
// suite: scripts/factory-check-qa.test.mjs.

import { STAGE_CHECK_CONTEXTS } from "./stage-check.mjs";

export const QA_CONTEXT = STAGE_CHECK_CONTEXTS.qa;
/** The first line of the one PR comment that carries a QA Report. */
export const QA_REPORT_MARKER = "<!-- qa-report -->";

const COUNT = "(0|[1-9][0-9]{0,5})";
// Like manual-qa's reader, a header may name a SHA-256 commit; the Stage check
// itself writes only to a 40-hex head (STAGE_SHA), so such a header is never equal to it.
const HEAD_HEX = "[0-9a-f]{40}(?:[0-9a-f]{24})?";
const RESULT_LINE = new RegExp(
  `^QA Report: result=(passed|failed); commit=(${HEAD_HEX}); left-for-person=${COUNT}; deferred=${COUNT}$`,
);
const NONE_LINE = new RegExp(`^QA Report: no manual QA needed; commit=(${HEAD_HEX})$`);

/**
 * The strict header of a QA Report comment, or null. The marker is the first
 * line, the header the first line after it that is not blank, and it is the
 * only line of the comment that starts `QA Report:`: a second one makes the
 * comment unreadable.
 * @returns {{ kind: "result", result: "passed" | "failed", commit: string, leftForPerson: number, deferred: number } | { kind: "none-needed", commit: string } | null}
 */
export function parseQaHeader(report) {
  const lines = String(report ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  if (lines[0]?.trim() !== QA_REPORT_MARKER) return null;
  const at = lines.findIndex((line, n) => n > 0 && line.trim() !== "");
  if (at === -1) return null;
  if (lines.filter((line) => line.startsWith("QA Report:")).length !== 1) return null;
  const result = RESULT_LINE.exec(lines[at]);
  if (result) {
    return {
      kind: "result",
      result: /** @type {"passed" | "failed"} */ (result[1]),
      commit: result[2],
      leftForPerson: Number(result[3]),
      deferred: Number(result[4]),
    };
  }
  const none = NONE_LINE.exec(lines[at]);
  return none ? { kind: "none-needed", commit: none[1] } : null;
}

/**
 * The QA Stage check.
 * @param {{ started?: boolean, report?: string | null, head?: string }} input
 *   `started`: the Stage has just begun, no result yet. Otherwise `report` is
 *   the QA Report comment's text (or null when the Stage left none) and `head`
 *   the commit the check is for.
 * @returns {{ context: string, state: "pending" | "success" | "failure" | "error", description: string }}
 */
export function qaStageCheck({ started = false, report = null, head = "" } = {}) {
  const check = (state, description) => ({ context: QA_CONTEXT, state, description });
  if (started) return check("pending", "qa started");
  const header = parseQaHeader(report);
  if (!header) return check("error", "no valid qa result");
  // A header for another commit judged something else: no result for this head.
  if (header.commit !== head) return check("error", "qa result is for another commit");
  if (header.kind === "none-needed") return check("success", "passed");
  if (header.result === "failed") return check("failure", "failed");
  return check(
    "success",
    header.leftForPerson > 0 ? `passed; held ${header.leftForPerson}` : "passed",
  );
}
