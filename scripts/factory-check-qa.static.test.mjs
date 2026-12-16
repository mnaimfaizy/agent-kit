// The QA Stage check (#510, ADR 0035, ADR 0033): a pure function from the QA
// Report comment to the `factory/qa` commit status, driven through its public
// input with one fixture per case. A new surprise in the field becomes a new
// fixture in scripts/fixtures/factory/qa/, not a new `if`. The shared writer
// and reader are tested with the review check (factory-check-review.static.test.mjs).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { parseQaHeader, qaStageCheck } from "../cli/src/factory/checks/qa.mjs";
import { validStageCheck } from "../cli/src/factory/checks/stage-check.mjs";
import { parseHeader } from "../skills/manual-qa/report.mjs";

const DIR = new URL("./fixtures/factory/qa/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

test("there is a fixture for each state and for each case the ticket names", () => {
  for (const state of ["pending", "success", "failure", "error"]) {
    assert.ok(
      fixtures.some((f) => f.expect.state === state),
      state,
    );
  }
  const descriptions = new Set(fixtures.map((f) => f.expect.description));
  for (const wanted of [
    "passed",
    "passed; held 2",
    "qa result is for another commit",
    "no valid qa result",
  ]) {
    assert.ok(descriptions.has(wanted), wanted);
  }
  assert.ok(fixtures.length >= 15);
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file.replace(/\.json$/, "")}`, () => {
    const before = JSON.stringify(fixture.input);
    assert.deepEqual(qaStageCheck(fixture.input), fixture.expect, fixture.note);
    assert.equal(JSON.stringify(fixture.input), before, "the check must not change its input");
    assert.ok(validStageCheck(qaStageCheck(fixture.input)), "it is always writable");
  });
}

test("a description is exactly `passed` or `passed; held <n>` on success", () => {
  for (const fixture of fixtures.filter((f) => f.expect.state === "success")) {
    assert.match(fixture.expect.description, /^passed(; held [1-9][0-9]*)?$/, fixture.file);
  }
});

test("a Stage that left no report is an error whatever else it was given", () => {
  assert.equal(qaStageCheck({}).state, "error");
  assert.equal(qaStageCheck().state, "error");
});

// The skill's own reader (ADR 0033) and this one must agree on the header line.
const H = "e".repeat(40);
test("the header is read as manual-qa's strict reader reads it", () => {
  const lines = [
    `QA Report: result=passed; commit=${H}; left-for-person=0; deferred=0`,
    `QA Report: result=failed; commit=${H}; left-for-person=3; deferred=1`,
    `QA Report: no manual QA needed; commit=${H}`,
    `QA Report: result=passed; commit=${H.slice(0, 7)}; left-for-person=0; deferred=0`,
    `QA Report: result=passed; commit=${H}; left-for-person=00; deferred=0`,
    `QA Report: result=passed; commit=${H}; left-for-person=0`,
    `QA Report: result=passed;commit=${H}; left-for-person=0; deferred=0`,
    `QA Report: result=maybe; commit=${H}; left-for-person=0; deferred=0`,
    `QA Report: no manual QA needed; commit=${H}.`,
    `qa report: no manual QA needed; commit=${H}`,
    `QA Report: result=passed; commit=${H}; left-for-person=999999; deferred=999999`,
    `QA Report: result=passed; commit=${H}; left-for-person=1000000; deferred=0`,
    `QA Report: result=passed; commit=${H}; left-for-person=0; deferred=1000000`,
  ];
  for (const line of lines) {
    const theirs = parseHeader(line).header;
    const ours = parseQaHeader(`<!-- qa-report -->\n${line}\n`);
    assert.equal(ours !== null, theirs !== null, line);
    if (theirs) {
      assert.equal(ours.commit, theirs.commit, line);
      assert.equal(ours.leftForPerson, theirs.leftForPerson, line);
      assert.equal(ours.deferred, theirs.deferred, line);
    }
  }
});
