// Under a confidential reporting policy, a sweep of a task without a security
// Claim or status does what it did before, save the time of a new security Claim
// and the read of all comments before its start. Integration: every such case on
// the three routes, against digests recorded earlier.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { confidentialSweepOf, plainCases } from "./factory-sweep-confidential-cases.mjs";
import { fixtureOf } from "./factory-sweep-routes.mjs";
import { ALL_COMMENTS, digestOf, ROUTES, sweepOf } from "./factory-sweep-unchanged-cases.mjs";

const RECORDED = JSON.parse(
  readFileSync(
    new URL("./fixtures/factory/sweep-confidential-recorded.json", import.meta.url),
    "utf8",
  ),
);
const STARTS_AN_AUDIT = "checking-with-no-checks-starts-qa-and-security.json";
const LONG = "an issue with more than 100 comments";

describe("a confidential policy changes nothing else", () => {
  it("has a recording for every case without a security Claim or status, and no other", () => {
    assert.deepEqual(plainCases().sort(), Object.keys(RECORDED).sort());
    assert.ok(plainCases().length > 500);
  });

  for (const route of ROUTES) {
    it(`on the ${route} route`, () => {
      const differing = plainCases().filter(
        (label) => digestOf(confidentialSweepOf(label, route)) !== RECORDED[label][route],
      );
      assert.deepEqual(differing, []);
    });
  }

  it("makes no request that the stand-in does not know", () => {
    const unknown = plainCases().flatMap((label) =>
      ROUTES.flatMap((route) => sweepOf(label, route, "confidential").unknown),
    );
    assert.deepEqual([...new Set(unknown)], []);
  });

  it("does change what is left out: the Claim's time and the read of all comments", () => {
    const now = Date.parse(fixtureOf(STARTS_AN_AUDIT, "dispatcher").now);
    const minutes = (got) =>
      [
        ...JSON.stringify(got.log).matchAll(
          /stage=security attempt=1 run=\w+ expires=([0-9T:.-]+Z)/g,
        ),
      ].map((m) => (Date.parse(m[1]) - now) / 60_000);
    const started = sweepOf(STARTS_AN_AUDIT, "engine", "confidential");
    assert.match(JSON.stringify(started.log), /factory:claim-delivery/);
    assert.deepEqual([...new Set(minutes(started))], [180]);
    // The Workflow routes of the fixtures declare no Start records, so no security Stage
    // starts there; the sweep says that it read the policy as confidential.
    for (const route of ["dispatcher", "hand"]) {
      const got = JSON.stringify(sweepOf(STARTS_AN_AUDIT, route, "confidential").log);
      assert.match(got, /the reporting policy is confidential/, route);
      assert.doesNotMatch(got, /stage=security/, route);
    }
    const reads = (got) => got.log.filter((e) => JSON.stringify(e).includes(ALL_COMMENTS)).length;
    assert.ok(reads(sweepOf(LONG, "engine", "confidential")) > 0);
  });
});
