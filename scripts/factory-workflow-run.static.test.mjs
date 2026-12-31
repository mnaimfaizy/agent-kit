// The run reader stays dormant and reads only: nothing outside its own suites
// imports it, it imports nothing, and it holds no write, process or network.
// Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/factory/security/workflow-run.mjs";
const CODE = /\.(m?[jt]sx?|c[jt]s|py|sh|ya?ml|json|html)$/;
// Untracked trees: dependencies, environments, and other checkouts of this repository.
const SKIP = new Set([".git", "node_modules", ".venv", ".claude/worktrees"]);
const read = (path) => readFileSync(join(ROOT, path), "utf8");

function codeFiles(dir = ROOT) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const name = relative(ROOT, path).replaceAll("\\", "/");
    if (SKIP.has(entry.name) || SKIP.has(name)) continue;
    if (entry.isDirectory()) found.push(...codeFiles(path));
    else if (entry.isFile() && CODE.test(entry.name)) found.push(name);
  }
  return found;
}

test("only the evidence module, the bundle, its suites and their fixtures name the module or its reader", () => {
  const users = codeFiles().filter((f) => {
    if (f === MODULE) return false;
    const text = read(f);
    return /[/"'`]workflow-run\.mjs/.test(text) || text.includes("readWorkflowRun");
  });
  assert.deepEqual(users.sort(), [
    ".github/agent-factory/sweep.mjs",
    "cli/src/factory/security/evidence.mjs",
    "scripts/factory-security-evidence.static.test.mjs",
    "scripts/factory-workflow-run-missing.test.mjs",
    "scripts/factory-workflow-run-positive.test.mjs",
    "scripts/factory-workflow-run.static.test.mjs",
    "scripts/workflow-run-fixtures.mjs",
  ]);
});

test("the module imports nothing and exports its reader alone", () => {
  const source = read(MODULE);
  assert.ok(!/\bimport\b|\brequire\b/.test(source.replace(/\/\*\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
  assert.deepEqual(
    [...source.matchAll(/^export (.+?)[({=]/gm)].map((m) => m[1]),
    ["function readWorkflowRun"],
  );
});

test("the module has one call, a GET, and no clock, process, network, log or write", () => {
  const source = read(MODULE);
  assert.equal(source.split("gh([").length, 2);
  assert.match(source, /gh\(\[\s*"api",\s*"--method",\s*"GET",/);
  for (const banned of [
    `"-X"`,
    `"POST"`,
    `"PATCH"`,
    `"PUT"`,
    `"DELETE"`,
    "graphql",
    "fetch(",
    "process.",
  ]) {
    assert.ok(!source.includes(banned), `${banned} in the module`);
  }
  for (const banned of [
    "console.",
    "Date.now",
    "new Date",
    "globalThis",
    "/statuses",
    "check-runs",
  ]) {
    assert.ok(!source.includes(banned), `${banned} in the module`);
  }
});
