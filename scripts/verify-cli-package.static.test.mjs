// The release schema and the verifier's source, read as files: what the
// schema allows, what the verifier imports, and which processes it starts
// with which arguments and environment.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const SCHEMA = JSON.parse(read("./cli-package-expected.schema.json"));
const SOURCE = read("./verify-cli-package.mjs");
const BUILDER = read("./candidate-manifest.mjs");

const SHA = "a".repeat(64);
const sampleRelease = () => ({
  version: 1,
  kind: "release",
  product: { name: "fixture-cli", version: "0.0.1", engines: [{ name: "node", range: ">=22" }] },
  tag: "v0.0.1",
  repository: { object_format: "sha1", commit: "c".repeat(40), tree: "d".repeat(40) },
  archive: { sha256: SHA, sha512: `sha512-${"A".repeat(86)}==` },
  archive_expected: [
    { path: "package/package.json", type: "file", mode: "0644", sha256: SHA, size: 2 },
  ],
  archive_transformations: [{ path: "package/bin/x.mjs", transformation: "bin-may-be-executable" }],
});

function objectSchemas(schema, path = "release", found = []) {
  if (schema.type === "object") found.push([path, schema]);
  for (const [key, sub] of Object.entries(schema.properties ?? {})) {
    objectSchemas(sub, `${path}.${key}`, found);
  }
  if (schema.items) objectSchemas(schema.items, `${path}[]`, found);
  return found;
}

test("the schema is version 1 of kind release, in the keywords schema.mjs knows", () => {
  assert.deepEqual(problems(SCHEMA, sampleRelease()), []);
  assert.deepEqual(SCHEMA.properties.version, { enum: [1] });
  assert.deepEqual(SCHEMA.properties.kind, { enum: ["release"] });
  assert.deepEqual(SCHEMA.required, [
    "version",
    "kind",
    "product",
    "tag",
    "repository",
    "archive",
    "archive_expected",
    "archive_transformations",
  ]);
});

test("every object in the schema allows no key it does not define", () => {
  const objects = objectSchemas(SCHEMA);
  assert.equal(objects.length, 7);
  for (const [path, schema] of objects) {
    assert.equal(schema.additionalProperties, false, path);
    assert.ok(schema.properties, path);
    assert.deepEqual(schema.required, Object.keys(schema.properties), path);
  }
});

test("the schema has no approval, reviewer, acceptance or result property", () => {
  const names = objectSchemas(SCHEMA).flatMap(([, s]) => Object.keys(s.properties));
  for (const name of names) {
    assert.doesNotMatch(name, /approv|review|accept|result|qualif|sign|attest|status|pass/i, name);
  }
});

test("an unknown key at each level of a release file breaks the schema", () => {
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.flatMap((item, i) => walk(item, [...path, i]));
    if (typeof value !== "object" || value === null) return [];
    return [path, ...Object.entries(value).flatMap(([k, v]) => walk(v, [...path, k]))];
  };
  const places = walk(sampleRelease(), []);
  assert.equal(places.length, 7);
  for (const place of places) {
    const copy = sampleRelease();
    place.reduce((at, key) => at[key], copy).approved = true;
    assert.notDeepEqual(problems(SCHEMA, copy), [], place.join("."));
  }
});

const listOf = (source, name) => {
  const body = new RegExp(`^const ${name} = \\[([^\\]]*)\\];`, "m").exec(source)?.[1];
  assert.ok(body, name);
  return JSON.parse(`[${body.trim().replace(/,$/, "")}]`);
};

test("the dependency fields and install hooks equal the builder's", () => {
  for (const name of ["DEP_FIELDS", "HOOKS"]) {
    assert.deepEqual(listOf(SOURCE, name), listOf(BUILDER, name), name);
  }
  assert.equal(listOf(SOURCE, "HOOKS").length, 7);
});

const specifiers = [...SOURCE.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);

