// Rebuilding the board from a Reporting destination alone: table B for each
// finding of a report. It is dormant: no mode runs it, and it has met only a
// fake API. The rules are in docs/design/response-records.md.

import { KEBAB, isObject } from "./response-records.mjs";

export const key = (o) => `${o.delivery}:${o.finding}`;

/** The occurrence keys a board holds, or a TypeError that names no value. */
export function boardKeys(board) {
  if (board === null) return new Set();
  if (!isObject(board) || board.version !== 1 || !Array.isArray(board.rows)) {
    throw new TypeError("the board is not one the rebuild gave");
  }
  const keys = new Set();
  for (const row of board.rows) {
    if (!isObject(row) || !Array.isArray(row.occurrences)) {
      throw new TypeError("the board is not one the rebuild gave");
    }
    for (const o of row.occurrences) keys.add(key(o));
  }
  return keys;
}

/**
 * Table B for each finding of each report, reports in time order. `closedAt`
 * answers whether an applied close of a concept is at or before a time, so
 * rows B5 and B6 can be told apart; rows B1 to B4 do not depend on it.
 * @param {object[]} reports the reports table A gave
 * @param {Set<string>} onBoard the occurrence keys the board holds
 * @param {(concept: string, time: number) => boolean} [closedAt]
 * @returns {{ findings: object[], occurrences: object[] }}
 */
export function tableB(reports, onBoard, closedAt = () => false) {
  const findings = [];
  const occurrences = [];
  const rows = new Set();
  const taken = new Set();
  for (const report of reports) {
    const counts = new Map();
    for (const f of report.findings) counts.set(f.concept, (counts.get(f.concept) ?? 0) + 1);
    for (const f of report.findings) {
      const at = { issue: report.number, finding: f.finding };
      const occurrence = { delivery: report.delivery, finding: f.finding };
      const k = key(occurrence);
      if (!KEBAB.test(f.concept) || f.concept.length > 200) {
        findings.push({ ...at, result: "unmatched", rule: "B1", raised: true });
        continue;
      }
      if (counts.get(f.concept) > 1) {
        findings.push({ ...at, result: "ambiguous", rule: "B2", raised: true });
        continue;
      }
      if (taken.has(k)) {
        findings.push({ ...at, result: "replay", rule: "B3", raised: false });
        continue;
      }
      taken.add(k);
      let rule;
      if (!rows.has(f.concept)) rule = "B4";
      else rule = closedAt(f.concept, report.created) ? "B6" : "B5";
      rows.add(f.concept);
      const result = { B4: "untriaged", B5: "recurrence", B6: "recurrence-after-close" }[rule];
      findings.push({
        ...at,
        result: onBoard.has(k) ? "replay" : result,
        rule: onBoard.has(k) ? "B3" : rule,
        raised: rule === "B6",
      });
      occurrences.push({
        concept: f.concept,
        ...occurrence,
        issue: report.number,
        time: report.created,
        rule,
      });
    }
  }
  return { findings, occurrences };
}
