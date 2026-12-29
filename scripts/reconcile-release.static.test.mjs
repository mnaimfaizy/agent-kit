// The tool's two sources, read as text: every program it may start, with its
// arguments and environment, and every file it needs.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { TOOL_FILES } from "./reconcile-release-fixtures.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const [TOOL_FILE, PYTHON_FILE, ...RELEASE_FILES] = TOOL_FILES.slice(0, 4);
const TOOL = read(TOOL_FILE);
const PYTHON = read(PYTHON_FILE);

const flat = (text) => text.replace(/\s+/g, " ").replace(/,(?= [}\])])/g, "");
const importsOf = (source) =>
  [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((match) => match[1]);

test("the listed files are every file the tool imports, reads or runs", () => {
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
    assert.equal(
      source.match(/new URL\(/g)?.length ?? 0,
      source.match(/new URL\(\s*"/g)?.length ?? 0,
    );
    for (const name of beside) visit(relative(REPO, join(REPO, dirname(path), name)));
  };
  visit(TOOL_FILE);
  for (const match of TOOL.matchAll(/"(scripts\/[^"]+)"/g)) visit(match[1]);
  assert.deepEqual([...found].sort(), [...TOOL_FILES].sort());
});

test("the tool compares every one of them with its commit, but those it takes from Git", () => {
  const list = /^const LOADED = \[([^\]]*)\];/m.exec(TOOL)[1];
  const loaded = [
    ...(list.includes("TOOL_SCRIPT,") ? [TOOL_FILE] : []),
    ...[...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]),
  ];
  const python = TOOL_FILES.filter((path) => path.endsWith(".py"));
  assert.deepEqual(python, [PYTHON_FILE, ...RELEASE_FILES]);
  assert.deepEqual([...loaded, ...python].sort(), [...TOOL_FILES].sort());
  const text = flat(TOOL);
  // The first of these is the import; every other file is opened with a limit.
  assert.equal(text.match(/\breadFileSync\b/g).length, 2);
  assert.ok(
    text.includes("const STARTED = new Map(LOADED.map((path) => [path, startedBytes(path)]));"),
  );
  assert.ok(text.includes("return readFileSync(path === TOOL_SCRIPT ? SCRIPT : join("));
  assert.ok(text.includes("for (const [path, bytes] of STARTED) {"));
  assert.equal(text.match(/\bopenSync\(/g).length, 2);
});

test("the tool starts only git, python3 and gh, with these arguments and environments", () => {
  assert.match(TOOL, /^import \{ spawnSync \} from "node:child_process";$/m);
  const calls = flat(TOOL)
    .split("spawnSync(")
    .slice(1)
    .map((rest) => rest.trim());
  assert.equal(calls.length, 4);
  const text = flat(TOOL);
  for (const call of [
    'GIT, ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args], { cwd, env: GIT_ENV, input, maxBuffer: 1024 * 1024 * 1024 }',
    'PYTHON, [...PYTHON_OPTIONS, "-c", PYTHON_FLOOR], { cwd: "/", env: PYTHON_ENV, timeout: PYTHON_TIMEOUT, stdio: "ignore" }',
    "PYTHON, [...PYTHON_OPTIONS, join(temp, basename(ANSWER_SCRIPT))], { cwd: temp, env: PYTHON_ENV, input: JSON.stringify(question), timeout: PYTHON_TIMEOUT, maxBuffer: 1024 * 1024 * 1024 }",
    'program, args, { cwd: folder, env: ghEnvironment(folder), timeout: GH_TIMEOUT, killSignal: "SIGKILL", ' +
      'maxBuffer: MAX_JSON, stdio: ["ignore", "pipe", "pipe"] }',
  ]) {
    assert.ok(
      calls.some((found) => found.startsWith(call)),
      call,
    );
  }
  for (const line of [
    'const GIT = onPath("git");',
    'const PYTHON = onPath("python3");',
    'const PYTHON_OPTIONS = ["-I", "-S", "-B", "-X", "utf8"];',
    'const PYTHON_FLOOR = "import sys; sys.exit(sys.version_info < (3, 10))";',
    "const PYTHON_ENV = { PATH: SEARCH_PATH, NODE_V8_COVERAGE: undefined };",
    "const GIT_ENV = { PATH: SEARCH_PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, " +
      'GIT_NO_REPLACE_OBJECTS: "1", NODE_V8_COVERAGE: undefined };',
    ".filter((folder) => isAbsolute(folder));",
    'const REPOSITORY = "mnaimfaizy/agent-kit";',
    "const WORKFLOW = `${REPOSITORY}/.github/workflows/publish-cli.yml`;",
    'const PROVENANCE = "https://slsa.dev/provenance/v1";',
    "const GH_FLOOR = [2, 102, 0];",
    'const ghArguments = (tag, commit) => [ "attestation", "verify", "package.tgz", "--bundle", "bundle.json", ' +
      '"--custom-trusted-root", "trusted_root.jsonl", "--hostname", "github.com", "--repo", REPOSITORY, ' +
      '"--digest-alg", "sha512", "--predicate-type", PROVENANCE, "--signer-workflow", WORKFLOW, ' +
      '"--source-ref", `refs/tags/${tag}`, "--source-digest", commit, "--deny-self-hosted-runners", ' +
      '"--format", "json" ];',
    'const ghEnvironment = (folder) => ({ HOME: join(folder, "home"), GH_CONFIG_DIR: join(folder, "config"), ' +
      'GH_TELEMETRY: "0", GH_NO_UPDATE_NOTIFIER: "1", GH_PROMPT_DISABLED: "1", NO_COLOR: "1", ' +
      "NODE_V8_COVERAGE: undefined });",
  ]) {
    assert.ok(text.includes(line), line);
  }
  assert.doesNotMatch(
    TOOL,
    /\b(?:GIT|PYTHON)(?:_ENV|_OPTIONS)?(?:\.\w+|\[[^\]]+\])? = (?!onPath|[{["])/,
  );
  // The only two calls of gh, both of the one resolved path.
  assert.deepEqual(
    [...text.matchAll(/(?<!function )startGh\(([^;]*?)\)(?:\?\.|;)/g)].map((match) => match[1]),
    ['program, folder, ["--version"]', "program, temp, ghArguments(tag, prepared.commit)"],
  );
  assert.equal(text.match(/\bstartGh\(/g).length, 3);
  assert.doesNotMatch(text, /onPath\("gh"\)/);
});

test("git runs only reading commands", () => {
  const calls = [...TOOL.matchAll(/\bgit(?:Text)?\(/g)].length;
  const named = [
    ...flat(TOOL).matchAll(/\bgit(?:Text)?\( ?[\w"/.]+, \[ ?(?:\.\.\.off, )?"([^"]+)"/g),
  ].map((match) => match[1]);
  // The other two are `git` itself and `gitText`, which hands its arguments on.
  assert.equal(calls, named.length + 2);
  const reading = [
    "--version",
    "cat-file",
    "config",
    "for-each-ref",
    "ls-files",
    "ls-tree",
    "merge-base",
    "rev-parse",
    "status",
  ];
  assert.deepEqual([...new Set(named)].sort(), reading);
  assert.match(flat(TOOL), /\["config", "-z", "--list"\]/);
  assert.match(flat(TOOL), /\["ls-files", "-v", "-z"\]/);
});

test("the tool takes only these parts of the builder, and none of them packs", () => {
  const taken = /import \{([^}]*)\} from "\.\/candidate-manifest\.mjs";/.exec(TOOL)[1];
  const names = taken.split(",").map((name) => name.trim().replace(/ as .*/, ""));
  assert.deepEqual(names.filter(Boolean), [
    "Refusal",
    "compareArchive",
    "filterDrivers",
    "inventory",
    "manifestProblem",
    "serialise",
  ]);
  const code = read("scripts/candidate-manifest.mjs")
    .replace(/\/\*\*[^]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const parts = new Map(
    code
      .split(/^(?=(?:export )?(?:function|const|class) )/m)
      .slice(1)
      .map((part) => [/^(?:export )?\w+ (\w+)/.exec(part)?.[1], part]),
  );
  const reached = (...from) => {
    const found = new Set(from);
    for (const name of found) {
      for (const [word] of parts.get(name).matchAll(/\w+/g)) if (parts.has(word)) found.add(word);
    }
    return found;
  };
  // The builder's own command does pack, so the search can find it.
  assert.ok(reached("execute").has("pack"));
  const used = reached(...names.filter(Boolean));
  for (const name of ["pack", "findNpm", "execute"]) assert.ok(!used.has(name), name);
  const starts = [...used].filter((name) => /\bspawnSync\(/.test(parts.get(name)));
  assert.deepEqual(starts, ["git"]);
});

test("neither source opens a connection or loads other code", () => {
  const allowed = ["child_process", "crypto", "fs", "os", "path", "url"].map(
    (name) => `node:${name}`,
  );
  assert.deepEqual(
    importsOf(TOOL)
      .filter((name) => name.startsWith("node:"))
      .sort(),
    allowed,
  );
  assert.doesNotMatch(
    TOOL,
    /\bfetch\s*\(|globalThis|WebSocket|EventSource|\beval\b|new Function|getBuiltinModule/,
  );
  const code = flat(PYTHON.replace(/#.*$/gm, ""));
  assert.deepEqual(code.match(/(?:from [\w.]+ )?import (?:\([^)]*\)|\w+)/g), [
    "import base64",
    "import io",
    "import json",
    "import sys",
    "from pathlib import Path",
    "from release import ( NOTES_MARKER, bump_status_line, bump_text, is_history, " +
      "notes_required_for_tag, parse_tag )",
  ]);
  assert.doesNotMatch(
    code,
    /\bopen\b|read_|write_|subprocess|socket|urllib|__import__|\beval\b|\bexec\b/,
  );
  assert.equal(RELEASE_FILES.length, 2);
});

test("each schema allows no other key, and none names an approval, a reviewer or a CI result", () => {
  const names = ["explanation", "preparation", "publication", "publication-record"];
  for (const name of names.map((end) => `release-${end}`)) {
    const visit = (schema) => {
      if (schema.type === "object") {
        assert.equal(schema.additionalProperties, false, name);
        assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), name);
        for (const key of Object.keys(schema.properties)) {
          assert.doesNotMatch(key, /approv|review|accept|(?:^|_)ci(?:_|$)|check/i);
        }
      }
      const inner = [...Object.values(schema.properties ?? {}), ...(schema.anyOf ?? [])];
      for (const next of [...inner, ...(schema.items ? [schema.items] : [])]) visit(next);
    };
    const schema = JSON.parse(read(`scripts/${name}.schema.json`));
    assert.deepEqual(schema.properties.version, { enum: [1] });
    visit(schema);
  }
});

test("the record's schema repeats that of publication.json, and one line's for both installs", () => {
  const schemaOf = (name) => JSON.parse(read(`scripts/${name}.schema.json`));
  const {
    $schema: _,
    title: __,
    description: ___,
    ...publication
  } = schemaOf("release-publication");
  const record = schemaOf("release-publication-record").properties;
  assert.deepEqual(record.publication, publication);
  assert.deepEqual(record.registry_install, record.archive_install);
});
