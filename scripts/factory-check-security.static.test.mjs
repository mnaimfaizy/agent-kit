// The security Stage check (#511, ADR 0035): a pure function from the audit's
// result to the `factory/security` commit status, driven through its public
// input with one fixture per case. The description is exactly `passed`,
// `fixed on next head`, `held for a maintainer` or `no audit result` on a result, and never carries
// a count, a severity or a link: finding text lives only in the private draft
// advisory.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SECURITY_FIXED,
  SECURITY_HELD,
  SECURITY_NO_RESULT,
  SECURITY_PASSED,
  securityNotes,
  securityFixMarker,
  securityStageCheck,
  securitySuggestMarker,
} from "../cli/src/factory/checks/security.mjs";
import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { validStageCheck } from "../cli/src/factory/checks/stage-check.mjs";

const DIR = new URL("./fixtures/factory/security/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

test("there is a fixture for each state a security check takes, and for a failed and a skipped audit", () => {
  for (const state of ["pending", "success", "failure", "error"]) {
    assert.ok(
      fixtures.some((f) => f.expect.state === state),
      state,
    );
  }
  assert.ok(fixtures.some((f) => f.input.jobResult === "failure"));
  assert.ok(fixtures.some((f) => f.input.jobResult === "skipped"));
  assert.ok(fixtures.length >= 8);
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file.replace(/\.json$/, "")}`, () => {
    const before = JSON.stringify(fixture.input);
    assert.deepEqual(securityStageCheck(fixture.input), fixture.expect, fixture.note);
    assert.equal(JSON.stringify(fixture.input), before, "the check must not change its input");
    assert.ok(validStageCheck(securityStageCheck(fixture.input)), "it is always writable");
  });
}

test("a result's description is one of four fixed texts, with no count, severity or link", () => {
  assert.equal(SECURITY_PASSED, "passed");
  assert.equal(SECURITY_NO_RESULT, "no audit result");
  assert.equal(SECURITY_FIXED, "fixed on next head");
  assert.equal(SECURITY_HELD, "held for a maintainer");
  const results = fixtures.filter((f) => !f.input.started && !f.input.refused);
  assert.ok(results.length > 0);
  for (const fixture of results) {
    assert.ok(
      [SECURITY_PASSED, SECURITY_FIXED, SECURITY_HELD, SECURITY_NO_RESULT].includes(
        fixture.expect.description,
      ),
      fixture.file,
    );
    assert.doesNotMatch(fixture.expect.description, /[0-9]|https?:|critical|high|medium|low/i);
  }
});

test("a refusal writes only a fixed description of the closed list, never a finding", () => {
  const refusals = fixtures.filter((f) => f.input.refused && f.expect.state === "error");
  assert.ok(refusals.length >= 3);
  for (const fixture of refusals) {
    assert.equal(fixture.expect.description, refusalDescription(fixture.input.refused));
    assert.match(
      fixture.expect.description,
      /^(needs secret [a-z_]+|needs advisories token|needs threat pack|needs reporting eligibility|harness [a-z-]+ not wired)$/,
    );
  }
});

test("a job that did not end `success` writes `no audit result`, whatever word it gave", () => {
  for (const jobResult of ["failure", "cancelled", "skipped", "", undefined, "weird"]) {
    for (const auditResult of ["clean", "held", "fixed", "suggest", "incomplete", "", undefined]) {
      const check = securityStageCheck({ jobResult, auditResult, fixPushed: true });
      assert.equal(check.description, SECURITY_NO_RESULT, `${jobResult}/${auditResult}`);
      assert.equal(check.state, "failure");
    }
  }
  assert.equal(securityStageCheck().description, SECURITY_NO_RESULT);
});

test("a successful job reads its word: `incomplete` and an unknown word have no audit result", () => {
  const read = (auditResult, fixPushed = false) =>
    securityStageCheck({ jobResult: "success", auditResult, fixPushed }).description;
  assert.equal(read("clean"), SECURITY_PASSED);
  assert.equal(read("fixed", true), SECURITY_FIXED);
  for (const word of ["held", "suggest"]) assert.equal(read(word), SECURITY_HELD, word);
  assert.equal(read("fixed"), SECURITY_HELD);
  for (const word of ["incomplete", "", undefined, "Clean", "clean ", "passed", "error"]) {
    assert.equal(read(word), SECURITY_NO_RESULT, String(word));
  }
});

test("only a `fixed` result whose patch was pushed says `fixed on next head`", () => {
  for (const auditResult of ["clean", "held", "suggest", "", undefined]) {
    const check = securityStageCheck({ jobResult: "success", auditResult, fixPushed: true });
    assert.notEqual(check.description, SECURITY_FIXED, String(auditResult));
  }
});

test("the publish step's notes are read from the engine's comments alone, at their first line", () => {
  const [a, b] = ["a".repeat(40), "b".repeat(40)];
  const comment = (id, author, body) => ({ id, author, body });
  const notes = securityNotes(
    [
      comment(1, "engine", `${securityFixMarker(a, b)}\ntext`),
      comment(2, "someone", securityFixMarker(b, a)),
      comment(3, "engine", `quoted: ${securitySuggestMarker(a)}`),
      comment(4, "engine", securitySuggestMarker(b)),
    ],
    (login) => login === "engine",
  );
  assert.deepEqual(notes, {
    fixes: [{ commentId: 1, head: a, next: b }],
    suggestions: [{ commentId: 4, head: b }],
  });
});
