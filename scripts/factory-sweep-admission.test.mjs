// `admissionOf()` (#705, #716, #719): the one rule for "may a new Claim start" under the Daily
// cap, called directly. The sweep's `admit()` and the Factory dashboard's Daily cap panel both
// call it; the wait wording is pinned here once.
import assert from "node:assert/strict";
import { test } from "node:test";

import { admissionOf } from "../cli/src/factory/sweep/sweep-core.mjs";

/** A Budget by hand: what `budgetOf()` returns, with `held` tokens held by issue 7. */
const budgetWith = ({ cap = 1000, spent = 0, held = 0, others = 0, caps = {}, ...rest } = {}) => ({
  cap,
  source: "budget.daily_tokens",
  notify: [],
  blocked: null,
  spent,
  reservedBy: new Map(held ? [[7, held]] : []),
  reservedTotal: held + others,
  heldBy: new Map(held ? [[7, new Map([["build", held]])]] : []),
  capFor: (stage) => (stage in caps ? caps[stage] : 100),
  ...rest,
});

test("a Stage that fits the cap is admitted, with what it would hold", () => {
  const verdict = admissionOf(budgetWith({ spent: 100, others: 200 }), "plan", { issue: 1 });
  assert.deepEqual(verdict, { fits: true, kind: "fits", own: 100, held: 0, reason: null });
});

test("a blocked budget admits nothing and says why", () => {
  const verdict = admissionOf(
    budgetWith({ blocked: "tokens spent today could not be read" }),
    "build",
    { issue: 1 },
  );
  assert.equal(verdict.fits, false);
  assert.equal(verdict.kind, "blocked");
  assert.equal(
    verdict.reason,
    "tokens spent today could not be read: no new Claim until it can be read",
  );
});

test("an unreadable Stage cap makes the task wait", () => {
  const verdict = admissionOf(budgetWith({ caps: { build: null } }), "build", { issue: 1 });
  assert.equal(verdict.fits, false);
  assert.equal(verdict.kind, "unreadable");
  assert.equal(verdict.own, null);
  assert.equal(verdict.reason, "the build Stage's token cap is not readable: the task waits");
});

test("a spent cap says no new Claim until 00:00 UTC", () => {
  const verdict = admissionOf(budgetWith({ spent: 1000 }), "plan", { issue: 1 });
  assert.equal(verdict.fits, false);
  assert.equal(verdict.kind, "spent");
  assert.equal(
    verdict.reason,
    "the Daily cap (1000 tokens, budget.daily_tokens) is spent: no new Claim until 00:00 UTC",
  );
});

test("a Stage that does not fit names the spend, the reservation and the cap", () => {
  const verdict = admissionOf(budgetWith({ spent: 500, others: 450 }), "review", { issue: 1 });
  assert.equal(verdict.fits, false);
  assert.equal(verdict.kind, "does-not-fit");
  assert.equal(
    verdict.reason,
    "the review Stage (cap 100) does not fit the Daily cap: 500 spent + 450 reserved of 1000 tokens (budget.daily_tokens): the task waits",
  );
});

test("what the issue holds is replaced, or kept with keepHeld", () => {
  // 700 reserved in all, 300 of it issue 7's own; the new Stage holds 100.
  const budget = budgetWith({ spent: 200, held: 300, others: 400 });
  // Replaced: 400 reserved by others + 100 own + 200 spent fits 1000.
  const replaced = admissionOf(budget, "build", { issue: 7 });
  assert.equal(replaced.fits, true);
  assert.equal(replaced.held, 300);
  // Kept: 700 reserved + 100 own + 200 spent = 1000 still fits; one more token does not.
  assert.equal(admissionOf(budget, "build", { issue: 7, keepHeld: true }).fits, true);
  const tight = budgetWith({ spent: 201, held: 300, others: 400 });
  assert.equal(admissionOf(tight, "build", { issue: 7 }).fits, true);
  const kept = admissionOf(tight, "build", { issue: 7, keepHeld: true });
  assert.equal(kept.fits, false);
  assert.match(kept.reason, /201 spent \+ 700 reserved of 1000 tokens/);
});

test("it never mutates the budget", () => {
  const budget = budgetWith({ spent: 500, held: 300, others: 100 });
  const snapshot = () =>
    JSON.stringify([
      budget.reservedTotal,
      [...budget.reservedBy],
      [...budget.heldBy].map(([n, m]) => [n, [...m]]),
    ]);
  const before = snapshot();
  admissionOf(budget, "plan", { issue: 7 });
  admissionOf(budget, "plan", { issue: 7, keepHeld: true });
  assert.equal(snapshot(), before);
});
