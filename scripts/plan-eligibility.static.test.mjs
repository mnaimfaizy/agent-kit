// Implementation eligibility: identical plan fixtures go
// through the Normal path and the Factory path, and both must give the
// evaluator's one answer. A new surprise becomes a fixture, not a new `if`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { evaluateFactoryPlan } from "../cli/src/factory/checks/eligibility.mjs";
import { evaluatePlan, OUTCOMES } from "../cli/src/plan/evaluate.mjs";
import { evaluatePlanResult } from "../cli/src/stage/plan.mjs";

const DIR = new URL("./fixtures/eligibility/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({
    file: f.replace(/\.json$/, ""),
    ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")),
  }));

const textOf = (fixture) =>
  fixture.planText ??
  `## Agent plan\n\n\`\`\`agent-kit-plan\n${JSON.stringify(fixture.header)}\n\`\`\`\n\nProse.\n`;

const summary = (r) => ({
  outcome: r.outcome,
  replan: r.replan,
  legacy: r.legacy,
  risk: r.risk ?? null,
});

for (const fixture of fixtures) {
  test(`both paths agree on ${fixture.file}`, () => {
    const text = textOf(fixture);
    const policy = fixture.policy ?? {};
    const shared = evaluatePlan(text, { policy });
    const normal = evaluatePlanResult(Buffer.from(text), { policy });
    const factory = evaluateFactoryPlan(text, { policy });
    const { sensitivePaths, ...expected } = fixture.expect;
    assert.deepEqual(summary(shared), expected, JSON.stringify(shared));
    if (sensitivePaths) assert.deepEqual(shared.sensitivePaths, sensitivePaths);
    assert.deepEqual(normal, shared);
    assert.deepEqual(factory, shared);
  });
}

test("the fixtures cover all five outcomes, a malformed header and a legacy plan", () => {
  const seen = new Set(fixtures.map((f) => f.expect.outcome));
  for (const outcome of OUTCOMES) assert.ok(seen.has(outcome), `no fixture for ${outcome}`);
  assert.ok(fixtures.some((f) => f.file.startsWith("malformed")));
  assert.ok(fixtures.some((f) => f.expect.sensitivePaths));
  assert.ok(fixtures.some((f) => f.expect.legacy));
});

test("risk is its own value: no tier changes the outcome", () => {
  const base = JSON.parse(readFileSync(new URL("eligible.json", DIR), "utf8")).header;
  const outcomes = ["low", "medium", "high"].map(
    (risk) => evaluatePlan(textOf({ header: { ...base, risk } }), { policy: {} }).outcome,
  );
  assert.deepEqual(new Set(outcomes), new Set(["eligible"]));
});

test("a Spec plan is a split on the Factory path", () => {
  const header = JSON.parse(readFileSync(new URL("split-required.json", DIR), "utf8")).header;
  header.split = header.split.map((s) => ({ ...s, summary: "## Acceptance criteria\n- [ ] x" }));
  const result = evaluateFactoryPlan(textOf({ header }), { specPlan: true });
  assert.equal(result.outcome, "split_required");
});

test("a policy's own approval-required paths replace the defaults", () => {
  const header = JSON.parse(readFileSync(new URL("eligible.json", DIR), "utf8")).header;
  const policy = { approvalRequiredPaths: ["docs/**"] };
  assert.equal(evaluatePlan(textOf({ header }), { policy }).outcome, "approval_required");
});

test("an unreadable input never throws", () => {
  for (const bad of [undefined, null, 42, "", "```agent-kit-plan\n[]\n```"]) {
    const r = evaluatePlan(bad, {});
    assert.equal(r.replan, true);
  }
});

test("a null options or policy never throws", () => {
  const text = textOf({
    header: JSON.parse(readFileSync(new URL("eligible.json", DIR), "utf8")).header,
  });
  assert.equal(evaluatePlan(text, null).outcome, "eligible");
  assert.equal(evaluatePlan(text, { policy: null }).outcome, "eligible");
  assert.equal(evaluatePlan(text, { policy: { forbiddenPaths: "x" } }).outcome, "eligible");
});
