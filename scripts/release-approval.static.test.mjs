// The tool's source and schema, read as text: what it loads, the one program
// it may start and how, the copies it keeps, and who else may name a set.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { TIME_PATTERN } from "../cli/src/security/signed-files.mjs";
import { VERIFIER_FILES } from "./cli-resolver.mjs";
import { NAME, SET_FILES, TOOL_FILES, VERIFIER_PATHS } from "./release-approval-fixtures.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const TOOL = read(TOOL_FILES[0]);
const SCHEMA = JSON.parse(read("scripts/release-approval.schema.json"));

const flat = (text) => text.replace(/\s+/g, " ").replace(/,(?= [}\])])/g, "");
const importsOf = (source) =>
  [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((match) => match[1]);

test("the listed files are every file the tool imports or reads", () => {
  const found = new Set();
  const visit = (path) => {
    if (found.has(path)) return;
    found.add(path);
    if (!path.endsWith(".mjs")) return;
    const source = read(path);
    assert.doesNotMatch(source, /\bimport\s*\(|createRequire|\brequire\s*\(/, path);
    const beside = [
      ...importsOf(source).filter((name) => !name.startsWith("node:")),
      ...[...source.matchAll(/new URL\(\s*"([^"]+)"/g)].map((match) => match[1]),
    ];
    for (const name of beside) visit(relative(REPO, join(REPO, dirname(path), name)));
  };
  visit(TOOL_FILES[0]);
  // The tool's own two schemas are named in constants.
  const schemas = [...TOOL.matchAll(/^const \w+_SCHEMA = "\.\/([^"]+)";$/gm)];
  assert.equal(schemas.length, 2);
  for (const [, name] of schemas) visit(`scripts/${name}`);
  assert.deepEqual([...found].sort(), [...TOOL_FILES].sort());

  const text = flat(TOOL);
  assert.deepEqual(text.match(/schemaOf\([^)]*\)/g), [
    "schemaOf(APPROVAL_SCHEMA)",
    "schemaOf(RECORD_SCHEMA)",
  ]);
  // The import and the schemas; every other file is opened with a limit.
  assert.equal(text.match(/\breadFileSync\b/g).length, 2);
  assert.equal(text.match(/new URL\(/g).length, 1);
});

test("git is the only program, started in one place with this environment", () => {
  assert.match(TOOL, /^import \{ spawnSync \} from "node:child_process";$/m);
  const text = flat(TOOL);
  assert.equal(text.match(/\bspawnSync\b/g).length, 2);
  for (const line of [
    'const program = onPath("git");',
    'spawnSync( program, [ ...["--no-replace-objects", "-c", "core.fsmonitor=false"],',
    '...["-c", "core.commitGraph=false"], ...args ], { cwd: ROOT, env: childEnv(home), ' +
      'maxBuffer: 2 * MAX_FILE, stdio: ["ignore", "pipe", "pipe"] } );',
    "const childEnv = (home) => ({ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined });",
    ".filter((folder) => isAbsolute(folder));",
    'const home = join(temp, "home"); mkdirSync(home); return use(openClone(home));',
  ]) {
    assert.ok(text.includes(line), line);
  }
  assert.equal(text.match(/\bonPath\(/g).length, 2);
  assert.deepEqual(TOOL.match(/process\.env\b(?:\.\w+)?/g), ["process.env.PATH"]);
});

test("git runs only reading commands", () => {
  const named = [...flat(TOOL).matchAll(/\b(?:git|text)\(\[ ?"([^"]+)"/g)].map((m) => m[1]);
  // The other call is `text`, which hands its arguments on.
  assert.equal([...TOOL.matchAll(/\b(?:git|text)\(/g)].length, named.length + 1);
  assert.deepEqual([...new Set(named)].sort(), [
    "--version",
    "cat-file",
    "config",
    "for-each-ref",
    "ls-tree",
    "merge-base",
    "rev-parse",
  ]);
  assert.match(flat(TOOL), /\["config", "-z", "--list"\]/);
  assert.match(flat(TOOL), /\["cat-file", "blob", match\[1\]\]/);
});

test("the tool opens no connection, loads no other code and takes these parts alone", () => {
  assert.deepEqual(importsOf(TOOL), [
    "node:child_process",
    "node:crypto",
    "node:fs",
    "node:path",
    "node:url",
    "../cli/src/harness/custom/schema.mjs",
    "./candidate-manifest.mjs",
    "./verify-cli-package.mjs",
  ]);
  for (const line of [
    'import { problems } from "../cli/src/harness/custom/schema.mjs";',
    'import { serialise } from "./candidate-manifest.mjs";',
    'import { Refusal as VerifierRefusal, readExpected } from "./verify-cli-package.mjs";',
  ]) {
    assert.ok(TOOL.includes(line), line);
  }
  assert.doesNotMatch(
    TOOL,
    /\bfetch\s*\(|globalThis|WebSocket|EventSource|\beval\b|new Function|getBuiltinModule/,
  );
});

/** The text of one top-level constant, without the comment before it. */
const constant = (path, name) => {
  const found = new RegExp(`^(?:export )?const ${name} =[^]*?;$`, "m").exec(read(path));
  assert.ok(found, `${path}: ${name}`);
  return found[0].replace(/^export /, "");
};

test("the tool's copies equal what they were copied from", () => {
  for (const [path, names] of Object.entries({
    "scripts/cli-resolver.mjs": ["PIN_VERSION", "LOGIN", "PACKAGE", "SEARCH", "SEARCH_PATH"],
    "scripts/reconcile-release.mjs": ["FALSE", "oneLine"],
  })) {
    for (const name of names) {
      assert.equal(constant(TOOL_FILES[0], name), constant(path, name), name);
    }
  }
  const partial = (path) => /^const isPartial = [^]*?^\};$/m.exec(read(path))[0];
  assert.equal(partial(TOOL_FILES[0]), partial("scripts/reconcile-release.mjs"));
  assert.equal(JSON.parse(read("cli/package.json")).name, NAME);
});

test("the five paths of version 1 are the resolver's today, in byte order", () => {
  const list = /^const VERIFIER_PATHS = \[([^\]]*)\];/m.exec(TOOL)[1];
  const paths = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(paths, VERIFIER_PATHS);
  assert.deepEqual(paths, [...VERIFIER_FILES].sort());
  assert.deepEqual(SCHEMA.properties.version, { enum: [1] });
});

test("the schema asks for every key it knows, allows no other, and gives the signed keys a form", () => {
  const objects = [];
  const visit = (schema) => {
    if (schema.type === "object") objects.push(schema);
    for (const next of Object.values(schema.properties ?? {})) visit(next);
    if (schema.items) visit(schema.items);
  };
  visit(SCHEMA);
  assert.equal(objects.length, 4);
  for (const { required, properties, additionalProperties } of objects) {
    assert.equal(additionalProperties, false);
    assert.deepEqual([...required].sort(), Object.keys(properties).sort());
  }
  const orNull = (pattern) => ({ anyOf: [{ type: "null" }, { type: "string", pattern }] });
  const { signature, expires, use } = SCHEMA.properties;
  assert.deepEqual(signature, orNull("^[A-Za-z0-9+/]{265}[AQgw]==(?![^!]|!)"));
  assert.deepEqual(expires, orNull(TIME_PATTERN));
  assert.deepEqual(use, { enum: [null, "test", "general"] });
  assert.notDeepEqual(problems(SCHEMA, {}), []);
});

test("no file of the CLI names a set or this tool, and none is a Kit-owned path", () => {
  const names = /release-approval|approved-release/;
  // The modules that may name an approval, and each line of their code that does.
  const named = {
    "cli/src/factory/security/trusted-reads.mjs": [
      "const TRUSTED_APPROVAL_DIRECTORY = `${TRUSTED_FOLDER}/approved-release`;",
      '  kind: only("release-approval"),',
    ],
    "cli/src/security/signed-files.mjs": ['  kind: { enum: ["release-approval"] },'],
    "cli/src/security/ssh-signature.mjs": [
      'export const APPROVAL_NAMESPACE = "agent-kit-release-approval-v1";',
    ],
  };
  for (const [path, lines] of Object.entries(named)) {
    const code = read(path)
      .split("\n")
      .filter((line) => !line.startsWith("//") && names.test(line));
    assert.deepEqual(code, lines, path);
  }
  const visit = (folder) => {
    for (const entry of readdirSync(join(REPO, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.name === "node_modules") continue;
      assert.doesNotMatch(path, names);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && !Object.hasOwn(named, path))
        assert.doesNotMatch(read(path), names, path);
    }
  };
  visit("cli");
  assert.doesNotMatch(read("kit-owned-paths.txt"), names);
  assert.ok(SET_FILES.length === 7);
});
