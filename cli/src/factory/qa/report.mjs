// The one renderer of the QA Report the engine posts (ADR 0048): a verdict from
// decide.mjs to the comment text. Its header is exactly one of the two forms
// `checks/qa.mjs` (`parseQaHeader`) and `.claude/skills/manual-qa/report.mjs`
// (`parseHeader`, `parseSummary`) read, and a test holds it to both:
//
//   QA Report: no manual QA needed; commit=<head>
//   QA Report: result=passed; commit=<head>; left-for-person=1; deferred=0
//
// It writes no other result: never `failed`, and `passed` only with the one held
// item that asks a person, so a header never says QA ran when it did not. Pure.

import { untrustedText } from "../checks/plan-header.mjs";
import { QA_REPORT_MARKER } from "../checks/qa.mjs";
import { QA_PLACE } from "./decide.mjs";

const QA_ITEM_CAP = 700;

/**
 * @param {{ head: string, verdict: { kind: "none-needed" } | { kind: "held", text: string } }} input
 *   `head` is the full commit the report is for.
 * @returns {string} the comment body, the marker on its first line
 */
export function renderQaReport({ head, verdict }) {
  if (verdict.kind === "none-needed") {
    return [
      QA_REPORT_MARKER,
      `QA Report: no manual QA needed; commit=${head}`,
      "",
      "## QA Report",
      "",
      "No agent ran QA. The plan says no QA is needed and the factory config's path rule finds no app path in this pull request's diff, so there is nothing to run.",
      "",
    ].join("\n");
  }
  // One line, no mention, no marker: the plan's words cannot add a header or a second item.
  const text = untrustedText(String(verdict.text).replace(/\s+/g, " "), QA_ITEM_CAP);
  return [
    QA_REPORT_MARKER,
    `QA Report: result=passed; commit=${head}; left-for-person=1; deferred=0`,
    "",
    "## QA Report",
    "",
    "No agent ran QA on this commit and none was run here. `passed` means no QA failed, not that QA ran: a person must review before this merges.",
    "",
    "### Left for a person",
    "",
    `- [${QA_PLACE}] Review, for a person: ${text}`,
    "",
  ].join("\n");
}
