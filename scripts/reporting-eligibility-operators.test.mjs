// Reporting eligibility: the Approved operator list of a confidential policy,
// in the schema and in readPolicy (row 4), the operator that is the publisher
// (row 6), and that each list readPolicy accepts is one the response scripts'
// readSettings takes. Unit: it starts nothing.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import {
  createReportingEligibility,
  guarded,
  readReportingPolicy,
  reportingEligibility,
} from "../cli/src/security/eligibility.mjs";
import { readSettings } from "../skills/security-response/response-records.mjs";
import {
  DESTINATION,
  OTHER,
  OWNER,
  PREVIEW,
  PRIVATE_TEXT,
  PUBLISHER,
  SOURCE,
  admitting,
  expect,
  fakeVerifier,
  input,
  policyText,
  refused,
} from "./reporting-eligibility-fixtures.mjs";

const SCHEMA = JSON.parse(
  readFileSync(new URL("../cli/reporting-policy.schema.json", import.meta.url), "utf8"),
);
const production = { reportingEligibility, guarded };
const preview = () =>
  createReportingEligibility({
    stage: PREVIEW,
    verifier: fakeVerifier(admitting()),
    now: () => 1_500_000,
  });
const ACCOUNT = 7340011;
const SECOND = 7340012;
const FROM = 1_767_225_600_000;
const op = (account = ACCOUNT, from = FROM) => ({ account, from });
const withOperators = (operators, profile = "workflow") =>
  policyText(profile, operators === undefined ? {} : { operators });
const noOperators = () => {
  const doc = JSON.parse(policyText());
  delete doc.operators;
  return JSON.stringify(doc);
};
const asPolicy = (text, over = {}) =>
  input("workflow", { policy: { state: "present", text }, ...over });

const VALID_LISTS = [[], [op()], [op(), op(SECOND, 1)], [op(ACCOUNT, Number.MAX_SAFE_INTEGER)]];

test("a confidential policy takes an operator list, empty or not", () => {
  for (const operators of VALID_LISTS) {
    for (const profile of ["workflow", "orchestrate"]) {
      const text = withOperators(operators, profile);
      const read = readReportingPolicy(text);
      assert.deepEqual(read.doc?.operators, operators, text);
      assert.deepEqual(problems(SCHEMA, JSON.parse(text)), [], text);
      refused(production, asPolicy(text, { run: { ...input(profile).run } }), "dormant");
    }
  }
});

test("row 4: an operator list that breaks a rule of 4, one condition each", () => {
  const texts = [
    noOperators(),
    withOperators(null),
    withOperators({}),
    withOperators(op()),
    withOperators(ACCOUNT),
    withOperators([ACCOUNT]),
    withOperators([[ACCOUNT, FROM]]),
    withOperators([null]),
    withOperators([{ account: ACCOUNT }]),
    withOperators([{ from: FROM }]),
    withOperators([{ ...op(), name: "x" }]),
    withOperators([{ ...op(), login: "synthetic-login" }]),
    withOperators([op(0)]),
    withOperators([op(-ACCOUNT)]),
    withOperators([op(2 ** 53)]),
    withOperators([op(String(ACCOUNT))]),
    withOperators([op({ id: ACCOUNT })]),
    withOperators([op(ACCOUNT, 0)]),
    withOperators([op(ACCOUNT, -1)]),
    withOperators([op(ACCOUNT, 2 ** 53)]),
    withOperators([op(ACCOUNT, String(FROM))]),
    withOperators([op(ACCOUNT, null)]),
    withOperators([op(), op()]),
    withOperators([op(), op(ACCOUNT, 1)]),
    withOperators([op(), op(SECOND), op(ACCOUNT, 2)]),
    withOperators([op()]).replace(`"from":${FROM}`, `"from":${FROM}.0`),
    withOperators([op()]).replace(`"from":${FROM}`, `"from":${FROM - 1}.5`),
    withOperators([op()]).replace(`"from":${FROM}`, `"from":1.767225600000e12`),
    withOperators([op()]).replace(`"account":${ACCOUNT}`, `"account":${ACCOUNT}.0`),
    withOperators([op()]).replace(`"account":${ACCOUNT}`, `"account":${ACCOUNT}e0`),
    withOperators([op()]).replace(`"from":${FROM}`, `"from":${FROM},"from":${FROM}`),
    withOperators([op()]).replace(
      `"account":${ACCOUNT}`,
      `"account":${ACCOUNT},"account":${ACCOUNT}`,
    ),
    policyText().replace(`"operators":[]`, `"operators":[],"operators":[]`),
  ];
  for (const text of texts) {
    assert.deepEqual(readReportingPolicy(text), { reason: "settings-invalid" }, text);
    refused(production, asPolicy(text), "settings-invalid");
    refused(preview(), asPolicy(text), "settings-invalid");
  }
});

