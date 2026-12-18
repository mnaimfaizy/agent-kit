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
  const unreleased = read("CHANGELOG.md").split("\n## [Unreleased]")[1].split("\n## ")[0];
  assert.equal(unreleased.split("\n").filter((l) => l.includes("ci-recovery/route.mjs")).length, 1);
});

test("the guidance page states only what the module exports", async () => {
  const { WATCH_LIMITS, LABELS } = await import("../cli/src/ci-recovery/route.mjs");
  const page = read("docs/review-response.md");
  for (const label of Object.keys(LABELS)) assert.ok(page.includes(label));
  assert.doesNotMatch(page, new RegExp(`\\b${WATCH_LIMITS.idleMs / 60000} minutes\\b`));
});
