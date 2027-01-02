// The host reader reads only: outside its own suites the engine host alone
// imports it, it takes its checks from the modules that hold them, and it holds
// no write, process or network. Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/factory/security/host-run.mjs";
const CODE = /\.(m?[jt]sx?|c[jt]s|py|sh|ya?ml|json)$/;
// Untracked trees: dependencies, environments, and other checkouts of this repository.
const SKIP = new Set([".git", "node_modules", ".venv", ".claude/worktrees"]);
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const source = read(MODULE);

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

test("only the engine host, its suites and their fixtures name the module or its reader", () => {
  const users = codeFiles().filter((f) => {
    if (f === MODULE) return false;
    const text = read(f);
    return /[/"'`]host-run\.mjs/.test(text) || text.includes("readHostRun");
  });
  assert.deepEqual(users.sort(), [
    "cli/src/factory/run/command.mjs",
    "scripts/factory-host-run-adverse.int.test.mjs",
    "scripts/factory-host-run-positive.int.test.mjs",
    "scripts/factory-host-run.static.test.mjs",
    "scripts/factory-security-evidence-host.int.test.mjs",
    "scripts/factory-security-evidence.static.test.mjs",
    "scripts/host-run-fixtures.mjs",
    "scripts/local-publisher.static.test.mjs",
  ]);
});

test("the module exports its reader alone, and takes only what reads and compares", () => {
  assert.deepEqual(
    [...source.matchAll(/^export (.+?)[({=]/gm)].map((m) => m[1]),
    ["function readHostRun"],
  );
  const imports = [...source.matchAll(/^import \{([^}]*)\} from "([^"]+)";$/gm)];
  assert.deepEqual(
    Object.fromEntries(imports.map(([, names, from]) => [from, names.match(/\w+/g)])),
    {
      "node:path": ["isAbsolute", "join"],
      "../../security/local-request.mjs": [
        "FILE_MODE",
        "isReceipt",
        "permissions",
        "receiptFits",
        "requestName",
        "sharedFolder",
      ],
      "../run/confidential-record.mjs": [
        "isRecord",
        "MAX_JSON",
        "parsed",
        "present",
        "readPlainFile",
        "readRecord",
      ],
      "./host-package-proof.mjs": ["packageProof"],
    },
  );
  assert.equal(source.match(/^import\b/gm).length, imports.length);
});

test("the module has no clock, process, network, log or write", () => {
  for (const banned of ["process.", "fetch(", "console.", "Date.now", "globalThis", "Sync("]) {
    assert.ok(!source.includes(banned), `${banned} in the module`);
  }
});

test("the package proof is the reader's alone, and only reads", () => {
  const proof = read("cli/src/factory/security/host-package-proof.mjs");
  const users = codeFiles().filter((f) => /from "[^"]*host-package-proof\.mjs"/.test(read(f)));
  assert.deepEqual(users.sort(), [MODULE, "scripts/factory-host-run-missing.int.test.mjs"]);
  assert.deepEqual(
    [...proof.matchAll(/^export (.+?)[({=]/gm)].map((m) => m[1]),
    ["function packageProof"],
  );
  for (const banned of ["process.", "fetch(", "console.", "Date.now", "globalThis"]) {
    assert.ok(!proof.includes(banned), `${banned} in the module`);
  }
  // The one read at the module's start is of its own schema.
  assert.deepEqual(proof.match(/\b\w+Sync\(/g), ["readFileSync("]);
});
