// Reporting eligibility's committed schema, and that the module stays dormant:
// nothing but the audit gate, the two dormant publishers and the security-response
// skill's copy check imports it, and only the suites under scripts/ and that
// copy check call its test-only factory. Static: it reads tracked files and
// starts nothing.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { DESTINATION, KEYS, OWNER, PUBLISHER, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/security/eligibility.mjs";
const KEY_SET_MODULE = "cli/src/security/transfer-key-set.mjs";
const POLICY_MODULE = "cli/src/security/reporting-policy.mjs";
const POLICY_AT_MODULE = "cli/src/security/policy-at.mjs";
const SWEEP_POLICY_MODULE = "cli/src/factory/sweep/delivery-policy.mjs";
const SWEEP_FILE_MODULE = "cli/src/factory/sweep/policy-file.mjs";
const schemaAt = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const SCHEMA = schemaAt("cli/reporting-policy.schema.json");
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
// The audit gate and the two dormant publishers import the module; any other importer still fails.
const IMPORTERS = new Set([
  "cli/src/security/audit-gate.mjs",
  "cli/src/security/local-publisher.mjs",
  "cli/src/security/publisher.mjs",
]);
// It compares the security-response skill's copy with the module, so it
// imports it and wraps its factory; the skill's own scripts may not.
const COPY_CHECK = "tests/skills/security-response/shared.static.test.mjs";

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
    transfer_keys: KEYS,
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
    Object.fromEntries(Object.entries(confidential).filter(([k]) => k !== "transfer_keys")),
    { version: 1, delivery: "private", transfer_keys: KEYS },
    { ...confidential, transfer_keys: { ...KEYS, version: 2 } },
  ]) {
    assert.notDeepEqual(problems(SCHEMA, doc), [], JSON.stringify(doc));
  }
});

test("the policy's transfer_keys repeats the Transfer key set's schema", () => {
  const { $schema, title, description, ...keySet } = schemaAt("cli/transfer-key-set.schema.json");
  assert.ok($schema && title && description);
  const { description: own, ...inPolicy } = SCHEMA.anyOf[1].properties.transfer_keys;
  assert.ok(own);
  assert.deepEqual(inPolicy, keySet);
  assert.ok(SCHEMA.anyOf[1].required.includes("transfer_keys"));
  assert.ok(!Object.hasOwn(SCHEMA.anyOf[0].properties, "transfer_keys"));
});

test("the CLI package ships the schema the module reads", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8"));
  assert.ok(pkg.files.includes("reporting-policy.schema.json"));
  assert.match(readFileSync(join(ROOT, POLICY_MODULE), "utf8"), /reporting-policy\.schema\.json/);
});

test("only the eligibility module, the sweep's policy module and the engine's hand-over import the policy's reader", () => {
  const importersOf = (path) =>
    codeFiles()
      .filter((f) => f.startsWith("cli/src/"))
      .filter((f) => {
        const text = readFileSync(join(ROOT, f), "utf8");
        const specs = [...text.matchAll(/ from "(\.[^"]+)";/g)].map(([, spec]) => spec);
        return specs.some((spec) => posix.join(posix.dirname(f), spec) === path);
      })
      .sort();
  // The engine writes the current policy beside what it hands over.
  const HANDOVER = "cli/src/factory/run/confidential-handover.mjs";
  // The sweep's read over GitHub's API reads the same policy.
  const TRUSTED = "cli/src/factory/security/trusted-reads.mjs";
  assert.deepEqual(importersOf(POLICY_MODULE), [HANDOVER, TRUSTED, SWEEP_POLICY_MODULE, MODULE]);
  assert.deepEqual(importersOf(POLICY_AT_MODULE), [
    HANDOVER,
    SWEEP_FILE_MODULE,
    "cli/src/security/audit-gate.mjs",
  ]);
  assert.deepEqual(importersOf(SWEEP_POLICY_MODULE), ["cli/src/factory/sweep/actions-main.mjs"]);
  assert.deepEqual(importersOf(SWEEP_FILE_MODULE), [SWEEP_POLICY_MODULE]);
});

test("nothing outside scripts/ but the audit gate, the two dormant publishers and the copy check imports the module", () => {
  const users = outside().filter((f) => {
    if (IMPORTERS.has(f) || f === COPY_CHECK) return false;
    const text = readFileSync(join(ROOT, f), "utf8");
    return (
      text.includes("security/eligibility.mjs") ||
      (f.startsWith("cli/src/security/") && text.includes("./eligibility.mjs"))
    );
  });
  assert.deepEqual(users, []);
});

test("nothing outside scripts/ and the module calls the test-only factory", () => {
  const users = outside().filter(
    (f) =>
      f !== COPY_CHECK &&
      readFileSync(join(ROOT, f), "utf8").includes("createReportingEligibility"),
  );
  assert.deepEqual(users, []);
});

test("the module, the policy's readers and the key set module reach no network, process or provider", () => {
  const imports = (path) =>
    [...readFileSync(join(ROOT, path), "utf8").matchAll(/^import [\s\S]*? from "([^"]+)";$/gm)].map(
      ([, f]) => f,
    );
  assert.deepEqual(imports(MODULE), ["node:util", "../tags.mjs", "./reporting-policy.mjs"]);
  assert.deepEqual(imports(POLICY_MODULE), [
    "node:fs",
    "../harness/custom/schema.mjs",
    "./repeated-key.mjs",
    "./transfer-key-set.mjs",
  ]);
  assert.deepEqual(imports(POLICY_AT_MODULE), []);
  assert.deepEqual(imports(KEY_SET_MODULE), [
    "node:crypto",
    "node:fs",
    "../harness/custom/schema.mjs",
  ]);
  for (const banned of [
    "node:child_process",
    "node:http",
    "node:https",
    "node:net",
    "fetch(",
    "process.env",
    "import(",
    "require(",
  ]) {
    for (const path of [MODULE, POLICY_MODULE, POLICY_AT_MODULE, KEY_SET_MODULE]) {
      const code = readFileSync(join(ROOT, path), "utf8").replace(/\/\*\*[\s\S]*?\*\//g, "");
      assert.ok(!code.includes(banned), `${banned} in ${path}`);
    }
  }
});
