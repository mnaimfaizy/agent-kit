import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const source = readFileSync(
  new URL("../cli/src/ci-recovery/contracts.mjs", import.meta.url),
  "utf8",
);

test("the contract module imports nothing, so it can reach no provider and no file", () => {
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\bimport\s*\(/);
  assert.doesNotMatch(source, /\brequire\s*\(/);
});

test("the contract module names no network, process, clock or file API", () => {
  for (const banned of [
    "fetch(",
    "process.",
    "Date.now",
    "new Date",
    "child_process",
    "node:fs",
    "writeFile",
    "XMLHttpRequest",
  ]) {
    assert.ok(!source.includes(banned), `${banned} found in contracts.mjs`);
  }
});

test("nothing outside the module imports it, so existing installations are unchanged", () => {
  const root = new URL("../cli/src/", import.meta.url);
  const users = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".mjs") && !e.parentPath.includes("ci-recovery"))
    // The one file that reads the stored recovery records for the report and the dashboard.
    .filter((e) => !(e.name === "recovery-load.mjs" && e.parentPath.endsWith("factory/report")))
    // The Factory's ci-repair Stage reads failed logs only through the one sanitiser, evidence.mjs.
    .filter((e) => !(e.parentPath.endsWith("factory/ci-repair") && e.name === "excerpts.mjs"))
    // Doctor's CI recovery checks and the doctor that calls them read the policy, never the contracts.
    .filter((e) => !(e.parentPath.endsWith("factory/doctor") && e.name === "ci-recovery.mjs"))
    .filter((e) => !(/cli\/src\/*$/.test(e.parentPath) && e.name === "doctor.mjs"))
    // The one file that asks the recovery adapter for the report on a failed verify.
    .filter((e) => !(e.parentPath.endsWith("cli/src/recovery") && e.name === "command.mjs"))
    .filter((e) => readFileSync(`${e.parentPath}/${e.name}`, "utf8").includes("ci-recovery/"));
  assert.deepEqual(users, []);
});
