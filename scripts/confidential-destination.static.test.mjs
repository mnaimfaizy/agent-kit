// The Confidential destination's two record schemas, what it imports, and
// that nothing but the dormant publisher imports it.
// Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { executionEntry, reportBody } from "../cli/src/security/confidential-destination.mjs";
import { deliveryDigest } from "../cli/src/security/audit-delivery.mjs";
import { FACTS, STOPPED, SUBJECT, executionOf } from "./audit-delivery-fakes.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";

const MODULE = "cli/src/security/confidential-destination.mjs";
const schema = (name) => JSON.parse(readFileSync(join(ROOT, `cli/${name}.schema.json`), "utf8"));
const body = ({ $schema, title, description, ...rest }) => rest;
const DELIVERY = "d".repeat(64);
const argsOf = (subject) => ({
  delivery: DELIVERY,
  digest: deliveryDigest(FACTS, subject).sha256,
  subject,
  execution: executionOf(subject),
  facts: FACTS,
});

function markerOf(text) {
  const line = text.split("\n", 1)[0];
  return JSON.parse(line.slice("<!-- agent-kit-delivery ".length, -" -->".length));
}

test("both record schemas are at version 1 and refuse any other version", () => {
  const entries = [STOPPED, SUBJECT["full-clean"], SUBJECT["pr-introduced"]].map((s) =>
    JSON.parse(executionEntry(argsOf(s)).toString("utf8")),
  );
  const marker = markerOf(reportBody(argsOf(SUBJECT["full-medium"])));
  const docs = [
    ...entries.map((e) => ["delivery-execution-entry", e, ["marker", "entry"]]),
    ["delivery-report-marker", marker, [null]],
  ];
  for (const [name, doc, places] of docs) {
    const s = schema(name);
    assert.deepEqual(problems(s, doc), [], name);
    for (const place of places) {
      const at = (d) => (place === null ? d : d[place]);
      for (const version of [0, 2, "1", null]) {
        const bad = structuredClone(doc);
        at(bad).version = version;
        assert.notDeepEqual(problems(s, bad), [], `${name} ${place} at ${version}`);
      }
      const none = structuredClone(doc);
      delete at(none).version;
      assert.notDeepEqual(problems(s, none), [], `${name} ${place} without a version`);
    }
  }
});

test("each repeated part of the entry schema is the schema it repeats", () => {
  const entry = schema("delivery-execution-entry");
  assert.deepEqual(entry.properties.marker, body(schema("delivery-report-marker")));
  const envelope = schema("audit-envelope").properties;
  for (const key of ["mode", "head", "base", "completion"]) {
    assert.deepEqual(entry.properties.entry.properties[key], envelope[key], key);
  }
  const facts = schema("delivery-execution-facts").properties;
  for (const key of ["run", "harness", "kit", "usage"]) {
    assert.deepEqual(entry.properties.entry.properties[key], facts[key], key);
  }
});

test("the entry schema holds no field for finding text, a count, a severity or a repository name", () => {
  const { properties } = schema("delivery-execution-entry").properties.entry;
  assert.deepEqual(Object.keys(properties).sort(), [
    "base",
    "completion",
    "harness",
    "head",
    "kit",
    "mode",
    "result",
    "run",
    "source",
    "usage",
    "version",
  ]);
});

test("the module imports only security modules, the schema subset and node: built-ins without network or process access", () => {
  const source = readFileSync(join(ROOT, MODULE), "utf8");
  const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map(([, from]) => from);
  assert.deepEqual(imports.sort(), [
    "../harness/custom/schema.mjs",
    "./audit-delivery.mjs",
    "./audit-payload.mjs",
    "node:crypto",
    "node:fs",
  ]);
  assert.ok(!/\bimport\s*\(/.test(source), "no dynamic import");
  for (const word of ["fetch", "process", "console", "require(", "child_process", "http", "net"]) {
    assert.ok(!new RegExp(`\\b${word.replace("(", "\\(")}`).test(source), word);
  }
  const reads = [...source.matchAll(/readFileSync\(([^;]+)\)/g)].map(([, a]) => a);
  assert.deepEqual(reads, ['new URL(`../../${name}.schema.json`, import.meta.url), "utf8")']);
  assert.deepEqual(
    [...source.matchAll(/schemaOf\("([^"]+)"\)/g)].map(([, n]) => n),
    ["delivery-report-marker", "delivery-execution-entry"],
  );
  assert.ok(!/\bcause\s*[:,}]/.test(source), "no error carries a cause");
});

test("nothing imports the module but the dormant publisher and its suites", () => {
  const tracked = ["cli", "scripts", ".github"]
    .flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true }).map((f) => join(dir, f)))
    .filter((f) => /\.(mjs|js|sh|yml)$/.test(f) && !f.includes("node_modules"))
    .filter((f) => f !== MODULE && !f.startsWith("scripts/confidential-destination"))
    // It names the module only to exempt it from its own rule.
    .filter((f) => f !== "scripts/audit-delivery.static.test.mjs")
    .filter((f) => f !== "cli/src/security/publisher.mjs")
    .filter((f) => !/^scripts\/confidential-publisher[^/]*\.test\.mjs$/.test(f));
  for (const file of tracked) {
    const text = readFileSync(join(ROOT, file), "utf8");
    assert.ok(!text.includes("confidential-destination"), file);
  }
});
