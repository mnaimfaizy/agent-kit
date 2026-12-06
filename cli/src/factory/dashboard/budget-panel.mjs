// The Factory dashboard's "Today against the Daily cap" panel (#719), pure. The numbers are
// `budgetOf()`'s own (the sweep calls the same function); nothing here sums, filters or parses a
// Claim or a release again. The one thing this file adds is the sweep's answer to "may a new
// Claim start": `admit()` in `sweep()` holds that rule inline (it also mutates the reservation),
// so the rule is restated here from the same two pieces it uses: `budgetFits()` and the
// `capFor()` that `budgetOf()` returns. The wording of a wait is the sweep's.

import { budgetFits } from "../budget/budget.mjs";
import { budgetOf } from "../sweep/sweep-core.mjs";

/** The Stages that spend tokens, in pipeline order (QA spends none, so it always fits). */
export const TOKEN_STAGES = ["plan", "build", "review", "security"];

/**
 * What the sweep would answer for a new Claim of each Stage: it starts, or why it waits.
 * @param {import("../sweep/sweep-core.mjs").Budget} budget
 */
export function answerOf(budget) {
  if (budget.blocked) {
    return {
      canStart: false,
      kind: "blocked",
      reason: `${budget.blocked}: no new Claim until it can be read`,
      stages: [],
    };
  }
  const stages = TOKEN_STAGES.map((stage) => {
    // No issue number: a new task's build holds the largest Task size's cap, as the sweep's does
    // for a plan it cannot read.
    const own = budget.capFor(stage, undefined);
    if (own === null) {
      return {
        stage,
        own,
        fits: false,
        kind: "unreadable",
        reason: `the ${stage} Stage's token cap is not readable: the task waits`,
      };
    }
    const fits = budgetFits({
      cap: budget.cap,
      spent: budget.spent,
      reserved: budget.reservedTotal,
      own,
    });
    if (fits) return { stage, own, fits, kind: "fits", reason: null };
    return budget.spent >= budget.cap
      ? {
          stage,
          own,
          fits,
          kind: "spent",
          reason: `the Daily cap (${budget.cap} tokens, ${budget.source}) is spent: no new Claim until 00:00 UTC`,
        }
      : {
          stage,
          own,
          fits,
          kind: "does-not-fit",
          reason: `the ${stage} Stage (cap ${own}) does not fit the Daily cap: ${budget.spent} spent + ${budget.reservedTotal} reserved of ${budget.cap} tokens (${budget.source}): the task waits`,
        };
  });
  const canStart = stages.some((s) => s.fits);
  return {
    canStart,
    kind: canStart ? "fits" : (stages[0]?.kind ?? "does-not-fit"),
    reason: canStart ? null : (stages.find((s) => !s.fits)?.reason ?? null),
    stages,
  };
}

/**
 * @param {{ read: object, config?: object, engines: { name: string, identity: string }[], now: number }} input
 * @returns {{ status: "none" } | { status: "ok", engines: object[] }}
 */
export function budgetPanelOf({ read, config, engines, now }) {
  const titles = new Map((read.issues ?? []).map((i) => [i.number, i.title ?? null]));
  const out = [];
  for (const engine of engines) {
    const budget = budgetOf({ read, config, engine, now });
    if (!budget) return { status: "none" };
    const reservations = [];
    for (const [issue, stages] of budget.heldBy ?? []) {
      for (const [stage, tokens] of stages) {
        if (tokens > 0)
          reservations.push({ issue, title: titles.get(issue) ?? null, stage, tokens });
      }
    }
    reservations.sort((a, b) => a.issue - b.issue || a.stage.localeCompare(b.stage));
    const readable = !budget.blocked;
    out.push({
      engine: engine.name,
      cap: Number.isFinite(budget.cap) ? budget.cap : null,
      source: budget.source ?? null,
      blocked: budget.blocked,
      // A cap or a spend that could not be read is a message, never a zero.
      spent: readable ? budget.spent : null,
      reserved: readable ? budget.reservedTotal : null,
      reservations: readable ? reservations : [],
      answer: answerOf(budget),
    });
  }
  return out.length ? { status: "ok", engines: out } : { status: "none" };
}
