import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OPERATIONS,
  RECOVERY_LIMITS,
  dayOf,
  emptyBudget,
  parseBudget,
  reserve,
  settle,
  usage,
} from "../cli/src/ci-recovery/budget.mjs";

const NOON = Date.parse("2026-12-18T12:00:00Z");
const CAP = 1_000_000;
const ask = (ledger, id, operation, extra = {}) =>
  reserve(ledger, { id, operation, nowMs: NOON, cap: CAP, ...extra });

test("each operation reserves its own maximum, and no more", () => {
  for (const operation of OPERATIONS) {
    const { result } = ask(emptyBudget(), operation, operation);
    assert.equal(result.status, "reserved");
    assert.equal(result.reservation.tokens, RECOVERY_LIMITS[operation].tokens);
  }
  assert.throws(() => ask(emptyBudget(), "a", "bisect-everything"), /operation must be/);
});

test("the last capacity goes to the first reservation and the second is refused", () => {
  const first = ask(emptyBudget(), "a", "repair");
  assert.equal(first.result.status, "reserved");
  const second = ask(first.ledger, "b", "diagnosis");
  assert.equal(second.result.status, "refused");
  assert.equal(second.result.reason, "recovery-cap-exhausted");
  assert.equal(second.ledger, first.ledger);
});

test("a refusal says model work has not started and monitoring continues", () => {
  const full = ask(emptyBudget(), "a", "repair").ledger;
  const { result } = ask(full, "b", "suggestion");
  assert.deepEqual(
    [result.model, result.monitoring, result.spent, result.reserved, result.requested],
    ["not-started", "continues", 0, 1_000_000, 500_000],
  );
});

test("a reservation is replayed by id and holds capacity once", () => {
  const first = ask(emptyBudget(), "a", "diagnosis");
  const again = ask(first.ledger, "a", "diagnosis");
  assert.equal(again.result.status, "replayed");
  assert.equal(again.ledger, first.ledger);
  assert.equal(usage(again.ledger, dayOf(NOON)).reserved, 250_000);
});

test("the Factory budget must also fit, and either one can refuse", () => {
  const fits = { cap: 1_000_000, spent: 100_000, reserved: 0 };
  assert.equal(ask(emptyBudget(), "a", "diagnosis", { factory: fits }).result.status, "reserved");
  const tight = { cap: 1_000_000, spent: 800_000, reserved: 0 };
  const refused = ask(emptyBudget(), "a", "diagnosis", { factory: tight }).result;
  assert.deepEqual(refused.reasons, ["factory-budget-exhausted"]);
  const both = ask(ask(emptyBudget(), "x", "repair").ledger, "b", "suggestion", { factory: tight });
  assert.deepEqual(both.result.reasons, ["recovery-cap-exhausted", "factory-budget-exhausted"]);
});

test("a cap or Factory figure that cannot be read refuses and never loosens", () => {
  for (const cap of [undefined, "1000000", 0, -5, 1.5, Number.NaN]) {
    const { result } = ask(emptyBudget(), "a", "diagnosis", { cap });
    assert.deepEqual(result.reasons, ["cap-unreadable"], String(cap));
  }
  for (const factory of [null, { cap: 1 }, { cap: "9", spent: 0, reserved: 0 }]) {
    const { result } = ask(emptyBudget(), "a", "diagnosis", { factory });
    assert.deepEqual(result.reasons, ["factory-budget-unreadable"]);
  }
});

test("a reservation at 23:59 UTC counts that day, and the next UTC day starts empty", () => {
  const late = Date.parse("2026-12-18T23:59:59Z");
  const early = Date.parse("2026-12-19T00:00:00Z");
  const first = reserve(emptyBudget(), { id: "a", operation: "repair", nowMs: late, cap: CAP });
  assert.equal(first.result.reservation.day, "2026-12-18");
  const same = reserve(first.ledger, { id: "b", operation: "diagnosis", nowMs: late, cap: CAP });
  assert.equal(same.result.status, "refused");
  const next = reserve(first.ledger, { id: "b", operation: "repair", nowMs: early, cap: CAP });
  assert.equal(next.result.status, "reserved");
  assert.equal(next.result.reservation.day, "2026-12-19");
  assert.deepEqual(usage(next.ledger, "2026-12-18"), { spent: 0, reserved: 1_000_000, unknown: 0 });
});

test("measured usage replaces the reservation and frees the rest", () => {
  const held = ask(emptyBudget(), "a", "repair").ledger;
  const done = settle(held, { id: "a", outcome: "done", measured: 120_000 });
  assert.equal(done.reservation.charged, 120_000);
  assert.deepEqual(usage(done.ledger, dayOf(NOON)), { spent: 120_000, reserved: 0, unknown: 0 });
  assert.equal(ask(done.ledger, "b", "suggestion").result.status, "reserved");
});

test("an error with no usage keeps the full reservation as an unknown cost", () => {
  const held = ask(emptyBudget(), "a", "suggestion").ledger;
  const { reservation, ledger } = settle(held, { id: "a", outcome: "error" });
  assert.deepEqual([reservation.measured, reservation.charged], ["unknown", 500_000]);
  assert.equal(usage(ledger, dayOf(NOON)).unknown, 1);
  for (const measured of ["12", -1, 1.5, null]) {
    const again = settle(held, { id: "a", outcome: "error", measured });
    assert.equal(again.reservation.measured, "unknown", String(measured));
  }
});

test("a cancellation charges what ran, the full reservation if unmeasured, and nothing if it never started", () => {
  const held = ask(emptyBudget(), "a", "diagnosis").ledger;
  assert.equal(
    settle(held, { id: "a", outcome: "cancelled", measured: 4_000 }).reservation.charged,
    4_000,
  );
  assert.equal(settle(held, { id: "a", outcome: "cancelled" }).reservation.charged, 250_000);
  const never = settle(held, { id: "a", outcome: "cancelled", started: false });
  assert.deepEqual([never.reservation.measured, never.reservation.charged], [0, 0]);
});

test("a measured overrun is charged as measured and flagged", () => {
  const held = ask(emptyBudget(), "a", "diagnosis").ledger;
  const { reservation } = settle(held, { id: "a", outcome: "done", measured: 300_000 });
  assert.deepEqual([reservation.charged, reservation.overrun], [300_000, true]);
});

test("settling twice charges once, and an unknown reservation is an error", () => {
  const held = ask(emptyBudget(), "a", "diagnosis").ledger;
  const once = settle(held, { id: "a", outcome: "done", measured: 10 });
  const twice = settle(once.ledger, { id: "a", outcome: "error", measured: 999 });
  assert.equal(twice.replay, true);
  assert.equal(twice.ledger, once.ledger);
  assert.throws(() => settle(held, { id: "zzz", outcome: "done" }), /no reservation/);
  assert.throws(() => settle(held, { id: "a", outcome: "lost" }), /outcome must be/);
});

test("a ledger of another shape is refused", () => {
  assert.throws(() => parseBudget({ version: 2, reservations: {} }), /version 1/);
  assert.throws(() => parseBudget(null), /version 1/);
  assert.deepEqual(parseBudget(emptyBudget()), emptyBudget());
});
