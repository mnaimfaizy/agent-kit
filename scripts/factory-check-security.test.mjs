// The security Stage check (#511, ADR 0035): a pure function from the audit's
// result to the `factory/security` commit status, driven through its public
// input with one fixture per case. The description is exactly `passed` or
// `held for a maintainer` on a result, and never carries a count, a severity
// or a link: findings live only in the private draft advisory.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SECURITY_HELD,
  SECURITY_PASSED,
  securityStageCheck,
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

test("a result's description is exactly `passed` or `held for a maintainer`, with no count, severity or link", () => {
  assert.equal(SECURITY_PASSED, "passed");
  assert.equal(SECURITY_HELD, "held for a maintainer");
  const results = fixtures.filter((f) => !f.input.started && !f.input.refused);
  assert.ok(results.length > 0);
  for (const fixture of results) {
    assert.ok([SECURITY_PASSED, SECURITY_HELD].includes(fixture.expect.description), fixture.file);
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
      /^(needs secret [a-z_]+|needs advisories token|needs threat pack|harness [a-z-]+ not wired)$/,
    );
  }
});

test("an audit that cannot run writes the held text, whatever it was given", () => {
  for (const jobResult of ["failure", "cancelled", "skipped", "", undefined, "weird"]) {
    for (const auditResult of ["clean", "held", "", undefined]) {
      if (jobResult === "success" && auditResult === "clean") continue;
      const check = securityStageCheck({ jobResult, auditResult });
      assert.equal(check.description, SECURITY_HELD, `${jobResult}/${auditResult}`);
      assert.equal(check.state, "failure");
    }
  }
  assert.equal(securityStageCheck().description, SECURITY_HELD);
});
