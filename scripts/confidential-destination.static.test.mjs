// The Confidential destination's two record schemas, what it imports, the
// rights its requests need of the reporting token, and
// that nothing but the dormant publisher imports it.
// Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { executionEntry, reportBody } from "../cli/src/security/confidential-destination.mjs";
import { TOKEN_PERMISSIONS } from "../cli/src/security/app-token.mjs";
import { deliveryDigest } from "../cli/src/security/audit-delivery.mjs";
import { FACTS, STOPPED, SUBJECT, executionOf } from "./audit-delivery-fakes.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";
import { parseWorkflow, readFile, stepNamed } from "./security-confidential-fixtures.mjs";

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

/** Each right that the page's table asks for, by the page's name for it, with its highest level. */
function rightsOfPage() {
  const page = readFile("docs/design/confidential-destination.md");
  const [, section] = page.split("\n## Reads and permissions\n");
  const rights = {};
  for (const row of section.split("\n## ")[0].match(/^\| `[A-Z]+ .*$/gm)) {
    const cell = row.split("|").at(-2).trim();
    if (cell === "none listed") continue;
    const [, name, level] = /^(\w+) \((read|write)\)$/.exec(cell);
    if (rights[name] !== "write") rights[name] = level;
  }
  return rights;
}
function needed(inputs) {
  const rights = Object.entries(rightsOfPage());
  for (const [name] of rights) assert.ok(inputs[name], `no input is known for ${name}`);
  return Object.fromEntries(rights.map(([name, level]) => [inputs[name], level]));
}

// One missing right fails only on GitHub, at the first delivery.
test("the reporting token has each right that the requests need, and no other", () => {
  const { metadata, ...asked } = needed({
    Administration: "permission-administration",
    Contents: "permission-contents",
    Issues: "permission-issues",
    Metadata: "metadata",
    Webhooks: "permission-repository-hooks",
  });
  // The action has no need of it: every App token may read metadata.
  assert.equal(metadata, "read");
  const given = Object.entries(
    stepNamed(parseWorkflow(), "publish", "Mint the reporting token").with,
  );
  assert.deepEqual(
    Object.fromEntries(given.filter(([name]) => name.startsWith("permission-"))),
    asked,
  );
});

test("the token of the local publisher has the same rights, by the names of GitHub's reference", () => {
  assert.deepEqual(
    { ...TOKEN_PERMISSIONS },
    needed({
      Administration: "administration",
      Contents: "contents",
      Issues: "issues",
      Metadata: "metadata",
      Webhooks: "repository_hooks",
    }),
  );
  assert.ok(Object.isFrozen(TOKEN_PERMISSIONS));
});

test("the table of rights names every request the module makes, and no other", () => {
  const calls = [
    ...readFile(MODULE).matchAll(
      /(?<!function )\b(read|everyPage|send)\(\s*io,\s*(?:"([A-Z]+)",\s*)?([^,)]+)/g,
    ),
  ];
  const passedOn = calls.filter(([, , , path]) => !/^[`"]\//.test(path));
  // `read` and `everyPage` hand on the path of their caller, which is matched itself.
  assert.equal(passedOn.length, 2);
  assert.equal(readFile(MODULE).split("io.request(").length, 2);
  const made = calls
    .filter(([, , , path]) => /^[`"]\//.test(path))
    .map(([, , method = "GET", path]) =>
      `${method} ${path.slice(1, -1)}`
        .replace(/\/repos\/\$\{\w+\}/, "/repos/{owner}/{repo}")
        .replace(/\?.*$/, "")
        .replace("${path}", "{path}"),
    );
  const page = readFile("docs/design/confidential-destination.md");
  const listed = [...page.matchAll(/^\| `([A-Z]+ [^`?]+)[^`]*` +\|/gm)].map(
    ([, request]) => request,
  );
  assert.deepEqual([...new Set(made)].sort(), [...new Set(listed)].sort());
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
