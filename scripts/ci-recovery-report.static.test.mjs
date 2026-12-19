import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { buildReport } from "../cli/src/factory/report/build.mjs";
import { renderText } from "../cli/src/factory/report/render.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const importsOf = (source) => [...source.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
const FIXTURES = new URL("./fixtures/factory/report/", import.meta.url).pathname;

const READ_ONLY = [
  "../cli/src/ci-recovery/report.mjs",
  "../cli/src/factory/report/recovery-facts.mjs",
  "../cli/src/factory/report/recovery-figure.mjs",
  "../cli/src/factory/report/recovery-render.mjs",
  "../cli/src/factory/dashboard/recovery-panel.mjs",
];

test("the CI recovery report imports only readers and pure helpers, so it can start nothing", () => {
  const allowed = new Set([
    "../factory/report/recovery-figure.mjs",
    "./budget.mjs",
    "./evidence.mjs",
    "./incident.mjs",
    "./notify.mjs",
    "./proposal.mjs",
    "./remind.mjs",
  ]);
  const imports = importsOf(read("../cli/src/ci-recovery/report.mjs"));
  assert.deepEqual(
    imports.filter((i) => !allowed.has(i)),
    [],
  );
  for (const banned of [
    "recover",
    "publish",
    "corrective",
    "route",
    "isolate",
    "verify",
    "policy",
    "collect",
    "discover",
    "classify",
  ]) {
    assert.ok(
      !imports.some((i) => new RegExp(`/${banned}[-.]`).test(i)),
      `report.mjs must not import ${banned}`,
    );
  }
});

test("the report's own files name no network, process, clock, file or write API", () => {
  for (const file of READ_ONLY) {
    const source = read(file);
    for (const banned of [
      "fetch(",
      "process.",
      "Date.now",
      "new Date()",
      "child_process",
      "node:fs",
      "writeFile",
      "gh(",
      "runner(",
    ]) {
      assert.ok(!source.includes(banned), `${banned} found in ${file}`);
    }
  }
});

test("the factory side imports nothing from CI recovery, so existing installations stay as they are", () => {
  for (const file of READ_ONLY.filter((f) => f.includes("/factory/"))) {
    assert.doesNotMatch(read(file), /ci-recovery\//, file);
  }
  for (const file of ["build.mjs", "render.mjs"]) {
    assert.doesNotMatch(read(`../cli/src/factory/report/${file}`), /ci-recovery\//, file);
  }
  assert.doesNotMatch(read("../cli/src/factory/dashboard/model.mjs"), /ci-recovery\//);
});

test("every existing report fixture gives a report with no CI recovery section", () => {
  const files = readdirSync(FIXTURES).filter((n) => n.endsWith(".json"));
  assert.ok(files.length > 0);
  for (const name of files) {
    const fx = JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
    const report = buildReport(fx.read, {
      repo: "o/r",
      identity: "github-actions[bot]",
      now: Date.parse(fx.now),
      days: fx.days,
    });
    assert.equal("ci_recovery" in report, false, name);
    assert.doesNotMatch(renderText(report), /CI recovery/, name);
  }
});
