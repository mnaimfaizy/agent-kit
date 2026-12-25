// The publisher stays dormant and narrow: who imports it, what it imports,
// who calls its test factory, no process allowlist and no runner for the
// command, and nothing that invokes it. Static: it reads tracked files and
// starts nothing. A search of text does not prove that no route reaches the
// module; it fails on every route written in the tree's own files.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { allowedCommands } from "../cli/src/exec.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";

const MODULE = "cli/src/security/publisher.mjs";
const SUITES = /^scripts\/confidential-publisher[^/]*\.test\.mjs$/;
const CODE = /\.(m?[jt]sx?|c[jt]s|py|sh|ya?ml|json)$/;
const SKIP = new Set([".git", "node_modules", ".venv", ".claude"]);

function codeFiles(dir = ROOT) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...codeFiles(path));
    else if (entry.isFile() && CODE.test(entry.name))
      found.push(relative(ROOT, path).replaceAll("\\", "/"));
  }
  return found;
}

const FILES = codeFiles();
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const source = read(MODULE);

test("finds the code it searches", () => {
  assert.ok(FILES.includes(MODULE));
  assert.ok(FILES.includes("cli/src/cli.mjs"));
  assert.ok(FILES.length > 200);
});

test("nothing but cli/src/cli.mjs and the publisher's suites imports the module", () => {
  const naming = FILES.filter((f) => f !== MODULE).filter((f) =>
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'`][^"'`]*\/publisher\.mjs["'`]/.test(
      read(f),
    ),
  );
  assert.deepEqual(
    naming.filter((f) => f !== "cli/src/cli.mjs" && !SUITES.test(f)),
    [],
  );
  assert.ok(naming.includes("cli/src/cli.mjs"));
});

test("it imports Node built-ins, the security modules and the credential names only, nothing under factory/", () => {
  const imports = [...source.matchAll(/^import [\s\S]*? from "([^"]+)";$/gm)].map(([, f]) => f);
  assert.deepEqual(imports.filter((f) => !f.startsWith("node:")).sort(), [
    "../deep-scan/credential-names.mjs",
    "./audit-delivery.mjs",
    "./audit-transfer.mjs",
    "./confidential-destination.mjs",
    "./eligibility.mjs",
  ]);
  assert.ok(!imports.includes("node:child_process"), "it starts no process of its own");
  assert.ok(!/factory\//.test(source.replace(/^\/\/.*$/gm, "")), "nothing under factory/");
  assert.ok(!/\bimport\(/.test(source), "no dynamic import");
  assert.ok(!/process\.env\b/.test(source), "the environment comes from its caller");
  // `cause` is the delivery request's own field; no error is given one.
  const errors = source.replace('cause: "delivery"', "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bcause\s*[:,}]/.test(errors), "no error carries a cause");
});

test("nothing outside scripts/ and the module calls the test factory", () => {
  const naming = FILES.filter((f) => !f.startsWith("scripts/") && f !== MODULE).filter((f) =>
    /\bcreatePublisher\b/.test(read(f)),
  );
  assert.deepEqual(naming, []);
});

test("the command has no process allowlist, and cli.mjs builds no runner for it", () => {
  assert.throws(() => allowedCommands("security"), /no process allowlist/);
  const cli = read("cli/src/cli.mjs");
  const start = cli.indexOf('if (argv[0] === "security") {');
  assert.ok(start > 0);
  const end = cli.indexOf("return runSecurityPublish(", start);
  assert.ok(end > start);
  assert.ok(!cli.slice(start, end).includes("runnerFor"));
  const firstRunner = cli.indexOf("runnerFor(", cli.indexOf("export async function main("));
  assert.ok(end < firstRunner, "it returns before any runner is built");
});

test("USAGE and the CLI README list the command in one line as internal and dormant", () => {
  const usage = read("cli/src/cli.mjs").match(/^ {2}security {3}.*$/gm);
  assert.equal(usage?.length, 1);
  assert.match(usage[0], /internal/);
  assert.match(usage[0], /dormant/);
  const readme = read("cli/README.md")
    .split("\n")
    .filter((l) => l.includes("security publish"));
  assert.equal(readme.length, 1);
  assert.match(readme[0], /internal/);
  assert.match(readme[0], /dormant/);
});

test("no workflow, Caller, example or other command invokes it", () => {
  const naming = FILES.filter(
    (f) =>
      !f.startsWith("scripts/") &&
      f !== MODULE &&
      f !== "cli/src/cli.mjs" &&
      /security publish|runSecurityPublish/.test(read(f)),
  );
  assert.deepEqual(naming, []);
});
