import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { classify } from "../cli/src/ci-recovery/classify.mjs";

const dir = new URL("./fixtures/ci-recovery/classify/", import.meta.url);
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => [f, JSON.parse(readFileSync(new URL(f, dir), "utf8"))]);

test("the paired PR and base fixtures cover each required case", () => {
  assert.deepEqual(
    fixtures.map(([f]) => f),
    [
      "base-unavailable.json",
      "coincidental-name.json",
      "inherited.json",
      "lint-beside-inherited-test.json",
      "stale-base-lead.json",
    ],
  );
});

for (const [file, fx] of fixtures) {
  test(`${file}: ${fx.name}`, () => {
    const { findings, routes } = classify({ failures: fx.pr, base: fx.base });
    assert.equal(findings.length, fx.expect.length);
    fx.expect.forEach((want, i) => {
      assert.equal(findings[i].id, want.id);
      assert.equal(findings[i].category, want.category);
      assert.equal(findings[i].origin, want.origin);
      assert.equal(routes[i].destination, want.destination);
      assert.equal(routes[i].spendsAttempt, want.spendsAttempt);
      const suspected = findings[i].observations.find((o) => o.kind === "origin-suspected");
      assert.equal(suspected?.value, want.suspected);
    });
  });
}

test("the classifier imports only the contract and reaches no provider or file", () => {
  const source = readFileSync(
    new URL("../cli/src/ci-recovery/classify.mjs", import.meta.url),
    "utf8",
  );
  assert.deepEqual(source.match(/^import .*$/gm), [
    'import { CATEGORIES } from "./contracts.mjs";',
  ]);
  for (const banned of ["fetch(", "process.", "node:fs", "child_process"])
    assert.ok(!source.includes(banned), banned);
});

test("nothing in the Factory sweep reads the classifier until a later ticket opts in", () => {
  const sweep = readFileSync(
    new URL("../cli/src/factory/sweep/sweep-core.mjs", import.meta.url),
    "utf8",
  );
  assert.ok(!sweep.includes("ci-recovery/classify"));
});
