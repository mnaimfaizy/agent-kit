// The Start proof stays dormant and narrow: who imports it, what it imports,
// the one address it asks, the fixed words it refuses with, and that one
// workflow alone invokes the command. Static: it reads tracked files and starts
// nothing, so it fails on a route written in the tree's own files and proves no more.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { REASONS } from "./start-proof-fixtures.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/security/start-proof.mjs";
const SUITES = /^scripts\/start-proof[^/]*\.mjs$/;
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
const code = source.replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");

test("finds the code it searches", () => {
  assert.ok(FILES.includes(MODULE));
  assert.ok(FILES.includes("cli/src/cli.mjs"));
  assert.ok(FILES.length > 200);
});

test("nothing but the command, the Launcher and its own suites names the module", () => {
  const naming = FILES.filter((f) => f !== MODULE && /start-proof\.mjs/.test(read(f)));
  assert.deepEqual(
    naming.filter((f) => !SUITES.test(f)),
    ["cli/src/cli.mjs", "cli/src/stage.mjs"],
  );
});

test("it imports Node built-ins and the repeated-key walk only, and starts nothing", () => {
  const imports = [...source.matchAll(/^import [\s\S]*? from "([^"]+)";$/gm)].map(([, f]) => f);
  assert.deepEqual(imports.sort(), ["./repeated-key.mjs", "node:crypto", "node:fs", "node:path"]);
  assert.doesNotMatch(code, /\bimport\(|\brequire\(/, "no other way to load a module");
  assert.doesNotMatch(code, /process\.|globalThis|console\./, "its caller gives the environment");
  assert.doesNotMatch(code, /unlink|rmSync|writeFile/, "it changes no file");
});

test("it asks one constant address, once, and never follows a redirect", () => {
  assert.match(code, /^const ISSUER = "https:\/\/token\.actions\.githubusercontent\.com";$/m);
  assert.match(code, /^const KEYS_URL = `\$\{ISSUER\}\/\.well-known\/jwks`;$/m);
  assert.equal(code.match(/https?:\/\//g).length, 1);
  assert.equal(code.match(/\bfetch\(/g).length, 1);
  assert.match(code, /\bfetch\(KEYS_URL, \{[^}]*\}[^}]*redirect: "error"/);
});

test("every reason it can refuse with is a fixed word on its list", () => {
  const words = new Set(["internal"]);
  const passed = new Set();
  for (const [, reason] of code.matchAll(/\brefuse\(([^()]*)\)/g)) {
    const word = /^"([a-z-]+)"$/.exec(reason);
    if (word) words.add(word[1]);
    else passed.add(reason);
  }
  const needs = [...code.matchAll(/^\s*(?:if \(.*\) )?need\((.*)\);$/gm)];
  assert.equal(needs.length, code.match(/\bneed\(/g).length, "each need is a line of its own");
  for (const [, args] of needs) {
    const word = /, "([a-z-]+)"$/.exec(args);
    assert.ok(word, "a need ends in a fixed word");
    words.add(word[1]);
  }
  assert.deepEqual([...passed], ["reason"], "only `need` passes one on");
  assert.deepEqual([...words].sort(), [...REASONS].sort());
  assert.match(code, /error instanceof Refusal \? error\.reason : "internal"/);
});

test("the shipped command takes no clock and no late start from its caller", () => {
  const cli = read("cli/src/cli.mjs");
  const calls = [...cli.matchAll(/\brunStartCheck\(([^;]*)\);/g)].map(([, args]) => args);
  assert.deepEqual(calls, ["options, { env: io.env ?? process.env, stdout, fetch }"]);
  assert.doesNotMatch(cli, /lateStart|checkStartToken/);
  const command = code.slice(code.indexOf("export async function runStartCheck("));
  assert.doesNotMatch(command, /lateStart/, "start-check takes no expired token");
  const bin = read("cli/bin/agent-kit.mjs");
  assert.doesNotMatch(bin, /\bfetch\b/, "the bin passes no fetch");
  const late = FILES.filter((f) => !f.startsWith("scripts/") && /lateStart: /.test(read(f)));
  assert.deepEqual(late, ["cli/src/stage.mjs"], "only the Launcher takes a late start");
});

test("one workflow invokes it, and no other workflow, Caller, example or command", () => {
  const naming = FILES.filter(
    (f) => !f.startsWith("scripts/") && /start-check|runStartCheck/.test(read(f)),
  );
  assert.deepEqual(naming.sort(), [
    ".github/workflows/security-confidential-reusable.yml",
    "cli/src/cli.mjs",
    MODULE,
  ]);
});

test("the help names it as internal", () => {
  const cli = read("cli/src/cli.mjs");
  assert.match(cli, /\n {13}security start-check: internal, run by a workflow no Caller uses/);
});
