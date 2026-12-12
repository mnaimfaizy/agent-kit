// The Factory dashboard's "Today against the Daily cap" panel (#719), pure. The numbers are
// `budgetOf()`'s own (the sweep calls the same function); nothing here sums, filters or parses a
// Claim or a release again. The one thing this file adds is the sweep's answer to "may a new
// Claim start": `admissionOf()` in `sweep-core.mjs`, the same pure function `admit()` calls, so
// the rule and the wording of a wait live there only.

import { admissionOf, budgetOf } from "../sweep/sweep-core.mjs";

/** The Stages that spend tokens, in pipeline order (QA spends none, so it always fits). */
export const TOKEN_STAGES = ["plan", "build", "review", "review-respond", "security", "resolve"];

/**
 * What the sweep would answer for a new Claim of each Stage: it starts, or why it waits. The
 * answer is `admissionOf()`'s, per Stage; the wait wording is the sweep's, not restated here.
 * @param {import("../sweep/sweep-core.mjs").Budget} budget
 */
export function answerOf(budget) {
  if (budget.blocked) {
    // A blocked budget answers the same for every Stage: any Stage borrows the verdict.
    const { kind, reason } = admissionOf(budget, "plan");
    return { canStart: false, kind, reason, stages: [] };
  }
  // No issue number: a new task's build holds the largest Task size's cap, as the sweep's does
  // for a plan it cannot read.
  const stages = TOKEN_STAGES.map((stage) => {
    const { fits, kind, own, reason } = admissionOf(budget, stage);
    return { stage, own, fits, kind, reason };
  });
  const canStart = stages.some((s) => s.fits);
  return {
    canStart,
    kind: canStart ? "fits" : stages.find((s) => !s.fits).kind,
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
