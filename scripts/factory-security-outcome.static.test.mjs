// The security run's outcome: every combination of the five facts and the
// three side inputs gives exactly one action with no hold, or a set of holds
// (the refusal pause may stand beside a Usage hold), and the guard is never reached.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AUTHORITIES,
  DELIVERIES,
  EXECUTIONS,
  HOLDS,
  POLICIES,
  SPENDINGS,
  securityOutcome,
} from "../cli/src/factory/security/outcome.mjs";

const BOOLS = [false, true];
const combinations = () => {
  const all = [];
  for (const execution of EXECUTIONS)
    for (const policy of POLICIES)
      for (const delivery of DELIVERIES)
        for (const authority of AUTHORITIES)
          for (const spending of SPENDINGS)
            for (const disagree of BOOLS)
              for (const previousRetry of BOOLS)
                for (const qaFailed of BOOLS)
                  all.push({
                    execution,
                    policy,
                    delivery,
                    authority,
                    spending,
                    disagree,
                    previousRetry,
                    qaFailed,
                  });
  return all;
};

const ACTIONS = [
  "wait",
  "refusal-pause",
  "release-ended",
  "retry",
  "progress",
  "fix-head",
  "decision-request",
  "failed-check",
  "needs-decision",
  "qa-failed-check",
];

test("every combination gives one action with no hold, or a set of holds, and never the guard", () => {
  const all = combinations();
  assert.equal(all.length, 6 * 5 * 3 * 3 * 2 * 2 * 2 * 2);
  for (const facts of all) {
    const got = securityOutcome(facts);
    const name = JSON.stringify(facts);
    assert.equal(got.guard, undefined, name);
    assert.ok(
      got.holds.every((h) => HOLDS.includes(h)),
      name,
    );
    assert.equal(new Set(got.holds).size, got.holds.length, name);
    if (got.action === null) assert.ok(got.holds.length > 0, name);
    else {
      assert.ok(ACTIONS.includes(got.action), name);
      const beside = got.action === "refusal-pause" ? [[], ["usage"]] : [[]];
      assert.ok(
        beside.some((h) => JSON.stringify(h) === JSON.stringify(got.holds)),
        name,
      );
    }
    // An unknown total always holds, whatever else stands.
    if (facts.spending === "unknown") assert.ok(got.holds.includes("usage"), name);
    else assert.ok(!got.holds.includes("usage"), name);
  }
});

const known = { delivery: "not-required", authority: "creator", spending: "known" };

test("holds compose: each condition that holds stands beside the others", () => {
  assert.deepEqual(
    securityOutcome({
      execution: "incomplete",
      policy: "none",
      delivery: "unconfirmed",
      authority: "attributed",
      spending: "known",
    }),
    { action: null, holds: ["technical", "delivery"] },
  );
  assert.deepEqual(
    securityOutcome({
      execution: "completed",
      policy: "pass",
      delivery: "unconfirmed",
      authority: "unattributed",
      spending: "known",
    }),
    { action: null, holds: ["delivery", "unattributed"] },
  );
});

test("where Confidential delivery is not in force, rows 9 to 12 act as today", () => {
  const row = (policy) => securityOutcome({ execution: "completed", policy, ...known }).action;
  assert.equal(row("pass"), "progress");
  assert.equal(row("fixed"), "fix-head");
  assert.equal(row("suggest"), "decision-request");
  assert.equal(row("held"), "failed-check");
  assert.equal(securityOutcome({ execution: "running", policy: "none", ...known }).action, "wait");
  assert.equal(
    securityOutcome({ execution: "refused", policy: "none", ...known }).action,
    "refusal-pause",
  );
  assert.equal(
    securityOutcome({ execution: "ended", policy: "none", ...known }).action,
    "release-ended",
  );
});

test("a run with no valid result is a Technical hold; a Delivery-confirmed held result asks a person", () => {
  assert.deepEqual(securityOutcome({ execution: "incomplete", policy: "none", ...known }).holds, [
    "technical",
  ]);
  assert.equal(
    securityOutcome({
      execution: "completed",
      policy: "held",
      delivery: "confirmed",
      authority: "attributed",
      spending: "known",
    }).action,
    "needs-decision",
  );
  // Confidential delivery in force takes away the Fix pass.
  for (const policy of ["fixed", "suggest"]) {
    assert.deepEqual(
      securityOutcome({
        execution: "completed",
        policy,
        delivery: "confirmed",
        authority: "attributed",
        spending: "known",
      }).holds,
      ["technical"],
    );
  }
});

test("the first run before the Launcher on a head is retried, the second in a row is held", () => {
  const before = { execution: "before-launcher", policy: "none", ...known };
  assert.deepEqual(securityOutcome(before), { action: "retry", holds: [] });
  assert.deepEqual(securityOutcome({ ...before, previousRetry: true }).holds, ["technical"]);
  assert.deepEqual(
    securityOutcome({ ...before, delivery: "unconfirmed", authority: "attributed" }).holds,
    ["technical", "delivery"],
  );
});

test("records that disagree, or a result that does not match its Policy, are a Technical hold", () => {
  assert.deepEqual(
    securityOutcome({ execution: "completed", policy: "pass", ...known, disagree: true }).holds,
    ["technical"],
  );
  assert.deepEqual(securityOutcome({ execution: "completed", policy: "none", ...known }).holds, [
    "technical",
  ]);
  assert.deepEqual(securityOutcome({ execution: "incomplete", policy: "pass", ...known }).holds, [
    "technical",
  ]);
  assert.deepEqual(
    securityOutcome({
      execution: "completed",
      policy: "pass",
      delivery: "confirmed",
      authority: "creator",
      spending: "known",
    }).holds,
    ["technical"],
  );
});

test("a QA failure on the same head takes no Technical hold and moves the task by QA's check", () => {
  for (const execution of ["incomplete", "before-launcher", "completed"]) {
    const policy = execution === "completed" ? "held" : "none";
    assert.deepEqual(securityOutcome({ execution, policy, ...known, qaFailed: true }), {
      action: "qa-failed-check",
      holds: [],
    });
  }
  assert.deepEqual(
    securityOutcome({
      execution: "incomplete",
      policy: "none",
      ...known,
      spending: "unknown",
      qaFailed: true,
    }),
    {
      action: null,
      holds: ["usage"],
    },
  );
  assert.deepEqual(
    securityOutcome({
      execution: "incomplete",
      policy: "none",
      delivery: "unconfirmed",
      authority: "attributed",
      spending: "known",
      qaFailed: true,
    }).holds,
    ["delivery"],
  );
});

test("an unknown total holds every move but the refusal pause, which stands beside it", () => {
  const unknown = { ...known, spending: "unknown" };
  assert.deepEqual(securityOutcome({ execution: "completed", policy: "pass", ...unknown }), {
    action: null,
    holds: ["usage"],
  });
  assert.deepEqual(securityOutcome({ execution: "ended", policy: "none", ...unknown }), {
    action: null,
    holds: ["usage"],
  });
  assert.deepEqual(securityOutcome({ execution: "refused", policy: "none", ...unknown }), {
    action: "refusal-pause",
    holds: ["usage"],
  });
});
