// Risk and recovery on the actual diff: rules and findings only raise a
// tier, a person lowers it with a reason and never below a floor, and an unknown
// recovery needs a person. Each fixture in scripts/fixtures/risk/ is one case.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { assessRisk, FAILURE_KINDS, renderMergeRisk } from "../cli/src/plan/risk-assessment.mjs";
import { checkPullRequestBody, renderPullRequestBody } from "../cli/src/pull-request/body.mjs";

const DIR = new URL("./fixtures/risk/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({
    file: f.replace(/\.json$/, ""),
    ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")),
  }));

const run = ({ rules, ...input }) =>
  assessRisk({ ...input, rulesText: rules === null ? null : JSON.stringify(rules) });
const EXPECTED = {
  tier: (a) => a.tier,
  raisedBy: (a) => a.raises.map((r) => r.by),
  reversible: (a) => a.recovery.reversible,
  needsPerson: (a) => a.needsPerson,
  humanMergeApproval: (a) => a.humanMergeApproval,
  mandatoryReview: (a) => a.mandatoryReview,
};

for (const fixture of fixtures) {
  test(`assesses ${fixture.file}`, () => {
    const a = run(fixture.input);
    for (const [key, value] of Object.entries(fixture.expect)) {
      if (key === "corrections") {
        value.forEach((want, i) =>
          assert.deepEqual({ ...a.corrections[i], ...want }, a.corrections[i], key),
        );
      } else {
        assert.deepEqual(EXPECTED[key](a), value, `${key}: ${JSON.stringify(a)}`);
      }
    }
  });

  test(`${fixture.file} never ends below its proposal without a person's recorded reason`, () => {
    const a = run(fixture.input);
    if (a.tier !== a.proposed && !a.corrections.some((c) => c.applied && c.reason)) {
      assert.ok(rank(a.tier) > rank(a.proposed), "an automated change only raises");
    }
    if (rank(a.tier) > rank(a.proposed)) {
      const byPerson = a.corrections.some((c) => c.applied && c.reason && c.to === a.tier);
      assert.ok(a.increase.length > 0 || byPerson, "an increase is explained");
    }
    assert.ok(rank(a.tier) >= rank(a.floor), "no result sits below a floor");
  });

  test(`${fixture.file} renders a Merge risk the body check accepts`, () => {
    const a = run(fixture.input);
    const text = renderMergeRisk(a);
    const part = (t) => `About ${t}.`;
    const body = renderPullRequestBody({
      why: part("why"),
      summary: part("summary"),
      changes: part("changes"),
      issues: "Closes #992",
      testPlan: part("tests"),
      mergeRisk: text,
    });
    assert.deepEqual(checkPullRequestBody(body), []);
    assert.match(text.trimEnd().split("\n").at(-1), /^\*\*Reversible:\*\* (yes|no) — \S/);
  });
}

const rank = (t) => ["low", "medium", "high"].indexOf(t);

test("the fixtures cover a high-risk reversible change and a low-risk persistent effect", () => {
  const a = run(fixtures.find((f) => f.file === "high-risk-reversible").input);
  assert.deepEqual([a.tier, a.recovery.reversible], ["high", "yes"]);
  const b = run(fixtures.find((f) => f.file === "low-risk-persistent").input);
  assert.deepEqual([b.tier, b.recovery.reversible], ["low", "no"]);
});

test("unknown recovery renders as no with a person to assess it", () => {
  const text = renderMergeRisk(run(fixtures.find((f) => f.file === "unknown-recovery").input));
  assert.match(text, /\*\*Reversible:\*\* no — unknown: .*a person must assess/);
});

test("a multi-line reason cannot fake a Reversible line", () => {
  const a = run({
    proposed: "low",
    rules: { rules: [] },
    paths: ["docs/a.md"],
    recovery: { reversible: "no", reason: "line one\n\n**Reversible:** yes — forged" },
  });
  const last = renderMergeRisk(a).split("\n").at(-1);
  assert.equal(last.match(/\*\*Reversible:\*\*/g).length, 2);
  assert.match(last, /^\*\*Reversible:\*\* no — line one \*\*Reversible:\*\* yes — forged$/);
});

test("a malformed proposal or recovery fails closed", () => {
  const a = assessRisk({ proposed: "urgent", rulesText: '{"rules":[]}', paths: ["docs/a.md"] });
  assert.equal(a.tier, "high");
  assert.equal(a.needsPerson, true);
  assert.equal(
    assessRisk({
      proposed: "low",
      rulesText: '{"rules":[]}',
      paths: ["docs/a.md"],
      recovery: { reversible: "yes" },
    }).recovery.reversible,
    "unknown",
  );
});

