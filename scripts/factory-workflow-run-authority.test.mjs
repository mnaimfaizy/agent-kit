// The run reader's item as Execution authority takes it: attributed for a
// genuine run where the test factory holds the profile as shown, and never
// through the production export. Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createExecutionAuthority,
  executionAuthority,
} from "../cli/src/factory/security/attribution.mjs";
import { deliveryIdentity } from "../cli/src/security/delivery-identity.mjs";
import { identity, receipt, valid } from "./execution-authority-fixtures.mjs";
import {
  after,
  AUDITS_BY,
  auditJob,
  receiptName,
  RUN,
  SOURCE,
  WORKFLOW_AT,
} from "./workflow-run-fixtures.mjs";

const shown = createExecutionAuthority({ shown: ["workflow"] });
const evidence = (item, { delivered = true } = {}) => {
  const given = valid("workflow");
  return {
    ...given,
    implementation: WORKFLOW_AT,
    execution: [given.execution[0], item],
    delivery: delivered
      ? receipt({ execution: identity({ key: `workflow:${SOURCE}:${RUN}` }) })
      : null,
  };
};
const itemAfter = (change) => {
  const { answer } = after(change);
  assert.equal(answer.state, "found");
  return answer.item;
};
const words = ({ decision, reason, authority, delivery }) => [
  decision,
  reason,
  authority,
  delivery,
];

test("the item of a genuine run is attributed, and its receipt counts", () => {
  const given = evidence(itemAfter(() => {}));
  assert.deepEqual(words(shown(given)), ["progress", null, "attributed", "confirmed"]);
});

test("the item of a run that has not ended, or whose audit failed, is not completed", () => {
  for (const change of [
    (s) => Object.assign(s.run, { status: "in_progress", conclusion: null }),
    (s) => (auditJob(s, "audit").conclusion = "failure"),
    (s) => (s.run.conclusion = "cancelled"),
  ]) {
    const got = words(shown(evidence(itemAfter(change))));
    assert.deepEqual(got, ["refuse", "not-completed", "unattributed", "confirmed"]);
  }
});

test("the item of a run without a receipt is attributed, and its delivery is unconfirmed", () => {
  const got = words(
    shown(
      evidence(
        itemAfter(() => {}),
        { delivered: false },
      ),
    ),
  );
  assert.deepEqual(got, ["hold", "delivery-unconfirmed", "attributed", "unconfirmed"]);
});

test("the receipt the reader gives counts only for this run and destination", () => {
  const given = valid("workflow");
  const { destination } = given.applicability;
  const readWith = (delivery) => {
    const { answer } = after((s) => {
      const receipt = s.run.jobs[1].find((one) => one.name === receiptName);
      receipt.name = `${AUDITS_BY} / factory-receipt ${delivery} ${destination} 1766000000000`;
    });
    return { ...evidence(answer.item), delivery: answer.receipt };
  };
  const own = identity({ key: `workflow:${SOURCE}:${RUN}` });
  assert.deepEqual(words(shown(readWith(deliveryIdentity(own, destination)))), [
    "progress",
    null,
    "attributed",
    "confirmed",
  ]);
  for (const other of [
    deliveryIdentity(identity({ key: `workflow:${SOURCE}:${RUN + 1}` }), destination),
    deliveryIdentity(own, destination + 1),
  ]) {
    assert.equal(shown(readWith(other)).reason, "foreign-receipt");
  }
});

test("the production export still says that no attribution is shown", () => {
  const got = words(executionAuthority(evidence(itemAfter(() => {}))));
  assert.deepEqual(got, ["hold", "attribution-unshown", "unattributed", "confirmed"]);
});
