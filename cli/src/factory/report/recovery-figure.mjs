import { median, percentile } from "./metrics.mjs";

export const FIGURE_STATES = Object.freeze(["known", "unknown", "estimated"]);

export const known = (value) => ({ state: "known", value });

export const unknown = (reason) => ({ state: "unknown", reason: String(reason) });

export const estimated = (value, basis) => ({ state: "estimated", value, basis: String(basis) });

/** A count out of a denominator; with nothing under it there is no rate, not a rate of zero. */
export function ratio(count, denominator) {
  return {
    state: "known",
    count,
    denominator,
    rate: denominator === 0 ? null : count / denominator,
  };
}

/** Seconds of a group of durations: how many were measured, and the middle and the slow end of them. */
export function spanOf(seconds, unmeasured) {
  return {
    state: "known",
    measured: seconds.length,
    unmeasured,
    median: median(seconds),
    p90: percentile(seconds, 0.9),
  };
}
