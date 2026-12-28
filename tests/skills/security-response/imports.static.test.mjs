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
    const own = f === SOURCE ? new Set([...allowed, "node:child_process"]) : allowed;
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
        "async function commandOf({ argv, env, spawn, fetch }) {",
        "const api = githubApi({ token, fetch });",
        "export async function main({ argv, env, spawn, fetch } = {}) {",
        "return await commandOf({ argv, env, spawn, fetch });",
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

test("response-source.mjs takes from node:fs only what reads and writes under the run folder", () => {
  const text = source(SOURCE);
  const named = [...text.matchAll(/\bimport\b([^;"']*)\bfrom\s*["']node:fs["']/g)];
  assert.equal(named.length, 1);
  assert.equal((text.match(/["']node:fs["']/g) ?? []).length, 1, "only so");
  const taken = named[0][1]
    .trim()
    .replace(/^\{\s*|\s*\}$/g, "")
    .split(/\s*,\s*/);
  const allowed = ["readFileSync", "realpathSync"];
  for (const name of taken) assert.ok(allowed.includes(name), `node:fs gives ${name}`);
  assert.equal((text.match(/\brealpathSync\(/g) ?? []).length, 2, "realpathSync only to compare");
  assert.ok(text.indexOf("realpathSync(") > text.indexOf(`\n${DIRECT}`));
});

test("the only files one of the four reads is its own schema", () => {
  for (const f of four) {
    const reads = [...source(f).matchAll(/readFileSync\(([^)]*\))/g)].map((m) => m[1]);
    for (const r of reads)
      assert.match(r, /^new URL\("\.\/response-record\.schema\.json", import\.meta\.url\)/, f);
  }
});

test("the only files response-source.mjs reads are its two copied schemas", () => {
  const reads = [...source(SOURCE).matchAll(/readFileSync\(([^)]*\))/g)].map((m) => m[1]);
  assert.deepEqual(reads, [
    'new URL("./reporting-policy.schema.json", import.meta.url)',
    'new URL("./transfer-key-set.schema.json", import.meta.url)',
  ]);
});
