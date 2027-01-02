// Under a confidential reporting policy, a sweep that reads no security Claim or
// status does what it did before. Integration: every such case on the three
// routes, and on the Dispatcher's with Start records declared, against digests
// recorded earlier. Each difference is named here with its reason.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  ALL_ROUTES,
  comparedOf,
  DECLARED,
  plainCases,
  wholeSweepOf,
} from "./factory-sweep-confidential-cases.mjs";
import { fixtureOf } from "./factory-sweep-routes.mjs";
import { ALL_COMMENTS } from "./factory-sweep-unchanged-cases.mjs";

const RECORDED = JSON.parse(
  readFileSync(
    new URL("./fixtures/factory/sweep-confidential-recorded.json", import.meta.url),
    "utf8",
  ),
);
const STARTS_AN_AUDIT = "checking-with-no-checks-starts-qa-and-security.json";
const LONG = "an issue with more than 100 comments";
// A new security Claim expires later under a confidential policy: `rest` leaves that time out.
const LONGER_CLAIM = [
  "checking-retries-the-close-of-an-earlier-attempts-pr.json",
  "checking-with-a-live-qa-claim-starts-only-security.json",
  "checking-with-no-checks-starts-qa-and-security.json",
  "checking-with-only-qa-passing-starts-security.json",
  "resolve-a-resolved-head-is-judged-by-review-QA-and-security.json",
];
// Before a security audit starts, all comments of a long issue are read: one of the older ones
// can be the security Claim that already answers for the head.
const MORE_READS = { engine: { [LONG]: 1 }, [DECLARED]: { [LONG]: 1 } };
/** By route: the cases whose sweep differs from the recording, each for one of the two above. */
const DIFFERENT = {
  engine: [...LONGER_CLAIM, LONG],
  [DECLARED]: [...LONGER_CLAIM, LONG],
};

describe("a confidential policy changes nothing else", () => {
  it("has a recording for every case without a security Claim or status, and no other", () => {
    assert.deepEqual(plainCases().sort(), Object.keys(RECORDED).sort());
    assert.ok(plainCases().length > 500);
    assert.ok(plainCases().includes(STARTS_AN_AUDIT));
  });

  for (const route of ALL_ROUTES) {
    it(`on the ${route} route, with the reads of all comments counted`, () => {
      const differing = [];
      for (const label of plainCases()) {
        const got = comparedOf(label, route);
        const before = RECORDED[label][route];
        assert.equal(got.reads, before.reads + (MORE_READS[route]?.[label] ?? 0), label);
        assert.equal(got.rest, before.rest, label);
        if (got.digest !== before.digest) differing.push(label);
      }
      assert.deepEqual(differing, DIFFERENT[route] ?? []);
    });
  }

  it("makes no request that the stand-in does not know", () => {
    const unknown = plainCases().flatMap((label) =>
      ALL_ROUTES.flatMap((route) => wholeSweepOf(label, route).unknown),
    );
    assert.deepEqual([...new Set(unknown)], []);
  });

  it("starts an audit where Start records are declared and on the engine, and nowhere else", () => {
    const now = Date.parse(fixtureOf(STARTS_AN_AUDIT, "dispatcher").now);
    for (const route of ALL_ROUTES) {
      const got = JSON.stringify(wholeSweepOf(STARTS_AN_AUDIT, route).log);
      const minutes = [
        ...got.matchAll(/stage=security attempt=1 run=\w+ expires=([0-9T:.-]+Z)/g),
      ].map((m) => (Date.parse(m[1]) - now) / 60_000);
      // By hand, and from a Caller that declares no Start records, no audit is started.
      const starts = route === "engine" || route === DECLARED;
      assert.deepEqual([...new Set(minutes)], starts ? [180] : [], route);
      assert.equal(got.includes("factory:claim-delivery"), starts, route);
      assert.equal(got.includes("starts=[{"), route === DECLARED, route);
    }
  });
});

describe("what the comparison leaves out", () => {
  const routes = ["engine", DECLARED];

  it("is a Claim of 180 minutes, in each case whose time it takes out", () => {
    for (const label of LONGER_CLAIM) {
      const now = Date.parse(fixtureOf(label, "dispatcher").now);
      for (const route of routes) {
        const got = JSON.stringify(wholeSweepOf(label, route).log);
        const minutes = [
          ...got.matchAll(/stage=security attempt=\d+ run=\w+ expires=([0-9T:.-]+Z)/g),
        ].map((m) => (Date.parse(m[1]) - now) / 60_000);
        assert.deepEqual([...new Set(minutes)], [180], `${route} ${label}`);
      }
    }
  });

  it("is a read of all comments that stands before the write of the Claim", () => {
    for (const route of routes) {
      const log = wholeSweepOf(LONG, route).log.map((entry) => JSON.stringify(entry));
      const read = log.findIndex((e) => e.includes(ALL_COMMENTS) && e.includes("number=7"));
      const claimed = log.findIndex(
        (e) => e.includes("body=<!-- factory:claim ") && e.includes("stage=security"),
      );
      assert.ok(read >= 0 && read < claimed, `${route}: ${read}, ${claimed}`);
    }
  });
});