test("the schema refuses each form of the list it can state", () => {
  const doc = () => JSON.parse(policyText());
  const without = doc();
  delete without.operators;
  for (const bad of [
    without,
    { ...doc(), operators: null },
    { ...doc(), operators: {} },
    { ...doc(), operators: [ACCOUNT] },
    { ...doc(), operators: [{ account: ACCOUNT }] },
    { ...doc(), operators: [{ from: FROM }] },
    { ...doc(), operators: [{ ...op(), name: "x" }] },
    { ...doc(), operators: [op(String(ACCOUNT))] },
    { ...doc(), operators: [op(ACCOUNT, String(FROM))] },
    { version: 1, delivery: "private", operators: [] },
    { version: 1, delivery: "private", operators: [op()] },
  ]) {
    assert.notDeepEqual(problems(SCHEMA, bad), [], JSON.stringify(bad));
  }
});

test("row 4: a private policy with an operator list, even an empty one", () => {
  for (const operators of [[], [op()]]) {
    const text = JSON.stringify({ ...JSON.parse(PRIVATE_TEXT), operators });
    assert.deepEqual(readReportingPolicy(text), { reason: "settings-invalid" });
    refused(production, asPolicy(text), "settings-invalid");
  }
  expect(production, asPolicy(PRIVATE_TEXT), "not-in-force");
});

test("row 6: an operator that is the publisher, alone or among others", () => {
  for (const operators of [
    [op(PUBLISHER)],
    [op(), op(PUBLISHER)],
    [op(PUBLISHER, 1), op(SECOND)],
  ]) {
    const text = withOperators(operators);
    assert.ok(readReportingPolicy(text).doc, text);
    refused(production, asPolicy(text), "settings-conflict");
    refused(preview(), asPolicy(text), "settings-conflict");
  }
  for (const operators of [[op(OWNER)], [op(SOURCE)], [op(DESTINATION)]]) {
    refused(production, asPolicy(withOperators(operators)), "dormant");
  }
});

test("row 6 for an operator comes after row 5 and before row 7", () => {
  const conflict = withOperators([op(PUBLISHER)]);
  refused(production, { ...asPolicy(conflict), run: undefined }, "input-invalid");
  refused(
    production,
    asPolicy(conflict, { run: { ...input().run, source: OTHER } }),
    "settings-conflict",
  );
});

test("each confidential policy readPolicy accepts gives settings readSettings takes", () => {
  const texts = [
    ...VALID_LISTS.flatMap((operators) => [
      withOperators(operators),
      withOperators(operators, "orchestrate"),
    ]),
    withOperators([op(PUBLISHER)]),
    withOperators([op(OWNER)]),
  ];
  for (const text of texts) {
    const { doc } = readReportingPolicy(text);
    assert.ok(doc, text);
    const settings = readSettings({
      destination: doc.destination.id,
      owner: doc.owner,
      source: doc.source,
      publisher: doc.publisher,
      operators: doc.operators,
    });
    assert.deepEqual(settings.operators, doc.operators, text);
  }
});