test("the verifier imports built-ins, the builder's four functions and schema.mjs alone", () => {
  for (const specifier of specifiers) {
    assert.ok(
      specifier.startsWith("node:") ||
        specifier === "./candidate-manifest.mjs" ||
        specifier === "../cli/src/harness/custom/schema.mjs",
      specifier,
    );
  }
  assert.ok(specifiers.filter((s) => s.startsWith("node:")).length >= 5);
  assert.match(
    SOURCE,
    /^import \{ compareArchive, manifestProblem, readArchive, serialise \} from "\.\/candidate-manifest\.mjs";$/m,
  );
  assert.match(
    SOURCE,
    /^import \{ problems \} from "\.\.\/cli\/src\/harness\/custom\/schema\.mjs";$/m,
  );
  assert.doesNotMatch(SOURCE, /\bimport\s*\(/);
  assert.doesNotMatch(SOURCE, /\brequire\b/);
  assert.doesNotMatch(
    SOURCE,
    /createRequire|\beval\b|new Function|node:vm|node:worker_threads|node:cluster/,
  );
  // The record compares each of these with the verifier's own commit.
  const loaded = (source) =>
    [...source.matchAll(/(?:from|new URL\()\s*"(\.[^"]+)"/g)].map((m) => m[1]);
  const files = [...loaded(SOURCE), ...loaded(BUILDER)].map((path) =>
    new URL(path, "file:///scripts/").pathname.slice(1),
  );
  assert.deepEqual(
    [...new Set(["scripts/verify-cli-package.mjs", ...files])].sort(),
    listOf(SOURCE, "LOADED").sort(),
  );
  assert.deepEqual(
    [
      "scripts/candidate-manifest.mjs",
      ...loaded(BUILDER).map((path) => path.replace("./", "scripts/")),
    ],
    listOf(BUILDER, "LOADED"),
  );
  // schema.mjs has no imports of its own, so nothing else under cli/ loads.
  assert.doesNotMatch(read("../cli/src/harness/custom/schema.mjs"), /^\s*import\b|\brequire\(/m);
});

test("the verifier reads no environment variable but PATH, and never TMPDIR", () => {
  const reads = [...SOURCE.matchAll(/process\.env\b(\.\w+)?/g)].map((m) => m[0]);
  assert.deepEqual(reads, ["process.env.PATH"]);
  const code = SOURCE.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\btmpdir\b|node:os/);
});

test("the verifier starts npm only as npm install with the options of 5, and git", () => {
  const calls = [...SOURCE.matchAll(/spawnSync\(/g)];
  assert.equal(calls.length, 2);
  assert.match(SOURCE, /const npm = findNpm\(\);/);
  assert.match(SOURCE, /const path = onPath\("npm"\);/);
  assert.match(SOURCE, /const gitPath = onPath\("git"\);/);
  assert.match(SOURCE, /\.filter\(\(folder\) => isAbsolute\(folder\)\)/);
  const npm = /spawnSync\(\s*npm,\s*\[([\s\S]*?)\],\s*\{([\s\S]*?)\},?\s*\);/.exec(SOURCE);
  assert.ok(npm, "the npm call");
  assert.match(
    npm[1].trim(),
    /^"install",\s*"--global",\s*"--prefix",\s*prefix,\s*\.\.\.NPM_INSTALL_OPTIONS,/,
  );
  for (const option of ["--userconfig=", "--globalconfig=", "--cache=", '"--logs-max=0"']) {
    assert.ok(npm[1].includes(option), option);
  }
  assert.match(npm[1].trim(), /archive,$/);
  assert.match(npm[2], /cwd: temp,/);
  assert.match(npm[2], /env: childEnv\(home\),/);
  assert.match(npm[2], /stdio: "ignore"/);
  assert.deepEqual(listOf(SOURCE, "NPM_INSTALL_OPTIONS"), [
    "--ignore-scripts",
    "--offline",
    "--no-audit",
    "--no-fund",
    "--no-update-notifier",
  ]);
  assert.match(SOURCE, /process\.umask\(0o022\)/);
  const git =
    /spawnSync\(\s*gitPath,\s*\["-c", "core\.fsmonitor=false", \.\.\.trusted, "--no-replace-objects", \.\.\.args\],\s*\{([\s\S]*?)\},?\s*\);/.exec(
      SOURCE,
    );
  assert.ok(git, "the git call");
  assert.match(git[1], /env: childEnv\(home\),/);
  // Nothing is added but the one folder a caller has judged, and never `*`.
  assert.match(
    SOURCE,
    /^  const trusted = safeDirectory === undefined \? \[\] : \["-c", `safe\.directory=\$\{safeDirectory\}`\];$/m,
  );
  assert.equal([...SOURCE.matchAll(/safe\.directory=/g)].length, 1);
  assert.match(
    SOURCE,
    /^const childEnv = \(home\) => \(\{ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined \}\);$/m,
  );
});

test("no argument list holds publish, push, tag, gh or docker, and git only reads", () => {
  const literals = [...SOURCE.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]);
  for (const word of ["publish", "push", "tag", "gh", "docker"]) {
    assert.ok(!literals.includes(word), word);
    assert.ok(!literals.some((l) => l.startsWith(`${word} `) || l.startsWith(`--${word}`)), word);
  }
  const subcommands = [
    ...SOURCE.matchAll(
      /\b(?:git|read)\(\[\s*(?:\.\.\.off,\s*)?(?:"--no-optional-locks",\s*)?"([^"]+)"/g,
    ),
  ].map((m) => m[1]);
  assert.deepEqual([...new Set(subcommands)].sort(), [
    "cat-file",
    "config",
    "ls-files",
    "rev-parse",
    "status",
  ]);
});

test("the status file is the one new read, and only --owner root reaches it", () => {
  assert.deepEqual(
    [...SOURCE.matchAll(/"(\/(?:proc|sys|etc|opt)[^"]*)"/g)].map((m) => m[1]),
    ["/proc/self/status"],
  );
  assert.deepEqual(
    [...SOURCE.matchAll(/(?<!function )\bcheckRootOwned\(\[([^\]]*)\]/g)].map((m) => m[1]),
    ["prefix, CHECKOUT", "found"],
  );
  assert.equal([...SOURCE.matchAll(/(?<!function )\bcheckRootPlace\(/g)].length, 1);
  assert.match(SOURCE, /^  else checkRootPlace\(options\.prefix, hooks\);$/m);
});
