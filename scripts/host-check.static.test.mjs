// What keeps the CLI's side of the host's package check in one place: its path
// and its reasons are the tool's own, nothing else in the CLI names the place,
// and the modules that the engine loads name no command of the publisher.
// Static: it reads the source as text and starts nothing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { HOST_TOOL, TOOL_REASONS } from "../cli/src/host-check.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const code = (path) => read(path).replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");

const CHECK = "cli/src/host-check.mjs";

test("the path in the CLI is the tool's own", () => {
  const [, place] = /^const PLACE = "([^"]+)";$/m.exec(read("scripts/host-package.mjs"));
  assert.equal(HOST_TOOL, `${place}/agent-kit/scripts/host-package.mjs`);
  assert.ok(code(CHECK).includes(`const PLACE = "${place}";`));
});

test("no other file of the CLI names the folder", () => {
  const naming = readdirSync(join(ROOT, "cli"), { recursive: true })
    .map((name) => join("cli", name))
    .filter((path) => !path.includes("node_modules") && statSync(join(ROOT, path)).isFile())
    .filter((path) => read(path).includes("agent-kit-confidential"))
    .sort();
  // The publisher's name of itself to GitHub, which is no path.
  assert.deepEqual(naming, [CHECK, "cli/src/security/publisher.mjs"]);
  assert.equal(
    read("cli/src/security/publisher.mjs")
      .match(/agent-kit-confidential\S*/g)
      .join(),
    'agent-kit-confidential-publisher";',
  );
});

test("the reasons are those of the tool's page, in its order", () => {
  const page = read("docs/design/host-package.md");
  const table = page.slice(page.indexOf("## The refusals"), page.indexOf("## What it cannot"));
  const rows = [...table.matchAll(/^\| `([a-z-]+)`/gm)].map(([, reason]) => reason);
  assert.deepEqual([...TOOL_REASONS], rows);
});

test("the CLI's copy of the result's schema is the tool's, byte for byte", () => {
  const bytes = (path) => readFileSync(join(ROOT, path));
  assert.ok(
    bytes("cli/host-package-result.schema.json").equals(
      bytes("scripts/host-package-result.schema.json"),
    ),
  );
  assert.ok(JSON.parse(read("cli/package.json")).files.includes("host-package-result.schema.json"));
});

test("the modules that the engine loads for the check name no command of the publisher", () => {
  for (const path of [CHECK, "cli/src/host-starter.mjs"]) {
    assert.doesNotMatch(read(path), /publish-local|security publish|publisher/i, path);
  }
});

test("the tool is started by one function, with PATH alone and nothing of this process", () => {
  const text = code("cli/src/exec.mjs");
  const at = text.indexOf("export function startHostCheck(");
  const body = text.slice(at, text.indexOf("\n}\n", at));
  assert.match(body, /spawnChild\(process\.execPath, \[hostTool, "check", \.\.\.options\], \{/);
  assert.match(body, /env: \{ PATH: process\.env\.PATH, NODE_V8_COVERAGE: undefined \},/);
  assert.match(body, /shell: false,\s*detached: true,/);
  assert.match(body, /stdio: \["ignore", "pipe", "pipe"\]/);
  assert.equal(body.match(/process\.env\b/g).length, 1);
});
