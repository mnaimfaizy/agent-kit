import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  affectedHeads,
  emptyCorrelation,
  expire,
  recordFailure,
  recordRetryPass,
  recurrenceIssue,
} from "../cli/src/ci-recovery/correlate.mjs";
import { collectEvidence } from "../cli/src/ci-recovery/evidence.mjs";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/ci-recovery/correlate/outage.json", import.meta.url), "utf8"),
);
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-12-01T00:00:00Z");

const evidenceOf = ({ check, log }) =>
  collectEvidence(
    {
      repository: "o/r",
      head: "h",
      verdict: "failed",
      runs: [{ runId: "1", checks: [{ name: check, conclusion: "failure", job: "9" }] }],
    },
    {
      access: "sanitised",
      readLogs: () => ({ steps: [{ name: "run", conclusion: "failure", log }] }),
    },
  );

const failure = (n, sample, extra = {}) => ({
  repository: "o/r",
  head: String(n).padStart(40, "0"),
  check: sample.check,
  pull: n,
  evidence: evidenceOf(sample),
  ...extra,
});

function simulate() {
  let ledger = emptyCorrelation();
  const results = [];
  for (let n = 1; n <= 20; n += 1) {
    const sample = n % 2 ? fixture.outage : fixture.outageTwin;
    const r = recordFailure(ledger, failure(n, sample), { now: T0 + n * 1000 });
    ledger = r.ledger;
    results.push(r);
  }
  const lone = recordFailure(ledger, failure(21, fixture.independent), { now: T0 + 21000 });
  return { ledger: lone.ledger, results, lone };
}

test("20 pull requests hit by one registry outage cost one investigation", () => {
  const { results } = simulate();
  assert.equal(results.filter((r) => r.investigate).length, 1);
  assert.equal(results[0].investigate, true);
  assert.deepEqual(new Set(results.map((r) => r.signature)).size, 1);
  assert.equal(results[0].outage.kind, "registry");
  assert.equal(results[19].sightings, 20);
  assert.match(results[19].suppressedBy, /^o\/r@0+1$/);
});

test("an independent failing pull request with a similar check name is not folded in", () => {
  const { lone, results } = simulate();
  assert.notEqual(lone.signature, results[0].signature);
  assert.equal(lone.investigate, true);
  assert.equal(lone.suppressedBy, undefined);
});

test("every affected pull request still needs fresh verification, suppressed or not", () => {
  const { ledger, results } = simulate();
  assert.ok(results.every((r) => r.verify === "fresh"));
  const heads = affectedHeads(ledger, results[0].signature);
  assert.equal(heads.length, 20);
  assert.ok(heads.every((h) => h.verify === "fresh"));
});

test("signatures expire after 90 days, and the next sighting is investigated again", () => {
  const { ledger, results } = simulate();
  assert.equal(Object.keys(expire(ledger, T0 + 89 * DAY).signatures).length, 2);
  assert.equal(Object.keys(expire(ledger, T0 + 91 * DAY).signatures).length, 0);
  const again = recordFailure(ledger, failure(99, fixture.outage), { now: T0 + 100 * DAY });
  assert.equal(again.investigate, true);
  assert.equal(again.sightings, 1);
  assert.equal(again.signature, results[0].signature);
});

test("a retention a user sets replaces the 90-day default", () => {
  const { ledger } = simulate();
  assert.equal(Object.keys(expire(ledger, T0 + 8 * DAY, 7).signatures).length, 0);
  assert.throws(() => expire(ledger, T0, 0), /positive/);
});

test("a pass on retry is tracked apart and never counts toward the recurrence threshold", () => {
  const { ledger, results } = simulate();
  const sig = results[0].signature;
  const passed = recordRetryPass(
    ledger,
    {
      signature: sig,
      repository: "o/r",
      head: "1".padStart(40, "0"),
      check: fixture.outage.check,
      pull: 1,
    },
    { now: T0 + 30000 },
  );
  assert.equal(passed.retryPasses, 1);
  assert.equal(passed.failures, 20);
  assert.equal(recurrenceIssue(passed.ledger, sig, { threshold: 21 }), undefined);
  assert.ok(recurrenceIssue(passed.ledger, sig, { threshold: 20 }));
});
