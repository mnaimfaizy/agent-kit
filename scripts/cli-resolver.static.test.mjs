// The resolver's source and the admission schema, read as files: what the
// resolver imports, the one environment variable it reads, how it starts git,
// the patterns it copies from the inventory suite, and the verifier files the
// snapshot region reads.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { VERIFIER_FILES } from "./cli-resolver.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const SOURCE = read("scripts/cli-resolver.mjs");
const SCHEMA = JSON.parse(read("scripts/candidate-admission.schema.json"));

const sample = () => ({
  version: 1,
  kind: "candidate-admission",
  manifest_sha256: "a".repeat(64),
  verifier_commit: "b".repeat(40),
  regions: ["plan-cli"],
  approver: "example-approver",
  expires: "2999-01-01T00:00:00Z",
  state: "admitted",
});

test("the admission schema allows its eight keys and no other", () => {
  assert.deepEqual(problems(SCHEMA, sample()), []);
  assert.deepEqual(SCHEMA.required, Object.keys(SCHEMA.properties));
  assert.deepEqual(Object.keys(SCHEMA.properties), Object.keys(sample()));
  assert.equal(SCHEMA.additionalProperties, false);
  assert.deepEqual(SCHEMA.properties.state.enum, ["admitted", "revoked"]);
  assert.notDeepEqual(problems(SCHEMA, { ...sample(), publish: true }), []);
  for (const key of Object.keys(sample())) {
    const copy = sample();
    delete copy[key];
    assert.notDeepEqual(problems(SCHEMA, copy), [], key);
  }
});

const specifiers = (source) =>
  [...source.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);

test("the resolver imports built-ins and the three named functions alone", () => {
  for (const s of specifiers(SOURCE)) {
    assert.ok(
      s.startsWith("node:") ||
        [
          "../cli/src/harness/custom/schema.mjs",
          "../cli/src/yaml-subset.mjs",
          "./candidate-manifest.mjs",
        ].includes(s),
      s,
    );
  }
  assert.match(
    SOURCE,
    /^import \{ problems \} from "\.\.\/cli\/src\/harness\/custom\/schema\.mjs";$/m,
  );
  assert.match(SOURCE, /^import \{ parseYamlSubset \} from "\.\.\/cli\/src\/yaml-subset\.mjs";$/m);
  assert.match(
    SOURCE,
    /^import \{ manifestProblem, serialise \} from "\.\/candidate-manifest\.mjs";$/m,
  );
  assert.doesNotMatch(SOURCE, /\bimport\s*\(|\brequire\b|createRequire|\beval\b|new Function/);
});

test("the resolver reads no environment variable but PATH, and never TMPDIR", () => {
  const reads = [...SOURCE.matchAll(/process\.env\b(\.\w+)?/g)].map((m) => m[0]);
  assert.deepEqual(reads, ["process.env.PATH"]);
  const code = SOURCE.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\btmpdir\b|node:os/);
});

test("the resolver starts git alone, as the verifier does, and git only reads", () => {
  const calls = [...SOURCE.matchAll(/spawnSync\(/g)];
  assert.equal(calls.length, 1);
  assert.match(SOURCE, /const gitPath = onPath\("git"\);/);
  assert.match(SOURCE, /\.filter\(\(folder\) => isAbsolute\(folder\)\)/);
  assert.match(
    SOURCE,
    /spawnSync\(\s*gitPath,\s*\["--no-replace-objects", "-c", "core\.fsmonitor=false", \.\.\.args\],\s*\{/,
  );
  assert.match(SOURCE, /env: childEnv\(home\),/);
  assert.match(
    SOURCE,
    /^const childEnv = \(home\) => \(\{ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined \}\);$/m,
  );
  const subcommands = [...SOURCE.matchAll(/\bgit\(\[\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(subcommands)].sort(), [
    "cat-file",
    "hash-object",
    "ls-files",
    "merge-base",
    "rev-parse",
  ]);
  assert.doesNotMatch(SOURCE, /"-w"|"--write"/);
});

test("the clock is read once", () => {
  const code = SOURCE.replace(/^\s*\/\/.*$/gm, "");
  assert.equal([...code.matchAll(/Date\.now\(\)/g)].length, 1);
  assert.doesNotMatch(code, /new Date\(\)|performance\.now/);
});

const pattern = (source, name) => {
  const m = new RegExp(`^const ${name} = (/.*/[a-z]*);$`, "m").exec(source);
  assert.ok(m, name);
  return m[1];
};

test("PIN_VERSION and LOGIN equal the inventory suite's", () => {
  const suite = read("scripts/cli-install-sites.static.test.mjs");
  for (const name of ["PIN_VERSION", "LOGIN"]) {
    assert.equal(pattern(SOURCE, name), pattern(suite, name), name);
  }
});

// The files a module loads: its relative imports and its `new URL("./…")` reads.
function loads(path) {
  const source = read(path);
  const rel = [
    ...specifiers(source).filter((s) => s.startsWith(".")),
    ...[...source.matchAll(/new URL\("(\.[^"]+)", import\.meta\.url\)/g)].map((m) => m[1]),
  ];
  // Repository paths are `/`-separated on every platform, Windows included.
  return rel.map((r) => posix.normalize(posix.join(posix.dirname(path), r)));
}

test("the five verifier files are what the verifier and the builder load", () => {
  const seen = new Set();
  const walk = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    if (path.endsWith(".mjs")) loads(path).forEach(walk);
  };
  walk("scripts/verify-cli-package.mjs");
  assert.deepEqual([...seen].sort(), [...VERIFIER_FILES].sort());
});

test("no module under cli/ imports the resolver, and the CLI archive does not hold it", () => {
  const walk = (dir) =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? e.name === "node_modules"
          ? []
          : walk(`${dir}/${e.name}`)
        : /\.[mc]?js$/.test(e.name)
          ? [`${dir}/${e.name}`]
          : [],
    );
  for (const path of walk("cli")) {
    assert.doesNotMatch(read(path), /cli-resolver/, path);
  }
  const files = JSON.parse(read("cli/package.json")).files ?? [];
  assert.ok(!files.some((f) => f.includes("scripts")), "cli/package.json files");
});
