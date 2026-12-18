// The shared daily recovery cap: the Factory's reservation model over a ledger this module owns,
// so one outage cannot start model work on many pull requests past the day's budget. Pure: no IO,
// no clock, no price. Tokens only; money is estimated apart, in budget-audit.mjs, so enforcement
// cannot read a price.

import { budgetFits } from "../factory/budget/budget.mjs";

export const BUDGET_VERSION = 1;

const limitsRow = (minutes, turns, tokens) => Object.freeze({ minutes, turns, tokens });

export const RECOVERY_LIMITS = Object.freeze({
  diagnosis: limitsRow(10, 25, 250_000),
  suggestion: limitsRow(15, 50, 500_000),
  repair: limitsRow(20, 75, 1_000_000),
  bisection: limitsRow(30, 30, 500_000),
});
export const OPERATIONS = Object.freeze(Object.keys(RECOVERY_LIMITS));
export const OUTCOMES = Object.freeze(["done", "error", "cancelled", "refused"]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const wholeTokens = (v) => Number.isSafeInteger(v) && v >= 0;
const text = (v, what) => {
  if (typeof v !== "string" || v === "") throw new Error(`${what} must be a non-empty string`);
  return v;
};

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const emptyBudget = () => ({ version: BUDGET_VERSION, reservations: {} });

export function parseBudget(raw) {
  if (!isObject(raw) || raw.version !== BUDGET_VERSION || !isObject(raw.reservations))
    throw new Error("the recovery budget ledger is not a version 1 ledger");
  return raw;
}

/** What the ledger holds for one UTC day: a reservation belongs to the day it was made. */
export function usage(ledger, day) {
  let spent = 0;
  let reserved = 0;
  let unknown = 0;
  for (const r of Object.values(ledger.reservations)) {
    if (r.day !== day) continue;
    if (r.state === "reserved") reserved += r.tokens;
    else {
      spent += r.charged;
      if (r.measured === "unknown") unknown += 1;
    }
  }
  return { spent, reserved, unknown };
}

function refuse(ledger, reasons, figures) {
  return {
    ledger,
    result: {
      status: "refused",
      reason: reasons[0],
      reasons,
      ...figures,
      model: "not-started",
      monitoring: "continues",
    },
  };
}

/**
 * Reserve the operation's maximum before it starts. `cap` is the recovery cap in tokens and
 * `factory` (when the run belongs to the Factory) is `{ cap, spent, reserved }` as its sweep read
 * them: both must fit. A cap that cannot be read refuses; it never loosens. A refusal changes
 * nothing, and the caller keeps its deterministic monitoring.
 * @returns {{ ledger: object, result: object }}
 */
export function reserve(ledger, { id, operation, nowMs, cap, factory }) {
  const key = text(id, "id");
  if (!OPERATIONS.includes(operation))
    throw new Error(`operation must be one of ${OPERATIONS.join(", ")}`);
  if (!Number.isFinite(nowMs)) throw new Error("nowMs must be a number");
  const seen = ledger.reservations[key];
  if (seen) return { ledger, result: { status: "replayed", reservation: seen } };

  const day = dayOf(nowMs);
  const tokens = RECOVERY_LIMITS[operation].tokens;
  const now = usage(ledger, day);
  const figures = { day, requested: tokens, cap, ...now };
  const reasons = [];
  if (!wholeTokens(cap) || cap < 1) reasons.push("cap-unreadable");
  else if (!budgetFits({ cap, spent: now.spent, reserved: now.reserved, own: tokens }))
    reasons.push("recovery-cap-exhausted");
  if (factory !== undefined) {
    const ok =
      isObject(factory) && [factory.cap, factory.spent, factory.reserved].every(wholeTokens);
    if (!ok || factory.cap < 1) reasons.push("factory-budget-unreadable");
    else if (!budgetFits({ ...factory, own: tokens })) reasons.push("factory-budget-exhausted");
  }
  if (reasons.length) return refuse(ledger, reasons, figures);

  const reservation = { id: key, operation, day, tokens, state: "reserved" };
  return {
    ledger: { ...ledger, reservations: { ...ledger.reservations, [key]: reservation } },
    result: { status: "reserved", reservation },
  };
}

/**
 * Reconcile a reservation with what was measured. An unknown cost keeps the full reservation
 * (never a guess below it); a run that never started charges nothing; a measured overrun is
 * charged as measured and flagged. Settling twice charges once.
 */
export function settle(ledger, { id, outcome, measured, started = true }) {
  const key = text(id, "id");
  if (!OUTCOMES.includes(outcome)) throw new Error(`outcome must be one of ${OUTCOMES.join(", ")}`);
  const held = ledger.reservations[key];
  if (!held) throw new Error(`no reservation ${key}`);
  if (held.state === "settled") return { ledger, reservation: held, replay: true };
  let settled;
  if (!started) settled = { measured: 0, charged: 0 };
  else if (wholeTokens(measured))
    settled = { measured, charged: measured, ...(measured > held.tokens && { overrun: true }) };
  else settled = { measured: "unknown", charged: held.tokens };
  const reservation = { ...held, state: "settled", outcome, started, ...settled };
  return {
    ledger: { ...ledger, reservations: { ...ledger.reservations, [key]: reservation } },
    reservation,
    replay: false,
  };
}
