// The schema and the builder's source, read as files: what the schema allows,
// and which processes the builder may start.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { manifestProblem } from "./candidate-manifest.mjs";
import { SCHEMA_FILE, SCRIPT, sampleManifest } from "./candidate-manifest-fixtures.mjs";

const SCHEMA = JSON.parse(readFileSync(SCHEMA_FILE, "utf8"));
const SOURCE = readFileSync(SCRIPT, "utf8");

function objectSchemas(schema, path = "manifest", found = []) {
  if (schema.type === "object") found.push([path, schema]);
  for (const [key, sub] of Object.entries(schema.properties ?? {}))
    objectSchemas(sub, `${path}.${key}`, found);
  if (schema.items) objectSchemas(schema.items, `${path}[]`, found);
  for (const sub of schema.anyOf ?? []) objectSchemas(sub, path, found);
  return found;
}

test("the schema uses only the keywords cli/src/harness/custom/schema.mjs knows, at version 1", () => {
  assert.deepEqual(problems(SCHEMA, sampleManifest()), []);
  assert.deepEqual(SCHEMA.properties.version, { enum: [1] });
  assert.deepEqual(SCHEMA.required, ["version", "subject", "build"]);
});

test("every object in the schema allows no key it does not define", () => {
  const objects = objectSchemas(SCHEMA);
  assert.ok(objects.length > 20);
  for (const [path, schema] of objects) {
    assert.equal(schema.additionalProperties, false, path);
    assert.ok(schema.properties, path);
    assert.equal(schema.propertyNames, undefined, path);
  }
});

test("the schema has no approval, reviewer, CI, tag, publication or qualification property", () => {
  const names = objectSchemas(SCHEMA).flatMap(([, s]) => Object.keys(s.properties));
  for (const name of names) {
    assert.doesNotMatch(
      name,
      /approv|review|accept|^ci$|_ci$|^ci_|check|tag|publi|release|qualif|sign|attest|protect/i,
      name,
    );
  }
});

test("an unknown key at each level of a manifest breaks the schema, for both validators", () => {
  const sample = sampleManifest();
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.flatMap((item, i) => walk(item, [...path, i]));
    if (typeof value !== "object" || value === null) return [];
    return [path, ...Object.entries(value).flatMap(([k, v]) => walk(v, [...path, k]))];
  };
  const places = walk(sample, []);
  assert.ok(places.length > 25, String(places.length));
  for (const place of places) {
    const copy = sampleManifest();
    place.reduce((at, key) => at[key], copy).unexpected = true;
    assert.notDeepEqual(problems(SCHEMA, copy), [], place.join("."));
    assert.notEqual(manifestProblem(copy), null, place.join("."));
  }
});

const importSpecifiers = [...SOURCE.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);

test("the builder imports Node built-ins alone, statically", () => {
  assert.ok(importSpecifiers.length >= 6);
  for (const specifier of importSpecifiers) assert.match(specifier, /^node:/);
  assert.doesNotMatch(SOURCE, /\bimport\s*\(/);
  assert.doesNotMatch(SOURCE, /\brequire\b/);
  assert.doesNotMatch(
    SOURCE,
    /createRequire|\beval\b|new Function|node:vm|node:worker_threads|node:cluster/,
  );
  assert.match(SOURCE, /^import \{ spawnSync \} from "node:child_process";$/m);
});

test("the builder starts only git, and npm only as npm pack with the options of rule 2", () => {
  const calls = [...SOURCE.matchAll(/spawnSync\(/g)];
  assert.equal(calls.length, 2);
  assert.match(SOURCE, /spawnSync\(GIT, \["-c", "core\.fsmonitor=false", \.\.\.args\]/);
  assert.match(SOURCE, /^const GIT = onPath\("git"\);$/m);
  assert.match(SOURCE, /const path = onPath\("npm"\);/);
  assert.match(SOURCE, /\.filter\(\(folder\) => isAbsolute\(folder\)\)/);
  const npm = /spawnSync\(\s*npm\.path,\s*\[([\s\S]*?)\],\s*\{([^}]*)\}/.exec(SOURCE);
  assert.ok(npm, "the npm call");
  assert.match(npm[1].trim(), /^"pack",\s*\.\.\.NPM_PACK_OPTIONS,/);
  for (const option of ["--userconfig=", "--globalconfig=", "--cache=", "--logs-max=0"]) {
    assert.ok(npm[1].includes(option), option);
  }
  assert.match(npm[2], /env: \{ PATH: SEARCH_PATH, HOME: home $/);
  const options = /const NPM_PACK_OPTIONS = \[([^\]]*)\];/.exec(SOURCE)[1];
  assert.deepEqual(JSON.parse(`[${options.trim().replace(/,$/, "")}]`), [
    "--ignore-scripts",
    "--offline",
    "--no-update-notifier",
    "--workspaces=false",
  ]);
  assert.match(SOURCE, /env\.GIT_NO_REPLACE_OBJECTS = "1";/);
  assert.match(SOURCE, /env\.PATH = SEARCH_PATH;/);
  assert.match(SOURCE, /if \(!key\.startsWith\("GIT_"\)\) env\[key\] = value;/);
});

test("no argument list holds publish, push, tag, gh or docker, and git runs only reading commands", () => {
  const literals = [...SOURCE.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]);
  for (const word of ["publish", "push", "tag", "gh", "docker"]) {
    assert.ok(!literals.includes(word), word);
    assert.ok(!literals.some((l) => l.startsWith(`${word} `) || l.startsWith(`--${word}`)), word);
  }
  const commands = [
    ...SOURCE.matchAll(/\bgit(?:Text)?\(\s*[\w.()]+,\s*\[\s*"([^"]+)"(?:,\s*"([^"]+)")?/g),
  ].map((m) => (m[1].startsWith("--") && m[1] !== "--version" ? m[2] : m[1]));
  const subcommands = [
    ...new Set([...commands, ...[...SOURCE.matchAll(/"check-attr"/g)].map(() => "check-attr")]),
  ];
  assert.ok(subcommands.length >= 7);
  for (const command of subcommands) {
    assert.ok(
      [
        "--version",
        "rev-parse",
        "config",
        "for-each-ref",
        "ls-tree",
        "cat-file",
        "check-attr",
        "status",
        "ls-files",
      ].includes(command),
      command,
    );
  }
});
