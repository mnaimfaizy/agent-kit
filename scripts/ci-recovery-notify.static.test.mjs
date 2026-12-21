import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  codeownersFor,
  parseCodeowners,
  parseNotifyConfig,
  resolveRecipients,
} from "../cli/src/ci-recovery/notify.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the notifier holds no write site, no network call and imports only pure modules", () => {
  const source = read("cli/src/ci-recovery/notify.mjs");
  assert.doesNotMatch(
    source,
    /\bchild_process\b|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|\bhttps?\.request|["']-X["']|--method/,
  );
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./contracts.mjs", "./evidence.mjs", "node:crypto"]);
});

test("no workflow or installation file refers to the notifier", () => {
  for (const path of [
    ".github/workflows/dogfood-review-response.yml",
    ".github/agent-review-response/review-response.mjs",
    ".github/agent-factory/sweep.mjs",
  ])
    assert.doesNotMatch(read(path), /ci-recovery\/notify/);
});

test("the fixture config and CODEOWNERS resolve by precedence", () => {
  const config = parseNotifyConfig(
    JSON.parse(read("scripts/fixtures/ci-recovery/notify/notify.config.json")),
  );
  const rules = parseCodeowners(read("scripts/fixtures/ci-recovery/notify/CODEOWNERS"));
  const incident = { branch: "main", workflow: "CI" };
  assert.deepEqual(resolveRecipients(incident, { category: "test" }, config, rules).users, [
    "test-owner",
  ]);
  assert.deepEqual(resolveRecipients(incident, { category: "lint" }, config, rules).users, [
    "main-owner",
  ]);
  const other = { branch: "release", workflow: "CI" };
  assert.deepEqual(resolveRecipients(other, { files: ["docs/x.md"] }, config, rules).users, [
    "docs-owner",
  ]);
  assert.deepEqual(resolveRecipients(other, { files: ["README.txt"] }, config, rules).teams, [
    "org/maintainers",
  ]);
  assert.equal(resolveRecipients(other, {}, config, rules).users[0], "repo-owner");
  assert.deepEqual(codeownersFor(rules, ["cli/a.mjs"]), ["org/node-team"]);
});

test("the guidance, docs map and changelog name the notifier once each", () => {
  assert.match(read("docs/security-model.md"), /## CI recovery notifications/);
  assert.match(read("docs/agents/issue-tracker.md"), /cli\/src\/ci-recovery\/notify\.mjs/);
  const map = read("docs/agents/docs-map.md")
    .split("\n")
    .filter((l) => l.includes("ci-recovery/notify.mjs"));
  assert.equal(map.length, 1);
  assert.match(map[0], /scripts\/ci-recovery-notify\*/);
  // The release moves [Unreleased] into a dated section, so the line is counted across the file.
  const changelog = read("CHANGELOG.md");
  assert.equal(changelog.split("\n").filter((l) => l.includes("ci-recovery/notify.mjs")).length, 1);
});
