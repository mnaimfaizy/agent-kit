import { test } from "node:test";
import assert from "node:assert/strict";
import { WITHHELD, auditRecord, estimateCost } from "../cli/src/ci-recovery/budget-audit.mjs";
import { SHIPPED_PRICE_LIST } from "../cli/src/factory/prices/prices.mjs";

const GITHUB_TOKEN = `ghp_${"a1B2".repeat(6)}`;
const API_KEY = `sk-ant-${"x9Y8".repeat(6)}`;

const base = {
  trigger: "workflow_run",
  actor: "github-actions[bot]",
  repository: "example/repo",
  branch: "main",
  commit: "0123456789abcdef",
  category: "test",
  origin: "inherited",
  policy: "supervised",
  decision: "monitor",
  outcome: "incident-tracked",
};

test("a decision that needs no model is recorded in full", () => {
  const record = auditRecord(base);
  assert.equal(record.modelRan, false);
  for (const key of Object.keys(base)) assert.equal(record[key], base[key]);
  assert.equal(record.omitted, undefined);
});

test("raw logs, evidence and credentials never reach a record", () => {
  const record = auditRecord({
    ...base,
    log: `FAIL parser\nAuthorization: Bearer ${"z".repeat(30)}`,
    evidence: ["secret excerpt"],
    findingBody: "sensitive body",
    "bad key\nwith newline": 1,
    harness: "claude-code",
    model: "claude-stub",
    ran: true,
    approvals: ["maintainer", GITHUB_TOKEN],
    branch: `fix/${API_KEY}`,
    verification: "line one\nline two",
  });
  const json = JSON.stringify(record);
  for (const leaked of [
    "secret excerpt",
    "sensitive body",
    "FAIL parser",
    GITHUB_TOKEN,
    API_KEY,
    "line two",
  ])
    assert.ok(!json.includes(leaked), leaked);
  assert.deepEqual(record.omitted, ["log", "evidence", "findingBody", WITHHELD]);
  assert.deepEqual(record.approvals, ["maintainer", WITHHELD]);
  assert.equal(record.branch, WITHHELD);
  assert.equal(record.verification, WITHHELD);
  assert.equal(record.modelRan, true);
});

test("counts are kept only as whole numbers", () => {
  assert.deepEqual(
    [
      auditRecord({ ...base, rounds: 2, retries: 0 }).rounds,
      auditRecord({ ...base, retries: -1 }).retries,
    ],
    [2, undefined],
  );
});

test("a hold from an exhausted budget records why, and that monitoring continues", () => {
  const refusal = {
    reasons: ["recovery-cap-exhausted", "factory-budget-exhausted"],
    cap: 1_000_000,
    spent: 900_000,
    reserved: "not a number",
    requested: 250_000,
    monitoring: "continues",
  };
  const record = auditRecord({ ...base, model: "claude-stub", decision: "hold" }, { refusal });
  assert.equal(record.modelRan, false);
  assert.equal(record.monitoring, "continues");
  assert.deepEqual(record.hold, {
    reasons: refusal.reasons,
    cap: 1_000_000,
    spent: 900_000,
    reserved: null,
    requested: 250_000,
  });
});

test("usage keeps measured tokens apart from the reservation, and an unknown stays unknown", () => {
  const unknown = { tokens: 250_000, measured: "unknown", charged: 250_000 };
  assert.deepEqual(auditRecord(base, { reservation: unknown }).usage, {
    reserved: 250_000,
    measured: "unknown",
    charged: 250_000,
  });
  const over = { tokens: 100, measured: 300, charged: 300, overrun: true };
  assert.equal(auditRecord(base, { reservation: over }).usage.overrun, true);
});

const known = Object.keys(SHIPPED_PRICE_LIST.models)[0];
const split = { input: 1000, cacheWrite: 0, cacheRead: 0, output: 500 };
const measured = { tokens: 10, measured: 1500, charged: 1500 };

test("a priced model gets an informational estimate beside the measured tokens", () => {
  const cost = estimateCost({ reservation: measured, split, model: known, credential: "api-key" });
  assert.equal(cost.kind, "estimate");
  assert.equal(cost.informational, true);
  assert.ok(cost.usd > 0);
});

test("a model with no price says so and never guesses", () => {
  const cost = estimateCost({
    reservation: measured,
    split,
    model: "claude-stub",
    credential: "api-key",
  });
  assert.deepEqual(cost, { informational: true, kind: "no-price", why: "model" });
});

test("a missing split, credential or measurement gives no figure", () => {
  assert.equal(
    estimateCost({ reservation: measured, model: known, credential: "api-key" }).why,
    "split",
  );
  assert.equal(
    estimateCost({ reservation: measured, split, model: known, credential: null }).why,
    "credential",
  );
  assert.equal(
    estimateCost({
      reservation: { measured: "unknown" },
      split,
      model: known,
      credential: "api-key",
    }).kind,
    "unknown-usage",
  );
  assert.equal(
    estimateCost({ reservation: measured, split, model: known, credential: "subscription" }).kind,
    "not-billed",
  );
});

test("a configured model name alone does not say a model ran", () => {
  const configured = { ...base, model: "claude-stub" };
  assert.equal(auditRecord(configured).modelRan, false);
  const started = { tokens: 10, state: "settled", started: true, measured: 5, charged: 5 };
  const never = { tokens: 10, state: "settled", started: false, measured: 0, charged: 0 };
  assert.equal(auditRecord(configured, { reservation: started }).modelRan, true);
  assert.equal(auditRecord(configured, { reservation: never }).modelRan, false);
  assert.equal(auditRecord({ ...configured, ran: true }).modelRan, true);
  assert.equal(
    auditRecord({ ...configured, ran: false }, { reservation: started }).modelRan,
    false,
  );
});
