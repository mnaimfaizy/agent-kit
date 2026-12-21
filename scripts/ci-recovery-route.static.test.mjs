import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the router holds no write site and imports only pure CI recovery modules", () => {
  const source = read("cli/src/ci-recovery/route.mjs");
  assert.doesNotMatch(
    source,
    /\bchild_process\b|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|["']-X["']|--method/,
  );
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./contracts.mjs", "./policy.mjs"]);
});

test("no workflow or installation example refers to the router", () => {
  for (const path of [
    ".github/workflows/dogfood-review-response.yml",
    ".github/agent-review-response/review-response.mjs",
  ]) {
    assert.doesNotMatch(read(path), /ci-recovery\/route/);
  }
});

test("the guidance page, the docs map and the changelog name the router", () => {
  assert.match(read("docs/review-response.md"), /cli\/src\/ci-recovery\/route\.mjs/);
  const map = read("docs/agents/docs-map.md")
    .split("\n")
    .filter((l) => l.includes("ci-recovery/route.mjs"));
  assert.equal(map.length, 1);
  assert.match(map[0], /scripts\/ci-recovery-route\*/);
  // The release moves [Unreleased] into a dated section, so the line is counted across the file.
  const changelog = read("CHANGELOG.md");
  assert.equal(changelog.split("\n").filter((l) => l.includes("ci-recovery/route.mjs")).length, 1);
});

test("the guidance page lists exactly the labels and commands the module defines", async () => {
  const { LABELS, COMMENT_COMMANDS } = await import("../cli/src/ci-recovery/route.mjs");
  const section = read("docs/review-response.md").split("## CI recovery requests")[1];
  const labels = new Set(section.match(/agent:[a-z]+-ci/g));
  assert.deepEqual([...labels].sort(), Object.keys(LABELS).sort());
  const commands = new Set([...section.matchAll(/`\/agent ([a-z]+-ci)/g)].map((m) => m[1]));
  assert.deepEqual([...commands].sort(), Object.keys(COMMENT_COMMANDS).sort());
});
