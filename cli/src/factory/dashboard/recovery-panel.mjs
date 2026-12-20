// The Factory dashboard's "CI recovery" panel: the repair notes and holds of the open tasks, and the
// recovery records the shell supplied. It adds the panel only where there is something to show, so a
// repository with no CI recovery sees the dashboard it always had. Read only.

import { unknown } from "../report/recovery-figure.mjs";
import { recoveryFactsOf } from "../report/recovery-facts.mjs";
import { recoveryRowsOf } from "../report/recovery-render.mjs";

/**
 * @param {{ open: object[] | null, openProblem?: string | null, isTrusted: (login: string) => boolean, now: number, escalateAfterHours: number | null, records: object | null }} input
 * @returns {{ recovery: { tracker: object, records: object, rows: object[], categories: object[] } } | {}} the key to spread into `panels`
 */
export function recoveryPanelOf({
  open,
  openProblem = null,
  isTrusted,
  now,
  escalateAfterHours,
  records,
}) {
  const tracker = recoveryFactsOf({
    issues: [],
    open,
    openProblem,
    isTrusted,
    now,
    escalateAfterHours,
    force: records !== null,
  });
  if (!tracker) return {};
  const section = { tracker, records: records ?? unknown("no CI recovery records were provided") };
  return { recovery: { ...section, ...recoveryRowsOf(section) } };
}
