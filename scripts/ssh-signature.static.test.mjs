// What the signature check loads, and who may name it, the signed files'
// module or a factory for suites. Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/security/ssh-signature.mjs";
const FILES = "cli/src/security/signed-files.mjs";
const TOOL = "scripts/signed-files.mjs";
const CODE = /\.(m?[jt]sx?|c[jt]s|py|sh|ya?ml|json|html)$/;
// Untracked trees: dependencies, environments, and other checkouts of this repository.
const SKIP = new Set([".git", "node_modules", ".venv", ".claude/worktrees"]);
const SUITE = /^scripts\/.*(\.test\.(mjs|py)|-fixtures\.mjs)$/;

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

const read = (path) => readFileSync(join(ROOT, path), "utf8");
const naming = (files, text) => files.filter((f) => f !== MODULE && read(f).includes(text));

test("the signature check takes node:crypto alone and reaches nothing else", () => {
  const source = read(MODULE);
  assert.deepEqual(
    // A bare import and a re-export load a module too.
    [...source.matchAll(/^(?:import|export)\b[^";=]*"([^"]+)";$/gm)].map(([, from]) => from),
    ["node:crypto"],
  );
  assert.doesNotMatch(
    source,
    /\bimport\s*\(|\brequire\b|\bprocess\b|\bfetch\s*\(|getBuiltinModule/,
  );
});

test("only the signed files' module and the maintainer's tool import the check", () => {
  const users = naming(
    codeFiles().filter((f) => !SUITE.test(f)),
    "ssh-signature.mjs",
  );
  const allowed = new Set([FILES, TOOL]);
  assert.deepEqual(
    users.filter((f) => !allowed.has(f)),
    [],
  );
});

// The tool's own file has the module's name, so the folder is part of the match.
const IMPORTS_FILES = /(?:security\/|\.\/)signed-files\.mjs/;
// The install-site inventory names the file of a line it lists, and runs nothing.
const INVENTORY = "scripts/cli-install-sites.json";

test("no Launcher, publisher or workflow imports the signed files' module", () => {
  const users = codeFiles().filter(
    (f) => !SUITE.test(f) && ![FILES, TOOL, INVENTORY].includes(f) && IMPORTS_FILES.test(read(f)),
  );
  assert.deepEqual(users, []);
});

const outsideScripts = () => {
  const files = codeFiles().filter((f) => !f.startsWith("scripts/") && f !== FILES);
  if (existsSync(join(ROOT, TOOL))) files.push(TOOL);
  return files;
};

test("nothing outside scripts/, nor the maintainer's tool, names a factory for suites", () => {
  assert.deepEqual(naming(outsideScripts(), "createSignatureCheck"), []);
  assert.deepEqual(naming(outsideScripts(), "createSignedFiles"), []);
});

test("only the maintainer's tool reads a file to be signed or one unproven", () => {
  const files = codeFiles().filter((f) => !SUITE.test(f) && f !== FILES && f !== TOOL);
  for (const name of [
    "readSessionToSign",
    "readApprovalToSign",
    "readSessionUnproven",
    "readApprovalUnproven",
  ]) {
    assert.deepEqual(naming(files, name), [], name);
  }
});

// The module of the signed files binds the build's check, so no key may come to
// it from anywhere else either.
test("the signed files' module reaches no source of a key, and binds the build's check", () => {
  const source = read(FILES);
  assert.doesNotMatch(
    source,
    /\bimport\s*\(|\brequire\b|\bprocess\b|\bfetch\s*\(|getBuiltinModule/,
  );
  assert.deepEqual(
    source.split("\n").filter((line) => /bind\(checkSignature\)|\} = bind\(/.test(line)),
    ["export const { readSession, readApproval } = bind(checkSignature);"],
  );
});

test("no tool outside a suite runs ssh-keygen", () => {
  // The two name it in words. One imports no process, and the other's one process is pinned.
  assert.deepEqual(
    naming(
      codeFiles().filter((f) => !SUITE.test(f)),
      "ssh-keygen",
    ).sort(),
    [TOOL],
  );
  assert.match(read(MODULE), /ssh-keygen/);
});
