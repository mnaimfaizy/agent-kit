// The comparison module's source, read as a file: what it imports, that it
// starts no process and reads no environment, and that it asks git to read only.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SOURCE = readFileSync(
  fileURLToPath(new URL("./consumer-compatibility.mjs", import.meta.url)),
  "utf8",
);
const CODE = SOURCE.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");

const IMPORTS = {
  "node:fs": ["realpathSync"],
  "../cli/src/callers.mjs": ["findKitPins"],
  "../cli/src/checks/pins.mjs": ["checkPins"],
  "../cli/src/factory/doctor/files.mjs": ["cliPinsOf"],
  "../cli/src/kit-owned-paths.mjs": ["parseKitOwnedManifest"],
  "../cli/src/tags.mjs": ["versionForTag"],
};

test("the module imports these names alone", () => {
  const imports = [...SOURCE.matchAll(/^import\s+\{([^}]*)\}\s+from\s+"([^"]+)";/gms)];
  const found = Object.fromEntries(
    imports.map((m) => [
      m[2],
      m[1]
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean),
    ]),
  );
  assert.deepEqual(found, IMPORTS);
  assert.equal([...SOURCE.matchAll(/^\s*import\b/gm)].length, imports.length);
  assert.doesNotMatch(CODE, /\bimport\s*\(|\brequire\b|createRequire|\beval\b|new Function/);
});

test("the module starts no process, sends no signal and reads no environment", () => {
  assert.doesNotMatch(CODE, /child_process|(?<![.\w])(?:spawn|spawnSync|exec|execSync|fork)\(/);
  assert.doesNotMatch(CODE, /\bprocess\b|node:os|\btmpdir\b/);
});

test("git only reads: rev-parse, cat-file, ls-tree and config", () => {
  const subcommands = [...CODE.matchAll(/\bgit\(\w+, \[\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(subcommands.length >= 10);
  assert.deepEqual([...new Set(subcommands)].sort(), [
    "cat-file",
    "config",
    "ls-tree",
    "rev-parse",
  ]);
  const lists = [...CODE.matchAll(/\bgit\(\w+, \[([^\]]*)\]/g)].map((m) => m[1]);
  assert.equal(lists.length, subcommands.length);
  assert.equal([...CODE.matchAll(/\bgit\((?!git\b)/g)].length, subcommands.length);
  for (const list of lists) assert.doesNotMatch(list, /--filters|--textconv|fetch|--git-dir/, list);
});
