// Landing the Caller, the label and the Stage must not turn repairs on.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ciRepairEnabled } from "../cli/src/factory/ci-repair/enabled.mjs";
import { REPAIR_STATE_LABEL, SETUP_LABELS, labelsFor } from "../cli/src/factory/setup/labels.mjs";
import { repairSupport, REPAIR_LABEL } from "../cli/src/factory/sweep/repair-support.mjs";
import { stageSpendsTokens } from "../cli/src/factory/limits/limits.mjs";

const present = { readCaller: () => "on: workflow_dispatch", labelExists: () => true };

test("an installation with the Caller and the label but no opt-in decides as before", () => {
  for (const enabled of [undefined, null, false, "true", 1, "yes", {}]) {
    const got = repairSupport({ enabled, engine: { stages: ["ci-repair"] }, ...present });
    assert.deepEqual(got, { ciRepair: false, why: null }, String(enabled));
  }
});

test("nothing is read from an installation that has not opted in", () => {
  const boom = () => {
    throw new Error("read");
  };
  assert.deepEqual(
    repairSupport({ enabled: false, engine: {}, readCaller: boom, labelExists: boom }),
    { ciRepair: false, why: null },
  );
});

test("an opted-in installation without the Caller or the label keeps the bounded rebuild", () => {
  const on = { enabled: true, engine: {} };
  assert.equal(
    repairSupport({ ...on, readCaller: () => null, labelExists: () => true }).ciRepair,
    false,
  );
  assert.equal(
    repairSupport({ ...on, readCaller: () => "x", labelExists: () => false }).ciRepair,
    false,
  );
  assert.equal(repairSupport({ ...on, ...present }).ciRepair, true);
});

test("the Orchestrate engine, which lists no ci-repair Stage, stays unsupported even when opted in", () => {
  const engine = { stages: ["plan", "build", "review", "qa", "security", "resolve"] };
  assert.equal(repairSupport({ enabled: true, engine, ...present }).ciRepair, false);
});

test("only a literal true in the config turns repairs on for setup and doctor", () => {
  const text = (value) => JSON.stringify({ ci_repair: value });
  assert.equal(ciRepairEnabled(text({ enabled: true })), true);
  for (const value of [
    { enabled: false },
    { enabled: "true" },
    { enabled: 1 },
    {},
    null,
    "on",
    [],
  ]) {
    assert.equal(ciRepairEnabled(text(value)), false, JSON.stringify(value));
  }
  for (const raw of [null, undefined, "", "not json", "[]", "null", "true"]) {
    assert.equal(ciRepairEnabled(raw), false, String(raw));
  }
});

test("the setup labels carry the repair state's label only for an opted-in installation", () => {
  assert.equal(REPAIR_STATE_LABEL.name, REPAIR_LABEL);
  assert.ok(!SETUP_LABELS.some((l) => l.name === REPAIR_LABEL));
  assert.equal(labelsFor({ ciRepair: false }), SETUP_LABELS);
  assert.deepEqual(
    labelsFor({ ciRepair: true }).map((l) => l.name),
    [...SETUP_LABELS.map((l) => l.name), REPAIR_LABEL],
  );
});

test("the repair Stage spends tokens, so the Daily cap reserves a cap for it", () => {
  assert.equal(stageSpendsTokens("ci-repair"), true);
  assert.equal(stageSpendsTokens("qa"), false);
});
