import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const SOURCE = "cli/src/ci-recovery/proposal.mjs";

test("the proposal module imports no model, network, process or write path", () => {
  const source = read(SOURCE);
  const code = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["../plan/approval.mjs", "./verify.mjs", "node:crypto"]);
  assert.doesNotMatch(
    code,
    /\bchild_process\b|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|node:fs|node:net|node:http|isolate|proxy|harness|\bmodel\b/i,
  );
});

test("the digest that guards a patch is SHA-256, not the plan digest", () => {
  const source = read(SOURCE);
  assert.match(source, /createHash\("sha256"\)/);
  assert.doesNotMatch(source, /approvalDigest/);
});

test("no workflow, runtime or installation file refers to the proposal module", () => {
  for (const path of [
    ".github/agent-runtime/agent-command.mjs",
    ".github/agent-factory/sweep.mjs",
    ".github/workflows/dogfood-review-response.yml",
  ])
    assert.doesNotMatch(read(path), /ci-recovery\/proposal/);
});

test("the plan approval validator carries no CI record", () => {
  assert.doesNotMatch(read("cli/src/plan/approval.mjs"), /agent-kit-ci-approval/);
});

test("the guidance and docs map name the module once each", () => {
  assert.match(read("docs/security-model.md"), /## CI recovery proposals/);
  const rows = read("docs/agents/docs-map.md")
    .split("\n")
    .filter((l) => l.includes("cli/src/ci-recovery/proposal.mjs"));
  assert.equal(rows.length, 1);
});

test("the changelog holds one line for it", () => {
  // The release moves [Unreleased] into a dated section, so the line is counted across the file.
  const changelog = read("CHANGELOG.md");
  const lines = changelog.split("\n").filter((l) => l.includes("ci-recovery/proposal.mjs"));
  assert.equal(lines.length, 1);
});
