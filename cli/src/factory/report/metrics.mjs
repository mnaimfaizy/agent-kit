// The six metrics (ADR 0044), over the facts of tasks that reached a terminal
// state in the window. Pure: facts in, numbers out. A rate with no tasks under
// it is `null`, never zero, so an empty tier is not read as a perfect one.
//
//   merge rate        merged / terminal
//   first-pass        exactly one build Stage run and no failed Stage check on any head / terminal
//   lead time         first evidence-backed `queued` to the merge; median and p90, in seconds
//   escalation rate   entered `needs-decision` at least once / terminal
//   revert rate       merged tasks a revert or `regression` named within 7 days / merged
//   tokens            per merged pull request, median and total, a missing total at its cap

import { DAY, REVERT_DAYS, TIERS, UNPLANNED } from "./facts.mjs";

const ratio = (n, d) => (d === 0 ? null : n / d);

/** The median: the middle value, the mean of the two middle values for an even count, rounded. */
export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/** The nearest-rank percentile: the smallest value with at least `p` of the values at or below it. */
export function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)];
}

function leadTimes(merged) {
  const seconds = [];
  let unknown = 0;
  for (const t of merged) {
    if (t.queuedAt === null || Number.isNaN(t.mergedAt) || t.mergedAt < t.queuedAt) unknown += 1;
    else seconds.push(Math.round((t.mergedAt - t.queuedAt) / 1000));
  }
  return { tasks: seconds.length, unknown, median: median(seconds), p90: percentile(seconds, 0.9) };
}

function revertOf(merged, now) {
  const reverted = merged.filter((t) => t.reverted).length;
  return {
    merged: merged.length,
    reverted,
    rate: ratio(reverted, merged.length),
    // Merged less than 7 days ago: a revert may still come.
    window_open: merged.filter((t) => now - t.mergedAt < REVERT_DAYS * DAY).length,
  };
}

/** All six for one group of terminal tasks. */
export function metricsOf(tasks, now) {
  const merged = tasks.filter((t) => t.merged);
  const tokens = merged.map((t) => t.tokens);
  const escalated = tasks.filter((t) => t.escalated).length;
  const firstPass = tasks.filter((t) => t.firstPass).length;
  return {
    terminal: tasks.length,
    merged: merged.length,
    not_merged: tasks.length - merged.length,
    merge_rate: ratio(merged.length, tasks.length),
    first_pass: { tasks: firstPass, rate: ratio(firstPass, tasks.length) },
    lead_time_seconds: leadTimes(merged),
    escalation: { tasks: escalated, rate: ratio(escalated, tasks.length) },
    revert: revertOf(merged, now),
    tokens: {
      merged_tasks: merged.length,
      median: median(tokens),
      total: tokens.reduce((a, b) => a + b, 0),
    },
  };
}

/** The total of one count (`conflicts`, `resolutions`) over a group of tasks, and how many of the tasks had one. */
function countOf(tasks, key) {
  return {
    total: tasks.reduce((n, t) => n + t[key], 0),
    tasks: tasks.filter((t) => t[key] > 0).length,
  };
}

/**
 * The whole report's numbers: every task, each Risk tier, and the merge paths.
 * @param {object[]} tasks the facts of the terminal tasks in the window
 */
export function computeMetrics(tasks, now) {
  const tiers = {};
  const conflictTiers = {};
  const resolutionTiers = {};
  for (const tier of [...TIERS, UNPLANNED]) {
    const inTier = tasks.filter((t) => t.tier === tier);
    tiers[tier] = metricsOf(inTier, now);
    conflictTiers[tier] = countOf(inTier, "conflicts");
    resolutionTiers[tier] = countOf(inTier, "resolutions");
  }
  const paths = {};
  for (const path of ["person", "gate"]) {
    const merged = tasks.filter((t) => t.merged && t.mergePath === path);
    paths[path] = {
      merged: merged.length,
      lead_time_seconds: leadTimes(merged),
      revert: revertOf(merged, now),
    };
  }
  const merged = tasks.filter((t) => t.merged);
  const runs = merged.reduce((n, t) => n + t.stageRuns, 0);
  const missing = merged.reduce((n, t) => n + t.tokensMissing, 0);
  const edited = merged.reduce((n, t) => n + t.tokensEdited, 0);
  return {
    overall: metricsOf(tasks, now),
    tiers,
    merge_paths: paths,
    token_totals: {
      stage_runs: runs,
      counted: runs - missing - edited,
      missing,
      edited,
    },
    conflicts: { ...countOf(tasks, "conflicts"), tiers: conflictTiers },
    resolutions: { ...countOf(tasks, "resolutions"), tiers: resolutionTiers },
  };
}
