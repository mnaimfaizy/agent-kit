// Static: the response scripts stand alone, the four reach nothing but the API
// they are given, and only response-source.mjs reaches Git, `gh` or the
// network, and then only from the lines that run when it is run directly. A
// search of text: it does not prove that no other route exists.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const SKILL = new URL("../../../skills/security-response/", import.meta.url);
const scripts = readdirSync(SKILL).filter((f) => f.endsWith(".mjs"));
const source = (f) => readFileSync(new URL(f, SKILL), "utf8");
const SOURCE = "response-source.mjs";
const four = scripts.filter((f) => f !== SOURCE);
// Where response-source.mjs takes the real process; nothing above it may.
const DIRECT = "// Run directly:";

test("the scripts are found", () => {
  assert.deepEqual(scripts.sort(), [
    "response-destination.mjs",
    "response-rebuild.mjs",
    "response-records.mjs",
    SOURCE,
    "response-submit.mjs",
  ]);
});

test("each script imports only the others and node: built-ins", () => {
  const allowed = new Set(["node:crypto", "node:fs", ...scripts.map((f) => `./${f}`)]);
  for (const f of scripts) {
    const text = source(f);
    const specifiers = [
      ...text.matchAll(
        /\b(?:import|export)\b[^;"']*\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["'`]([^"'`]+)|\bimport\s*["']([^"']+)["']|\brequire\s*\(/g,
      ),
    ].map((m) => m[1] ?? m[2] ?? m[3] ?? "require(");
    assert.ok(specifiers.length > 0 || f === "response-records.mjs", f);
    // The four never load response-source.mjs, which holds a process and fetch.
    const own =
      f === SOURCE
        ? new Set([...allowed, "node:child_process"])
        : new Set([...allowed].filter((s) => s !== `./${SOURCE}`));
    for (const s of specifiers) assert.ok(own.has(s), `${f} imports ${s}`);
  }
});

const ALWAYS = [
  /node:net\b|node:http\b|node:https\b|node:tls\b|node:dgram\b|node:worker_threads/,
  /\bconsole\./,
  /\bglobalThis\b/,
  /\beval\(|new Function\b/,
];
const SOURCE_ONLY = [/\bfetch\b/, /node:child_process|child_process/, /\bprocess\./];

test("none of the four holds fetch, a process, a socket, the console or an HTTP module", () => {
  for (const f of four) {
    for (const b of [...ALWAYS, ...SOURCE_ONLY]) assert.doesNotMatch(source(f), b, f);
  }
});

test("response-source.mjs holds no socket, console or HTTP module", () => {
  for (const b of ALWAYS) assert.doesNotMatch(source(SOURCE), b);
});

test("response-source.mjs takes the real process, spawnSync and fetch only when run directly", () => {
  const text = source(SOURCE);
  const at = text.indexOf(`\n${DIRECT}`);
  assert.ok(at > 0, "the run-directly lines are marked");
  const [above, below] = [text.slice(0, at), text.slice(at)];
  assert.doesNotMatch(above, /\bprocess\./, "process above the run-directly lines");
  assert.match(below, /^if \(direct\(\)\) \{$/m);
  // `spawnSync` above the line is only its import; `fetch` above it only
  // the transport's own parameter, as main hands it on.
  const spawns = [...above.matchAll(/\bspawnSync\b/g)].map((m) =>
    above.slice(m.index - 9, m.index),
  );
  assert.deepEqual(spawns, ["import { "], "spawnSync is only imported above the line");
  // `git fetch` is a Git command, named as a string.
  const fetches = [...above.replaceAll('"fetch"', '"gitfetch"').matchAll(/^.*\bfetch\b.*$/gm)].map(
    (m) => m[0].trim(),
  );
  for (const l of fetches) {
    assert.ok(
      [
        "export function githubApi({ token, fetch }) {",
        "const answer = await fetch(url.href, {",
        "async function readSources({ runner, spawn, env, fetch }, { board = null, account = false } = {}) {",
        "const kept = keeping(githubApi({ token, fetch }));",
        "async function commandOf({ argv, env, spawn, fetch, now }) {",
        "return COMMANDS[parsed.command]({ parsed, runner, spawn, env, fetch, now });",
        "export async function main({ argv, env, spawn, fetch, now } = {}) {",
        "return await commandOf({ argv, env, spawn, fetch, now });",
      ].includes(l) ||
        l.startsWith("* ") ||
        l.startsWith("// "),
      `fetch is used above the run-directly lines in: ${l}`,
    );
  }
  assert.equal((below.match(/\bmain\(/g) ?? []).length, 1, "main is called once, below the line");
});

test("the only thing one of the four takes from node:fs is readFileSync", () => {
  for (const f of four) {
    const text = source(f);
    const named = [...text.matchAll(/\bimport\b([^;"']*)\bfrom\s*["']node:fs["']/g)];
    for (const [, clause] of named) assert.equal(clause.trim(), "{ readFileSync }", f);
    assert.equal(named.length, (text.match(/["']node:fs["']/g) ?? []).length, `${f}: only so`);
  }
});

// Every file call of response-source.mjs stands between these two lines, and
// takes a path only from a parameter of its own or from the run's places.
const FOLDER_START = "// The run folder:";
const FOLDER_END = "// End of the run folder.";
const FILE_CALLS = [
  "closeSync",
  "fsyncSync",
  "fstatSync",
  "lstatSync",
  "mkdirSync",
  "openSync",
  "readSync",
  "readdirSync",
  "renameSync",
  "unlinkSync",
  "writeSync",
];
const sections = () => {
  const text = source(SOURCE);
  const [start, end] = [text.indexOf(`\n${FOLDER_START}`), text.indexOf(`\n${FOLDER_END}`)];
  assert.ok(start > 0 && end > start, "the run folder's lines are marked");
  return { inside: text.slice(start, end), outside: text.slice(0, start) + text.slice(end) };
};

test("response-source.mjs takes from node:fs only what reads and writes under the run folder", () => {
  const text = source(SOURCE);
  const named = [...text.matchAll(/\bimport\b([^;"']*)\bfrom\s*["']node:fs["']/g)];
  assert.equal(named.length, 1);
  assert.equal((text.match(/["']node:fs["']/g) ?? []).length, 1, "only so");
  const taken = named[0][1]
    .trim()
    .replace(/^\{\s*|,?\s*\}$/g, "")
    .split(/\s*,\s*/);
  const allowed = [...FILE_CALLS, "constants", "readFileSync", "realpathSync"];
  for (const name of taken) assert.ok(allowed.includes(name), `node:fs gives ${name}`);
  assert.equal((text.match(/\brealpathSync\(/g) ?? []).length, 2, "realpathSync only to compare");
  assert.ok(text.indexOf("realpathSync(") > text.indexOf(`\n${DIRECT}`));
  const { inside, outside } = sections();
  for (const call of FILE_CALLS) {
    assert.doesNotMatch(
      outside,
      new RegExp(`\\b${call}\\(`),
      `${call} outside the run folder's lines`,
    );
  }
  const paths = [
    ...inside.matchAll(/\b(?:openSync|mkdirSync|lstatSync|readdirSync|unlinkSync)\(([^,)]+)/g),
  ].map((m) => m[1].trim());
  assert.ok(paths.length > 0);
  for (const p of paths) {
    assert.ok(
      ["path", "temporary", "places.run", "places.pendingFolder"].includes(p),
      `a file call takes ${p}`,
    );
  }
  assert.deepEqual(
    [...inside.matchAll(/\brenameSync\(([^)]*)\)/g)].map((m) => m[1]),
    ["temporary, path"],
  );
  // Every place is under the run folder given, and a name taken from a value is checked first.
  const built = [...inside.matchAll(/`\$\{(\w+)\}\/[^`]*`/g)].map((m) => m[1]);
  for (const b of built)
    assert.ok(["run", "confidential", "path"].includes(b), `a path built from ${b}`);
  assert.match(inside, /const confidential = `\$\{run\}\/confidential`;/);
});

test("the only files one of the four reads is its own schema", () => {
  for (const f of four) {
    const reads = [...source(f).matchAll(/readFileSync\(([^)]*\))/g)].map((m) => m[1]);
    for (const r of reads)
      assert.match(r, /^new URL\("\.\/response-record\.schema\.json", import\.meta\.url\)/, f);
  }
});

test("the only files response-source.mjs reads are its two copied schemas and the run folder's", () => {
  const { inside, outside } = sections();
  const reads = [...outside.matchAll(/readFileSync\(([^)]*\))/g)].map((m) => m[1]);
  assert.deepEqual(reads, [
    'new URL("./reporting-policy.schema.json", import.meta.url)',
    'new URL("./transfer-key-set.schema.json", import.meta.url)',
  ]);
  // Inside, a file is read only through a descriptor opened without following a link.
  assert.deepEqual(
    [...inside.matchAll(/readFileSync\(([^)]*)\)/g)].map((m) => m[1]),
    ["fd"],
  );
  const opens = [...inside.matchAll(/openSync\(\w+, ([^)]*)\)/g)];
  // Each call is checked: one written another way would match nothing above.
  assert.equal(opens.length, inside.split("openSync(").length - 1, "every openSync( is checked");
  for (const m of opens) {
    assert.match(m[1], /O_NOFOLLOW/, "every open refuses a link at the file's place");
  }
});
