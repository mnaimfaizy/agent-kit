// The run reader's item as Execution authority takes it: attributed for a
// genuine run where the test factory holds the profile as shown, and never
// through the production export. Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createExecutionAuthority,
  executionAuthority,
} from "../cli/src/factory/security/attribution.mjs";
import { identity, receipt, valid } from "./execution-authority-fixtures.mjs";
import { after, auditJob, RUN, SOURCE, WORKFLOW_AT } from "./workflow-run-fixtures.mjs";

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

test("the production export still says that no attribution is shown", () => {
  const got = words(executionAuthority(evidence(itemAfter(() => {}))));
  assert.deepEqual(got, ["hold", "attribution-unshown", "unattributed", "confirmed"]);
});
