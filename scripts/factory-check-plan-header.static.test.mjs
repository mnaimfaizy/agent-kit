// The Plan header check (#502): a pure function, driven through its public
// input with one fixture per refusal. A new surprise in the field becomes a
// new fixture in scripts/fixtures/factory/plan-header/, not a new `if`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  acceptanceCriteria,
  checkPlanHeader,
  parseHeaderBlock,
  TEXT_CAPS,
  untrustedText,
} from "../cli/src/factory/checks/plan-header.mjs";

const DIR = new URL("./fixtures/factory/plan-header/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

test("there is a fixture for each refusal", () => {
  assert.ok(fixtures.filter((f) => !f.expect.ok).length >= 20);
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file.replace(/\.json$/, "")}`, () => {
    const result = checkPlanHeader(fixture.header, {
      criteria: fixture.criteria,
      specPlan: fixture.specPlan === true,
    });
    assert.equal(result.ok, fixture.expect.ok, JSON.stringify(result));
    for (const want of fixture.expect.errors ?? []) {
      assert.ok(
        result.errors.some((e) => e.includes(want)),
        `no refusal says ${JSON.stringify(want)}: ${JSON.stringify(result.errors)}`,
      );
    }
    if (fixture.expect.neutralised) {
      const text = JSON.stringify(result.header);
      assert.doesNotMatch(text, /@o/, "a mention still pings");
      assert.doesNotMatch(text, /<!--/);
      assert.ok(result.header.risk_reason.length <= TEXT_CAPS.risk_reason);
      assert.ok(result.header.risk_reason.endsWith("…"));
    }
  });
}

test("a refusal lists every reason at once", () => {
  const result = checkPlanHeader({ plan_version: 1, extra: 1, size: "xl" });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length >= 4, result.errors.join("; "));
});

test("a criterion copied with its checkbox still has its test plan entry", () => {
  const header = {
    plan_version: 1,
    risk: "low",
    risk_reason: "r",
    allowed_paths: ["a"],
    size: "s",
    qa: "none",
    test_plan: [{ criterion: "The   page EXISTS", check: "unit", how: "h" }],
  };
  assert.equal(checkPlanHeader(header, { criteria: ["- [ ] the page exists"] }).ok, true);
});

test("untrustedText cuts, strips control characters and defuses mentions and markers", () => {
  assert.equal(untrustedText("a\u0000b", 10), "ab");
  assert.equal(untrustedText("hi @bob", 10), "hi @​bob");
  assert.equal(untrustedText("<!-- factory:claim -->", 40), "&lt;!-- factory:claim -->");
  assert.equal(untrustedText("abcdefghij", 5), "abcd…");
});

test("acceptanceCriteria reads the checklist under its heading only", () => {
  const body = [
    "## What to build",
    "- [ ] not this one",
    "## Acceptance criteria",
    "- [ ] first",
    "- [x] second **bold**",
    "plain line",
    "## Other",
    "- [ ] nor this",
  ].join("\n");
  assert.deepEqual(acceptanceCriteria(body), ["first", "second **bold**"]);
  assert.deepEqual(acceptanceCriteria("no heading"), []);
  assert.deepEqual(acceptanceCriteria(undefined), []);
});

test("parseHeaderBlock takes exactly one fenced agent-kit-plan JSON block", () => {
  const ok = parseHeaderBlock('## Agent plan\n\n```agent-kit-plan\n{"a":1}\n```\n\nProse.\n');
  assert.deepEqual(ok, { ok: true, data: { a: 1 }, prose: "## Agent plan\n\nProse." });
  assert.match(parseHeaderBlock("## Agent plan\n").error, /no `agent-kit-plan` block/);
  assert.match(
    parseHeaderBlock("```agent-kit-plan\n{}\n```\n```agent-kit-plan\n{}\n```").error,
    /more than one/,
  );
  assert.match(parseHeaderBlock("```agent-kit-plan\n{nope\n```").error, /not valid JSON/);
});
