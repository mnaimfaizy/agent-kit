// The Daily cap section's "typical use", pure: each Stage's per-run cap beside the median
// total of its finished runs over the report's 30 days, and per Task size for builds. The runs are
// `stageRunsOf()`'s (the report trusts a release comment exactly as here) and the median is the
// report's own `median`. A run charged at its cap for an unknown total is counted apart and never
// enters the median, so it neither inflates it nor disappears. The caps-fill-the-day warning is
// `taskCapShare`, the rule `doctor` warns with, not a second one.

import { budgetStageCap } from "../budget/budget.mjs";
import { limitKeyOf, TASK_SIZES, TOKEN_STAGES } from "../limits/limits.mjs";
import { median } from "../report/metrics.mjs";
import { taskCapShare } from "../doctor/task-caps.mjs";

/** Fewer finished runs than this answers "too few runs": a median of one or two is not typical. */
export const TYPICAL_MIN_RUNS = 3;

const share = (part, whole) => (whole > 0 ? part / whole : null);

/**
 * @param {{ runs: { stage: string, size?: string | null, tokens: number | "unknown" }[], limits?: object, dailyTokens?: number | null }} input
 *   `runs` are the finished runs of the window; a build's `size` is its plan's Task size (null: unreadable)
 * @returns {{ rows: object[], unsized: number, minRuns: number, dailyTokens: number | null, warning: object | null }}
 */
export function typicalUseOf({ runs, limits, dailyTokens }) {
  const rows = [];
  let unsized = 0;
  const rowOf = ({ stage, size, label }) => {
    const mine = runs.filter((r) => r.stage === stage && (size ? r.size === size : true));
    const known = mine.filter((r) => r.tokens !== "unknown").map((r) => r.tokens);
    const cap = budgetStageCap({ limits, stage: limitKeyOf(stage), size });
    const typical = known.length >= TYPICAL_MIN_RUNS ? median(known) : null;
    return {
      stage,
      size: size ?? null,
      label,
      cap,
      runs: known.length,
      unknown: mine.length - known.length,
      tooFew: known.length < TYPICAL_MIN_RUNS,
      typical,
      typicalShare: typical !== null && cap ? typical / cap : null,
      capShare: cap && dailyTokens ? share(cap, dailyTokens) : null,
    };
  };
  for (const stage of TOKEN_STAGES) {
    if (stage === "build") {
      for (const size of TASK_SIZES) rows.push(rowOf({ stage, size, label: `build ${size}` }));
      unsized = runs.filter((r) => r.stage === "build" && !TASK_SIZES.includes(r.size)).length;
    } else rows.push(rowOf({ stage, size: undefined, label: stage }));
  }
  const taskCaps = taskCapShare({ limits, dailyTokens });
  const mRows = ["plan", "build m", "review", "security"].map((l) =>
    rows.find((r) => r.label === l),
  );
  const oneTask = {
    tokens: taskCaps.tokens,
    typical: mRows.every((r) => r?.typical != null)
      ? mRows.reduce((n, r) => n + r.typical, 0)
      : null,
  };
  return {
    rows,
    unsized,
    minRuns: TYPICAL_MIN_RUNS,
    dailyTokens: dailyTokens ?? null,
    warning: taskCaps.warn
      ? { tokens: taskCaps.tokens, share: taskCaps.share, typical: oneTask.typical }
      : null,
  };
}
