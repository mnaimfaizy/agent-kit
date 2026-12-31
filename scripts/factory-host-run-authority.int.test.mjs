// The host reader's item and receipt as Execution authority takes them:
// attributed for a genuine run where the test factory holds the profile as
// shown, and never through the production export. Integration: it writes
// made-up hosts to the temporary folder.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  createExecutionAuthority,
  executionAuthority,
} from "../cli/src/factory/security/attribution.mjs";
import { NEW_HEAD, OTHER_ID, OTHER_NONCE, valid } from "./execution-authority-fixtures.mjs";
import { ARCHIVE, makeHost, reading, receiptOf, SOURCE } from "./host-run-fixtures.mjs";

const shown = createExecutionAuthority({ shown: ["orchestrate"] });
/** What a reader would hold for the host's run, its Claim still open. */
const evidence = (host) => {
  const { state, item, receipt } = reading(host);
  assert.equal(state, "found");
  const given = valid("orchestrate");
  return {
    ...given,
    implementation: `sha256:${ARCHIVE}`,
    execution: [given.execution[0], item],
    delivery: receipt,
  };
};
const words = ({ decision, reason, authority, delivery }) => [
  decision,
  reason,
  authority,
  delivery,
];

test("a genuine run is attributed, and its receipt counts", (t) => {
  const got = words(shown(evidence(makeHost(t))));
  assert.deepEqual(got, ["progress", null, "attributed", "confirmed"]);
});

test("without a receipt its delivery is unconfirmed", (t) => {
  const host = makeHost(t);
  rmSync(host.receiptPath);
  const got = words(shown(evidence(host)));
  assert.deepEqual(got, ["hold", "delivery-unconfirmed", "attributed", "unconfirmed"]);
});

test("a receipt for another head, Claim or destination never counts", (t) => {
  for (const receipt of [
    receiptOf({ head: NEW_HEAD }),
    receiptOf({ execution: `orchestrate:${SOURCE}:${OTHER_NONCE}` }),
    receiptOf({}, { destination: OTHER_ID }),
    receiptOf({}, { delivery: "0".repeat(64) }),
  ]) {
    const host = makeHost(t);
    host.receipt(receipt);
    const got = words(shown(evidence(host)));
    assert.deepEqual(got, ["refuse", "foreign-receipt", "attributed", "unconfirmed"]);
  }
});

test("a run that is not completed is not attributed", (t) => {
  for (const given of [
    { left: (folder) => rmSync(join(folder, "handover.json")) },
    { record: { state: "cancelled", word: undefined, cancelled: true } },
  ]) {
    const got = words(shown(evidence(makeHost(t, given))));
    assert.deepEqual(got, ["refuse", "not-completed", "unattributed", "confirmed"]);
  }
});

test("another archive than the one approved is not attributed", (t) => {
  const given = { ...evidence(makeHost(t)), implementation: `sha256:${"0".repeat(64)}` };
  const got = words(shown(given));
  assert.deepEqual(got, ["refuse", "execution-mismatch", "unattributed", "confirmed"]);
});

test("a delivered run with findings is attributed: only the reader's result says that it is no pass", (t) => {
  const host = makeHost(t, { word: "held" });
  assert.equal(shown(evidence(host)).decision, "progress");
  assert.equal(reading(host).result, "no-pass");
});

test("the production export still says that no attribution is shown", (t) => {
  const got = words(executionAuthority(evidence(makeHost(t))));
  assert.deepEqual(got, ["hold", "attribution-unshown", "unattributed", "confirmed"]);
});
