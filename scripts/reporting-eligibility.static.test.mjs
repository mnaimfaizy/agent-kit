// Reporting eligibility's committed schema, and that the module stays dormant:
// nothing but the audit gate and the dormant publisher imports it, and only the suites under
// scripts/ call its test-only factory. Static: it reads tracked files and
// starts nothing.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { DESTINATION, OWNER, PUBLISHER, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/security/eligibility.mjs";
const SCHEMA = JSON.parse(readFileSync(join(ROOT, "cli/reporting-policy.schema.json"), "utf8"));
const CODE = /\.(m?[jt]sx?|c[jt]s|py|sh|ya?ml|json|html)$/;
// Untracked trees: dependencies, environments, and other checkouts of this repository.
const SKIP = new Set([".git", "node_modules", ".venv", ".claude/worktrees"]);

function codeFiles(dir = ROOT) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (SKIP.has(entry.name) || SKIP.has(relative(ROOT, path).replaceAll("\\", "/"))) continue;
    if (entry.isDirectory()) found.push(...codeFiles(path));
    else if (entry.isFile() && CODE.test(entry.name))
      found.push(relative(ROOT, path).replaceAll("\\", "/"));
  }
  return found;
}

const outside = () => codeFiles().filter((f) => !f.startsWith("scripts/") && f !== MODULE);
// The audit gate and the dormant publisher import the module; any other importer still fails.
const IMPORTERS = new Set(["cli/src/security/audit-gate.mjs", "cli/src/security/publisher.mjs"]);

test("the reporting policy schema is at version 1 and refuses any other version", () => {
  const confidential = {
    version: 1,
    delivery: "confidential",
    destination: { id: DESTINATION },
    source: SOURCE,
    owner: OWNER,
    publisher: PUBLISHER,
    operators: [],
    profile: "workflow",
  };
  const valid = [
    { version: 1, delivery: "private" },
    confidential,
    { ...confidential, profile: "orchestrate" },
  ];
  for (const doc of valid) assert.deepEqual(problems(SCHEMA, doc), [], JSON.stringify(doc));
  for (const version of [0, 2, "1", null]) {
    assert.notDeepEqual(problems(SCHEMA, { version, delivery: "private" }), []);
    assert.notDeepEqual(problems(SCHEMA, { ...confidential, version }), []);
  }
  const { version, ...noVersion } = confidential;
  assert.equal(version, 1);
  assert.notDeepEqual(problems(SCHEMA, noVersion), []);
  for (const doc of [
    { version: 1, delivery: "private", source: SOURCE },
    { ...confidential, qualified: true },
    { ...confidential, destination: "owner/name" },
    { ...confidential, destination: { id: DESTINATION, name: "owner/name" } },
    { ...confidential, profile: "cli" },
    { version: 1, delivery: "private", owner: OWNER },
    { version: 1, delivery: "private", publisher: PUBLISHER },
    Object.fromEntries(Object.entries(confidential).filter(([k]) => k !== "owner")),
    Object.fromEntries(Object.entries(confidential).filter(([k]) => k !== "publisher")),
  ]) {
    assert.notDeepEqual(problems(SCHEMA, doc), [], JSON.stringify(doc));
  }
});

test("the CLI package ships the schema the module reads", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8"));
  assert.ok(pkg.files.includes("reporting-policy.schema.json"));
  assert.match(readFileSync(join(ROOT, MODULE), "utf8"), /reporting-policy\.schema\.json/);
});

test("nothing outside scripts/ but the audit gate and the dormant publisher imports the module", () => {
  const users = outside().filter((f) => {
    if (IMPORTERS.has(f)) return false;
    const text = readFileSync(join(ROOT, f), "utf8");
    return (
      text.includes("security/eligibility.mjs") ||
      (f.startsWith("cli/src/security/") && text.includes("./eligibility.mjs"))
    );
  });
  assert.deepEqual(users, []);
});

test("nothing outside scripts/ and the module calls the test-only factory", () => {
  const users = outside().filter((f) =>
    readFileSync(join(ROOT, f), "utf8").includes("createReportingEligibility"),
  );
  assert.deepEqual(users, []);
});

test("the module reaches no network, process or provider", () => {
  const source = readFileSync(join(ROOT, MODULE), "utf8");
  for (const banned of [
    "node:child_process",
    "node:http",
    "node:https",
    "node:net",
    "fetch(",
    "process.env",
  ]) {
    assert.ok(!source.includes(banned), `${banned} found in the module`);
  }
});
