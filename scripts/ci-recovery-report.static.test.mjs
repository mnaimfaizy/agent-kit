import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { RECORD_KEYS } from "../cli/src/factory/report/recovery-load.mjs";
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

test("only the loader reaches from the factory into CI recovery, and only for the report model", () => {
  const dirs = ["../cli/src/factory/report/", "../cli/src/factory/dashboard/"];
  for (const d of dirs) {
    for (const name of readdirSync(new URL(d, import.meta.url)).filter((n) => n.endsWith(".mjs"))) {
      const names = /ci-recovery\//.test(read(`${d}${name}`));
      assert.equal(names, name === "recovery-load.mjs", `${d}${name}`);
    }
  }
  assert.deepEqual(
    importsOf(read("../cli/src/factory/report/recovery-load.mjs")).filter((i) =>
      i.includes("ci-recovery"),
    ),
    ["../../ci-recovery/report.mjs"],
  );
});

test("the loader reads files and never writes, follows a link or runs anything", () => {
  const source = read("../cli/src/factory/report/recovery-load.mjs");
  assert.match(source, /import \{ lstatSync, readdirSync, readFileSync \} from "node:fs"/);
  for (const banned of [
    "writeFile",
    "appendFile",
    "unlink",
    "rm(",
    "child_process",
    "spawn",
    "process.",
    "fetch(",
  ]) {
    assert.ok(!source.includes(banned), banned);
  }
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

test("the page names every record the loader reads, and the flags the usage text and pages list", () => {
  const page = read("../docs/factory/report.md");
  const listed = [...page.matchAll(/^\| `(\w+)` +\|/gm)].map((m) => m[1]);
  for (const key of RECORD_KEYS)
    assert.ok(listed.includes(key), `${key} is not in the page's table`);
  assert.deepEqual(
    listed.filter((k) => !RECORD_KEYS.includes(k)),
    [],
    "the page names a record the loader does not read",
  );
  for (const flag of ["--recovery-records", "--recovery-identity"]) {
    for (const file of [
      "../cli/src/cli.mjs",
      "../docs/factory/report.md",
      "../docs/factory/dashboard.md",
      "../cli/README.md",
    ]) {
      assert.ok(read(file).includes(flag), `${flag} missing from ${file}`);
    }
  }
});
