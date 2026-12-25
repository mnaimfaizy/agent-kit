// Static: the response scripts stand alone, and reach nothing but the API
// they are given. A search of text: it does not prove that no other route exists.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const SKILL = new URL("../../../skills/security-response/", import.meta.url);
const scripts = readdirSync(SKILL).filter((f) => f.endsWith(".mjs"));
const source = (f) => readFileSync(new URL(f, SKILL), "utf8");

test("the scripts are found", () => {
  assert.deepEqual(scripts.sort(), [
    "response-destination.mjs",
    "response-rebuild.mjs",
    "response-records.mjs",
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
    for (const s of specifiers) assert.ok(allowed.has(s), `${f} imports ${s}`);
  }
});

test("no script holds fetch, a process, a socket, the console or an HTTP module", () => {
  const banned = [
    /\bfetch\b/,
    /node:child_process|child_process/,
    /node:net\b|node:http\b|node:https\b|node:tls\b|node:dgram\b|node:worker_threads/,
    /\bprocess\./,
    /\bconsole\./,
    /\bglobalThis\b/,
    /\beval\(|new Function\b/,
  ];
  for (const f of scripts) for (const b of banned) assert.doesNotMatch(source(f), b, f);
});

test("the only thing a script takes from node:fs is readFileSync", () => {
  for (const f of scripts) {
    const text = source(f);
    const named = [...text.matchAll(/\bimport\b([^;"']*)\bfrom\s*["']node:fs["']/g)];
    for (const [, clause] of named) assert.equal(clause.trim(), "{ readFileSync }", f);
    assert.equal(named.length, (text.match(/["']node:fs["']/g) ?? []).length, `${f}: only so`);
  }
});

test("the only file a script reads is its own schema", () => {
  for (const f of scripts) {
    const reads = [...source(f).matchAll(/readFileSync\(([^)]*\))/g)].map((m) => m[1]);
    for (const r of reads)
      assert.match(r, /^new URL\("\.\/response-record\.schema\.json", import\.meta\.url\)/, f);
  }
});
