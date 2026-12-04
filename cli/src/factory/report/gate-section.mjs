// The shadow-to-on bar, per Risk tier, from the merge gate's own comments (spec
// #500, Merge gate specifics): at least 20 "would merge" decisions on the tier
// over at least 14 days, each merged by a person unchanged, none reverted or
// fixed within 7 days. Pure: the gate's decisions in, the bar out.
//
// A pull request carries one gate comment, edited in place, so its text is the
// gate's last word. For a tier the decisions are those pull requests whose last
// comment says "Would merge at <sha>" (the tier is in `auto_tiers`) or "Held: tier
// <t> only (would merge at <sha>)" (it is not): the second is how a tier builds its
// record while the gate is `on` for the one below it. A decision is **confirmed**
// when a person merged the pull request at that very head. One that a person
// closed, or merged at another head, is **diverged**. One still open is pending.
//
// Counting starts at the latest **trip**: a revert, or a `regression` issue, within
// 7 days of a merge the gate made. Decisions confirmed before it do not count.

import { DAY, gateDecisions, isoOf, REVERT_DAYS } from "./facts.mjs";

export const SHADOW_BAR = Object.freeze({ decisions: 20, days: 14, revert_days: REVERT_DAYS });
export const GATE_TIERS = Object.freeze(["low", "medium"]);

/** The latest trip's time, from the gate's own merges that a revert or regression named; or null. */
export function latestTrip(decisions) {
  const times = decisions
    .filter((d) => d.state === "merged" && d.mergePath === "gate" && d.revertedAt !== null)
    .map((d) => d.revertedAt);
  return times.length ? Math.max(...times) : null;
}

/** The latest trip with the pull request that caused it: `{ at, pull }`, or null. */
export function latestTripOf(decisions) {
  const at = latestTrip(decisions);
  if (at === null) return null;
  const hit = decisions.find(
    (d) => d.state === "merged" && d.mergePath === "gate" && d.revertedAt === at,
  );
  return { at, pull: hit?.pull ?? null };
}

/** The tier a decision is a record for: its tier-only hold's tier, else the comment's own. */
const tierOf = (d) => d.gate?.tierOnly ?? d.gate?.tier ?? null;

const isDecision = (d) => d.gate && ["would-merge", "tier-only-hold"].includes(d.gate.kind);

/**
 * @param {object[]} decisions from `gateDecisions`, for every task in the window
 * @param {{ now: number, bar?: typeof SHADOW_BAR, tripAt?: number | null }} input
 *   `tripAt` is a trip the gate remembers on the control issue: counting starts at the later of it and the
 *   evidence's own latest trip, so a trip older than the window still resets the bar.
 */
export function gateSection(decisions, { now, bar = SHADOW_BAR, tripAt = null }) {
  const seen = latestTrip(decisions);
  const trip = seen === null ? tripAt : tripAt === null ? seen : Math.max(seen, tripAt);
  const tiers = {};
  for (const tier of GATE_TIERS) {
    const mine = decisions.filter((d) => isDecision(d) && tierOf(d) === tier);
    const since = (d) => trip === null || (d.mergedAt ?? Number.POSITIVE_INFINITY) > trip;
    const confirmed = [];
    let diverged = 0;
    let pending = 0;
    let reverted = 0;
    for (const d of mine) {
      if (d.state === "open") pending += 1;
      else if (d.state === "merged" && d.mergePath === "gate") continue;
      else if (d.state === "merged" && d.head === d.gate.head) {
        if (!since(d)) continue;
        confirmed.push(d);
        if (d.revertedAt !== null) reverted += 1;
      } else if (since({ mergedAt: d.mergedAt ?? now })) diverged += 1;
    }
    const times = confirmed.map((d) => d.mergedAt).sort((a, b) => a - b);
    const days = times.length ? (times.at(-1) - times[0]) / DAY : 0;
    const checks = [
      {
        name: `at least ${bar.decisions} decisions`,
        value: confirmed.length,
        met: confirmed.length >= bar.decisions,
      },
      { name: `over at least ${bar.days} days`, value: Math.floor(days), met: days >= bar.days },
      { name: "each merged by a person unchanged", value: diverged, met: diverged === 0 },
      {
        name: `none reverted or fixed within ${bar.revert_days} days`,
        value: reverted,
        met: reverted === 0,
      },
    ];
    tiers[tier] = {
      would_merge: mine.filter((d) => d.gate.kind === "would-merge").length,
      tier_only_holds: mine.filter((d) => d.gate.kind === "tier-only-hold").length,
      confirmed: confirmed.length,
      pending,
      diverged,
      reverted,
      days: Math.floor(days),
      met: checks.every((c) => c.met),
      checks,
    };
  }
  return {
    bar: { ...bar },
    latest_trip: trip === null ? null : isoOf(trip),
    tiers,
  };
}

/**
 * The gate section for the tasks the report reads: the one function `factory report --gate` and the merge
 * gate's trip both call (ADR 0041). `issues` are the tracker's closed Factory issues; the terminal ones in the
 * window are judged, as the report judges them.
 * @param {object[]} issues
 * @param {{ isEngine: (login: string) => boolean }} ctx
 * @param {{ now: number, days: number, tripAt?: number | null }} options
 */
export function shadowBarOf(issues, ctx, { now, days, tripAt = null }) {
  const since = now - days * DAY;
  const terminal = issues.filter((i) => {
    const closed = Date.parse(i.closedAt);
    return i.state === "CLOSED" && closed >= since && closed <= now;
  });
  const decisions = terminal.flatMap((i) => gateDecisions(i, ctx));
  return { section: gateSection(decisions, { now, tripAt }), trip: latestTripOf(decisions) };
}
