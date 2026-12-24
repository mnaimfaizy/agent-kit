// The binding script's source, read as a file: what it imports, which
// environment names it reads, which processes it starts and how, that it
// signals none, and that the helpers it copies from the verifier stay equal.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const SOURCE = read("./bind-cli-package.mjs");
const VERIFIER = read("./verify-cli-package.mjs");
const CODE = SOURCE.replace(/^\s*\/\/.*$/gm, "");

const IMPORTS = {
  "../cli/src/callers.mjs": ["findKitPins"],
  "../cli/src/checks/pins.mjs": ["checkPins"],
  "../cli/src/factory/doctor/files.mjs": ["cliPinsOf"],
  "../cli/src/kit-owned-paths.mjs": ["parseKitOwnedManifest"],
  "../cli/src/tags.mjs": ["versionForTag"],
  "./candidate-manifest.mjs": ["serialise"],
  "./verify-cli-package.mjs": ["Refusal", "checkPrefixPermissions", "execute", "readExpected"],
};

const imports = [...SOURCE.matchAll(/^import\s+([^;]*?)\s+from\s+"([^"]+)";/gms)].map((m) => ({
  clause: m[1],
  from: m[2],
}));

test("the script imports Node built-ins and the names the issue lists, alone", () => {
  const local = {};
  for (const { clause, from } of imports) {
    if (from.startsWith("node:")) continue;
    const names = /^\{([^}]*)\}$/s.exec(clause);
    assert.ok(names, `${from}: only named imports`);
    local[from] = names[1]
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean)
      .sort();
  }
  assert.deepEqual(local, IMPORTS);
  const all = [...SOURCE.matchAll(/^\s*import\b/gm)].length;
  assert.equal(all, imports.length, "an import the pattern did not read");
  assert.doesNotMatch(CODE, /\bimport\s*\(|\brequire\b|createRequire|\beval\b|new Function/);
  assert.doesNotMatch(CODE, /node:vm|node:worker_threads|node:cluster|node:module/);
  const os = imports.find((i) => i.from === "node:os");
  assert.equal(os?.clause, "{ constants }");
  assert.doesNotMatch(CODE, /\btmpdir\b/);
});

test("the script reads PATH and NODE_OPTIONS alone, and hands the CLI its environment whole", () => {
  const reads = [...CODE.matchAll(/process\.env\b(\.\w+)?/g)].map((m) => m[0]);
  assert.deepEqual(reads.sort(), ["process.env", "process.env.NODE_OPTIONS", "process.env.PATH"]);
  assert.match(CODE, /env: process\.env, stdio: "inherit"/);
});

test("the script starts process.execPath and git alone, npm only through the verifier", () => {
  const starts = [
    ...CODE.matchAll(/(?<![.\w])(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\(/g),
  ];
  assert.deepEqual(
    starts.map((m) => m[1]),
    ["spawnSync", "spawn"],
  );
  assert.match(
    CODE,
    /spawnSync\(\s*gitPath,\s*\["-c", "core\.fsmonitor=false", "--no-replace-objects", "--literal-pathspecs", \.\.\.args\],\s*\{\s*cwd,\s*env: childEnv\(home\),/,
  );
  assert.match(CODE, /const gitPath = onPath\("git"\);/);
  assert.match(
    CODE,
    /spawn\(process\.execPath, \[file, \.\.\.args\], \{\s*cwd,\s*env: process\.env,\s*stdio: "inherit",?\s*\}\)/,
  );
  assert.doesNotMatch(CODE, /shell:/);
  for (const name of ["npm", "npx", "agent-kit"]) {
    assert.doesNotMatch(CODE, new RegExp(`onPath\\("${name}"\\)`), name);
  }
  assert.match(CODE, /execute\(\[\s*"install",/);
  assert.equal([...CODE.matchAll(/\bexecute\(/g)].length, 3);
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
  for (const list of lists) assert.doesNotMatch(list, /--filters|--textconv|fetch|--git-dir/, list);
});

test("the script sends no signal, and ignores SIGINT and SIGTERM only once rule 4 has passed", () => {
  assert.doesNotMatch(CODE, /\.kill\(|process\.kill|process\.abort/);
  const ignore = CODE.indexOf(
    'for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => {});',
  );
  assert.ok(ignore > 0);
  assert.ok(ignore < CODE.indexOf('outcome: "started"'));
  assert.ok(CODE.indexOf("checkConsumer(git") < ignore);
  assert.equal([...CODE.matchAll(/process\.on\(/g)].length, 1);
});

// The text of a top-level `const NAME = ...;` or `function NAME(...) {...}`.
function definition(source, name) {
  const constant = new RegExp(`^const ${name} = [\\s\\S]*?;$`, "m").exec(source);
  if (constant) return constant[0];
  const start = source.search(new RegExp(`^function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, name);
  return source.slice(start, end + 2);
}

test("the helpers copied from the verifier are equal to its own", () => {
  for (const name of [
    "TEMP_ROOT",
    "SEARCH",
    "SEARCH_PATH",
    "childEnv",
    "onPath",
    "inWorkingTree",
  ]) {
    assert.equal(definition(SOURCE, name), definition(VERIFIER, name), name);
  }
  assert.equal(
    definition(SOURCE, "childEnv"),
    "const childEnv = (home) => ({ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined });",
  );
});

test("the option parser keeps the verifier's forms", () => {
  const ours = definition(SOURCE, "parseArgs");
  const theirs = definition(VERIFIER, "parseArgs");
  const loop = (text) =>
    /for \(let i = 0; i < rest\.length; i\+\+\) \{[\s\S]*?\n {2}\}\n/.exec(text)?.[0];
  assert.ok(loop(theirs));
  assert.equal(loop(ours), loop(theirs));
  const required = (text) =>
    /for \(const name of COMMANDS\[command\]\) \{[\s\S]*?\n {2}\}\n/.exec(text)?.[0];
  assert.equal(required(ours), required(theirs));
});

test("the record is opened once with wx and 0600, and holds only the keys of rule 5", () => {
  assert.match(CODE, /openSync\(path, "wx", 0o600\)/);
  assert.equal([...CODE.matchAll(/\bopenSync\(/g)].length, 1);
  assert.doesNotMatch(CODE, /writeFileSync/);
  const record = /const record = \{([\s\S]*?)\};/.exec(CODE)?.[1];
  assert.ok(record);
  const keys = [...record.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]).sort();
  assert.deepEqual(keys, [
    "after",
    "before",
    "consumer_commit",
    "outcome",
    "signal",
    "status",
    "tag",
    "use",
    "version",
  ]);
});
