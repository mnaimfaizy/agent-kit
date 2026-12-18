// Implementation eligibility: identical plan fixtures go
// through the Normal path and the Factory path, and both must give the
// evaluator's one answer. A new surprise becomes a fixture, not a new `if`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { evaluateFactoryPlan } from "../cli/src/factory/checks/eligibility.mjs";
import { pathsTouching } from "../cli/src/plan/eligibility.mjs";
import { PLAN_OUTCOMES } from "../cli/src/plan/eligibility.mjs";
import { evaluatePlan } from "../cli/src/plan/evaluate.mjs";
import { pathMatchesGlob } from "../cli/src/factory/plan/risk.mjs";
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
  for (const outcome of PLAN_OUTCOMES) assert.ok(seen.has(outcome), `no fixture for ${outcome}`);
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
  const policy = { mode: "supervised", approvalRequiredPaths: ["docs/**"] };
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

// Every candidate path of up to four segments from a small alphabet.
const NAMES = [
  "a",
  ".env",
  ".git",
  "x.md",
  "workflows",
  ".github",
  "src",
  "index.mjs",
  "docs",
  "x.yml",
  "config",
  "secrets",
  "b",
  ".env.local",
  ".env.md",
  ".env.mjs",
  ".env.yml",
];
const UNIVERSE = [];
const grow = (prefix, depth) => {
  for (const name of NAMES) {
    const path = prefix ? `${prefix}/${name}` : name;
    UNIVERSE.push(path);
    if (depth > 1) grow(path, depth - 1);
  }
};
grow("", 4);
const GLOBS = ["**/.env", "**/.env.*", ".git/**", ".github/workflows/**", "secrets/**"];
const ALLOWED = [
  "docs/**",
  "docs/*",
  "docs/*.md",
  "**",
  "**/*",
  "*",
  "*.md",
  "src/*/index.mjs",
  "*/workflows/x.yml",
  ".github/*",
  ".github",
  ".git/config",
  "**/.git/**",
  "**/.env",
  "docs/**/*",
  "src/**/*.mjs",
  "a/*/b",
];

test("the glob check agrees with pathMatchesGlob over a universe of paths", () => {
  for (const glob of GLOBS) {
    for (const allowed of ALLOWED) {
      const folder = !/[*?]/.test(allowed.split("/").at(-1));
      const reach = UNIVERSE.some(
        (p) =>
          pathMatchesGlob(glob, p) &&
          (pathMatchesGlob(allowed, p) || (folder && pathMatchesGlob(`${allowed}/**`, p))),
      );
      const touched = pathsTouching([glob], [allowed]).length > 0;
      assert.equal(touched, reach, `${glob} against ${allowed}`);
    }
  }
});
