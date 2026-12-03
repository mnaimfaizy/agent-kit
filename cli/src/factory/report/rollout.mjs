// The Rollout phases (spec #500, Rollout phases) as documented sets of config
// values, which phase the effective config matches, and whether the next phase's
// bar is met. Pure. A phase is never a config key: it is read off these values.
//
//   Phase | Kill switch | plan_approval | merge.mode | auto_tiers
//   0     | off         | low           | shadow     | [low]
//   1     | on          | low           | shadow     | [low]
//   2     | on          | high          | shadow     | [low]
//   3     | on          | high          | on         | [low]
//   4     | on          | high          | on         | [low, medium]
//
// The Daily cap is the Consumer's choice in every phase, so it is not compared.

import { DAY } from "./facts.mjs";

export const PHASES = Object.freeze([
  { phase: 0, name: "Installed", kill: "false", plan: "low", mode: "shadow", tiers: ["low"] },
  { phase: 1, name: "Staged", kill: "true", plan: "low", mode: "shadow", tiers: ["low"] },
  {
    phase: 2,
    name: "Unsupervised plans",
    kill: "true",
    plan: "high",
    mode: "shadow",
    tiers: ["low"],
  },
  { phase: 3, name: "Auto-merge low", kill: "true", plan: "high", mode: "on", tiers: ["low"] },
  {
    phase: 4,
    name: "Auto-merge medium",
    kill: "true",
    plan: "high",
    mode: "on",
    tiers: ["low", "medium"],
  },
]);

/** The 1 to 2 bar's defaults; a Consumer may tighten them. */
export const STAGED_BAR = Object.freeze({
  terminal: 10,
  days: 7,
  merge_rate: 0.7,
  first_pass: 0.5,
  escalation: 0.3,
});

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * @param {{ killSwitch: "true" | "false" | null, planApproval: string, mergeMode: string, autoTiers: string[] }} effective
 *   `killSwitch` is null when the variable could not be read.
 * @returns {{ phase: number | null, candidates: number[], name: string | null }}
 */
export function matchPhase(effective) {
  const matches = PHASES.filter(
    (p) =>
      p.plan === effective.planApproval &&
      p.mode === effective.mergeMode &&
      sameSet(p.tiers, effective.autoTiers) &&
      (effective.killSwitch === null || p.kill === effective.killSwitch),
  );
  const candidates = matches.map((p) => p.phase);
  if (candidates.length === 1) return { phase: candidates[0], candidates, name: matches[0].name };
  return { phase: null, candidates, name: null };
}

const check = (name, value, met, want) => ({ name, value, met, want });

/** 1 to 2: over `low` and `medium` terminal tasks. */
function stagedBar(tasks, bar = STAGED_BAR) {
  const mine = tasks.filter((t) => ["low", "medium"].includes(t.tier));
  const n = mine.length;
  const merged = mine.filter((t) => t.merged);
  const rate = (k) => (n === 0 ? null : k / n);
  const mergeRate = rate(merged.length);
  const firstPass = rate(mine.filter((t) => t.firstPass).length);
  const escalation = rate(mine.filter((t) => t.escalated).length);
  const reverted = merged.filter((t) => t.reverted).length;
  const starts = mine.map((t) => t.queuedAt).filter((t) => t !== null);
  const days =
    starts.length === 0
      ? 0
      : (Math.max(...mine.map((t) => t.closedAt)) - Math.min(...starts)) / DAY;
  return [
    check("terminal tasks", n, n >= bar.terminal, `at least ${bar.terminal}`),
    check("days covered", Math.floor(days), days >= bar.days, `at least ${bar.days}`),
    check(
      "merge rate",
      mergeRate,
      mergeRate !== null && mergeRate >= bar.merge_rate,
      `at least ${bar.merge_rate}`,
    ),
    check(
      "first-pass success",
      firstPass,
      firstPass !== null && firstPass >= bar.first_pass,
      `at least ${bar.first_pass}`,
    ),
    check(
      "escalation rate",
      escalation,
      escalation !== null && escalation <= bar.escalation,
      `at most ${bar.escalation}`,
    ),
    check(
      "revert rate",
      merged.length ? reverted / merged.length : null,
      // With nothing merged there is no revert rate to call 0.
      merged.length > 0 && reverted === 0,
      "0",
    ),
  ];
}

/** 2 to 3 and 3 to 4: the shadow bar on a tier, and that tier's revert rate of 0. */
function shadowBar(gate, tier, tasks) {
  const g = gate.tiers[tier];
  const merged = tasks.filter((t) => t.merged && t.tier === tier);
  const reverted = merged.filter((t) => t.reverted).length;
  return [
    ...g.checks.map((c) => check(`${tier}: ${c.name}`, c.value, c.met, "")),
    check(
      `${tier}: revert rate`,
      merged.length ? reverted / merged.length : null,
      merged.length > 0 && reverted === 0,
      "0",
    ),
  ];
}

/**
 * Which phase the config matches and whether the next bar is met.
 * @param {{ effective: object, tasks: object[], gate: object }} input
 */
export function rolloutOf({ effective, tasks, gate }) {
  const match = matchPhase(effective);
  const out = { phase: match.phase, name: match.name, candidates: match.candidates, effective };
  if (match.phase === null) return { ...out, next: null };
  const to = match.phase + 1;
  const tier = to === 3 ? "low" : "medium";
  if (match.phase === 0) {
    return {
      ...out,
      next: { phase: 1, bar: "none: the owner turns the Kill switch on", met: null, checks: [] },
    };
  }
  if (match.phase === 4) return { ...out, next: null };
  const checks = match.phase === 1 ? stagedBar(tasks) : shadowBar(gate, tier, tasks);
  const text =
    match.phase === 1
      ? "10 terminal tasks over 7 days on low and medium; merge rate 70%, first-pass 50%, escalation 30%, revert 0"
      : `the shadow bar on ${tier}, and a ${tier} revert rate of 0`;
  return { ...out, next: { phase: to, bar: text, met: checks.every((c) => c.met), checks } };
}
