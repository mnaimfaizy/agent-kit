import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseControls } from "../cli/src/ci-recovery/remind.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the reminder controls hold no write site and import only the merged read-only modules", () => {
  const source = read("cli/src/ci-recovery/remind.mjs");
  assert.doesNotMatch(
    source,
    /\bchild_process\b|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|\bwriteFile|\bhttps?\.request/,
  );
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./evidence.mjs", "./notify.mjs"]);
});

test("monitoring health cannot reach the incident ledger's writer", () => {
  assert.doesNotMatch(read("cli/src/ci-recovery/remind.mjs"), /incident\.mjs|\bobserve\b/);
});

test("no workflow or installation file refers to the reminder controls", () => {
  for (const path of [
    ".github/workflows/dogfood-review-response.yml",
    ".github/agent-review-response/review-response.mjs",
    ".github/agent-factory/sweep.mjs",
  ])
    assert.doesNotMatch(read(path), /ci-recovery\/remind|ci-recovery-health/);
});

test("the fixture controls parse", () => {
  const controls = parseControls(read("scripts/fixtures/ci-recovery/remind/controls.json"));
  assert.equal(controls.maintenance[0].id, "db-upgrade");
});
