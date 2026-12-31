// One module calls the run reader and Execution authority, the host reader
// stays out of the Dispatcher's bundle, and the sweep takes the function and
// calls it nowhere. Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BUNDLE_PATH } from "../cli/src/factory/bundle.mjs";
import * as delivery from "../cli/src/security/audit-delivery.mjs";
import * as payload from "../cli/src/security/audit-payload.mjs";
import * as identity from "../cli/src/security/delivery-identity.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/factory/security/evidence.mjs";
const HOST = "cli/src/factory/security/host-run.mjs";
const RUN_SWEEP = "cli/src/factory/sweep/run.mjs";
const ENTRY = "cli/src/factory/sweep/actions-main.mjs";
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const code = (text) => text.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
const count = (text, word) => text.split(word).length - 1;

// The CLI and the bundle are all of the Kit that can run these.
const SHIPPED = readdirSync(join(ROOT, "cli/src"), { recursive: true })
  .filter((f) => f.endsWith(".mjs"))
  .map((f) => relative(ROOT, join(ROOT, "cli/src", f)).replaceAll("\\", "/"));

test("the evidence module alone calls the run reader and Execution authority", () => {
  const calling = (name, own) =>
    SHIPPED.filter((f) => f !== own && new RegExp(`\\b${name}\\b`).test(code(read(f))));
  assert.deepEqual(calling("readWorkflowRun", "cli/src/factory/security/workflow-run.mjs"), [
    MODULE,
  ]);
  assert.deepEqual(calling("executionAuthority", "cli/src/factory/security/attribution.mjs"), [
    MODULE,
  ]);
});

test("the module takes the two readers and not the host's", () => {
  const imports = [...read(MODULE).matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, [
    "../checks/security.mjs",
    "../sweep/security-hold.mjs",
    "./attribution.mjs",
    "./trusted-reads.mjs",
    "./workflow-run.mjs",
  ]);
});

test("the bundle holds the two readers and nothing of the host's", () => {
  const bundle = read(BUNDLE_PATH);
  const joined = [...bundle.matchAll(/^\/\/ ---- (cli\/\S+)$/gm)].map((m) => m[1]);
  assert.ok(joined.includes(MODULE));
  assert.ok(joined.includes("cli/src/factory/security/attribution.mjs"));
  assert.ok(joined.includes("cli/src/factory/security/workflow-run.mjs"));
  assert.ok(joined.includes("cli/src/factory/security/trusted-reads.mjs"));
  // Each production caller hands the reads in, so that one sweep reads each commit once.
  assert.doesNotMatch(read(MODULE), /createTrustedReads\(/);
  assert.ok(!joined.includes(HOST));
  assert.equal(count(bundle, "readHostRun"), 0);
  // The host reader's checks come from these two, so neither is in either.
  for (const from of ["security/local-request.mjs", "run/confidential-record.mjs"]) {
    assert.ok(!joined.some((f) => f.endsWith(from)), from);
  }
});

test("only the module calls its test factory, once, and nothing calls Execution authority's", () => {
  const bundle = read(BUNDLE_PATH);
  assert.equal(count(bundle, "createExecutionAuthority"), 1);
  assert.equal(count(bundle, "export function createExecutionAuthority"), 0);
  assert.equal(count(bundle, "function createExecutionAuthority("), 1);
  assert.equal(count(bundle, "createSecurityEvidence"), 2);
  assert.equal(count(bundle, "function createSecurityEvidence("), 1);
  assert.equal(count(bundle, "const securityEvidence = createSecurityEvidence("), 1);
  assert.deepEqual(
    SHIPPED.filter((f) => f !== MODULE && read(f).includes("createSecurityEvidence")),
    [],
  );
});

test("the bundle's entry hands the function to the sweep, which calls it nowhere", () => {
  const entry = read(ENTRY);
  assert.match(entry, /^import \{ securityEvidence \} from "\.\.\/security\/evidence\.mjs";$/m);
  assert.match(entry, /^ {4}evidence: securityEvidence,$/m);
  assert.match(entry, /reporting: sweepReporting\(\)/);
  assert.equal(count(code(entry), "securityEvidence"), 2);
  const sweep = code(read(RUN_SWEEP));
  assert.doesNotMatch(sweep, /\bevidence\s*\(|\.evidence\b|\bsecurityEvidence\b/);
  // `reporting` goes on whole to nothing, so no other module can call it.
  const members = [...sweep.matchAll(/\breporting\b(\.\w+)?/g)].map((m) => m[1] ?? "");
  assert.deepEqual(members, ["", "", ".delivery", ".caller", ".append"]);
});

test("the moved functions are one each, in a module that loads no schema", () => {
  assert.equal(payload.serialise, identity.canonicalBytes);
  assert.equal(delivery.deliveryIdentity, identity.deliveryIdentity);
  const source = read("cli/src/security/delivery-identity.mjs");
  assert.deepEqual(
    [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]),
    ["node:crypto"],
  );
  assert.doesNotMatch(source, /readFileSync|import\.meta|\.schema\.json/);
});