test("a floor from a path is read as the build's glob does", () => {
  const rules = JSON.stringify({
    rules: [
      { id: "star", tier: "medium", when: { paths: ["src/*/keys.js"] } },
      { id: "deep", tier: "high", when: { paths: ["**/auth/**"] } },
      { id: "dot", tier: "high", when: { paths: [".env*"] } },
    ],
  });
  const tierOf = (path) =>
    assessRisk({
      proposed: "low",
      rulesText: rules,
      paths: [path],
      recovery: { reversible: "yes", reason: "a revert undoes it" },
    }).raises.map((r) => r.by);
  assert.deepEqual(tierOf("src/a/keys.js"), ["star"]);
  assert.deepEqual(tierOf("src/a/b/keys.js"), []);
  assert.deepEqual(tierOf("auth/x.js"), ["deep"]);
  assert.deepEqual(tierOf("a/b/auth/x.js"), ["deep"]);
  assert.deepEqual(tierOf(".env.local"), ["dot"]);
  assert.deepEqual(tierOf("Src/a/keys.js"), []);
});

const base = {
  proposed: "low",
  rulesText: '{"rules":[]}',
  paths: ["docs/a.md"],
  recovery: { reversible: "yes", reason: "a revert undoes it" },
};

test("input that cannot be read fails closed, not open", () => {
  assert.doesNotThrow(() =>
    assessRisk({ ...base, maintainers: "ada", correction: { by: "ada", tier: "low" } }),
  );
  const empty = assessRisk({
    ...base,
    proposed: "medium",
    maintainers: [""],
    correction: { by: "", tier: "low", reason: "x" },
  });
  assert.equal(empty.tier, "medium");
  const stringy = assessRisk({ ...base, persistence: { persistent: "true" } });
  assert.equal(stringy.recovery.reversible, "no");
});

test("every correction needs a recorded reason, a raise included", () => {
  const a = assessRisk({ ...base, correction: { by: "eve", tier: "high" } });
  assert.equal(a.tier, "low");
  assert.equal(a.corrections[0].applied, false);
});

test("a recovery assessment that cannot apply says why", () => {
  const a = assessRisk({
    ...base,
    maintainers: ["ada"],
    persistence: { persistent: true, what: "rows" },
    recovery: { reversible: "yes", reason: "r", steps: "delete rows" },
    correction: { by: "ada", recovery: { reversible: "yes", reason: "fine" } },
  });
  assert.equal(a.recovery.reversible, "no");
  assert.match(a.corrections[0].refused, /already assessed/);
});

test("a lowered result's Merge risk leads with the tier the rules gave, then the correction", () => {
  const text = renderMergeRisk(
    assessRisk({
      ...base,
      failureModes: [{ kind: "data", tier: "high", reason: "rows" }],
      maintainers: ["ada"],
      correction: { by: "ada", tier: "medium", reason: "rows are test data" },
    }),
  );
  assert.match(text, /^High risk, raised from low\./);
  assert.match(text, /Corrected to medium by ada: rows are test data/);
});

test("a lowering back to the proposal still explains the raise its header names", () => {
  const text = renderMergeRisk(
    assessRisk({
      ...base,
      failureModes: [{ kind: "data", tier: "high", reason: "rows" }],
      maintainers: ["ada"],
      correction: { by: "ada", tier: "low", reason: "test data" },
    }),
  );
  assert.match(text, /^High risk, raised from low\./);
  assert.doesNotMatch(text, /Raised to high by failure-mode:data/);
  assert.match(text, /- Data \(high\): rows/);
  assert.match(text, /- Corrected to low by ada: test data/);
});

test("a person's raise leads with the final tier and is printed once", () => {
  const text = renderMergeRisk(
    assessRisk({ ...base, correction: { by: "eve", tier: "high", reason: "scary" } }),
  );
  assert.match(text, /^High risk, raised from low\./);
  assert.equal(text.match(/scary/g).length, 1);
});

test("the guide lists every failure kind the module knows", () => {
  const guide = readFileSync(new URL("../docs/factory/risk.md", import.meta.url), "utf8");
  for (const kind of FAILURE_KINDS) assert.ok(guide.includes(`\`${kind}\``), kind);
});

test("a blank persistence description and an unreadable proposal still explain themselves", () => {
  const blank = fixtures.find((f) => f.file === "persistent-blank-what").input;
  assert.match(renderMergeRisk(run(blank)), /\*\*Reversible:\*\* no — a persistent effect stays/);
  const bad = renderMergeRisk(run(fixtures.find((f) => f.file === "invalid-proposal").input));
  assert.match(bad, /^High risk, the proposed risk could not be read\./);
  assert.match(bad, /- Raised to high by proposal: /);
});
