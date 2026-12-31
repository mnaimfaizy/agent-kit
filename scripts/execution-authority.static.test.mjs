// Execution authority stays dormant and reuses what it joins on: nothing
// outside scripts/ imports it or calls its test-only factory, it imports
// neither the security outcome nor a copy of the delivery identity, and its
// page, glossary entry and docs-map row are in place. Static: it reads
// tracked files and starts nothing.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODULE = "cli/src/factory/security/attribution.mjs";
const PAGE = "docs/design/execution-authority.md";
// The one importer, and the bundle that carries both.
const IMPORTER = "cli/src/factory/security/evidence.mjs";
const BUNDLE = ".github/agent-factory/sweep.mjs";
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
const source = () => readFileSync(join(ROOT, MODULE), "utf8");

test("one module imports the module, and the bundle carries it", () => {
  const users = outside().filter((f) => {
    const text = readFileSync(join(ROOT, f), "utf8");
    return text.includes("security/attribution.mjs") || text.includes("./attribution.mjs");
  });
  assert.deepEqual(users, [BUNDLE, IMPORTER]);
});

test("nothing outside scripts/ and the module calls the test-only factory", () => {
  const users = outside().filter((f) =>
    readFileSync(join(ROOT, f), "utf8").includes("createExecutionAuthority"),
  );
  // The bundle carries the factory's definition with the module, and no call of it.
  assert.deepEqual(users, [BUNDLE]);
  const bundle = readFileSync(join(ROOT, BUNDLE), "utf8");
  assert.equal(bundle.split("createExecutionAuthority").length, 2);
  assert.match(bundle, /^function createExecutionAuthority\(\{ shown \} = \{\}\) \{$/m);
});

// Suites and helpers under scripts/ may call the factory, so an import that
// reaches one from elsewhere would carry the factory out with it. The CLI ships
// without scripts/, so nothing under cli/ may import from it at all.
test("nothing outside scripts/ reaches the factory through a file under scripts/", () => {
  const SPECIFIER = /(?:from\s*|import\()\s*["']([^"']*\bscripts\/[^"']*)["']/g;
  const users = [];
  for (const f of outside()) {
    for (const [, specifier] of readFileSync(join(ROOT, f), "utf8").matchAll(SPECIFIER)) {
      const target = relative(ROOT, resolve(ROOT, dirname(f), specifier)).replaceAll("\\", "/");
      if (!target.startsWith("scripts/")) continue;
      let text = "";
      try {
        text = readFileSync(join(ROOT, target), "utf8");
      } catch {
        text = "";
      }
      const reaches = text.includes("createExecutionAuthority") || text.includes("attribution.mjs");
      if (f.startsWith("cli/") || reaches) users.push(`${f} -> ${target}`);
    }
  }
  assert.deepEqual(users, []);
});

test("the module imports only the receipt schema's reader and the delivery identity", () => {
  const imports = [...source().matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), [
    "../../harness/custom/schema.mjs",
    "../../security/delivery-identity.mjs",
    "node:fs",
    "node:util",
  ]);
  assert.ok(!source().includes("outcome.mjs"));
  assert.ok(!source().includes("createHash"), "the delivery identity is reused, not copied");
  const files = [...source().matchAll(/new URL\("([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(files, ["../../../delivery-receipt.schema.json"]);
});

test("no profile is held as shown in the module", () => {
  assert.match(source(), /^const SHOWN = Object\.freeze\(\[\]\);$/m);
});

test("the module reaches no network, process or provider", () => {
  for (const banned of [
    "node:child_process",
    "node:http",
    "node:https",
    "node:net",
    "fetch(",
    "process.",
    "Date.now",
  ]) {
    assert.ok(!source().includes(banned), `${banned} found in the module`);
  }
});

test("the page, the glossary entry and the docs-map row are in place", () => {
  const page = readFileSync(join(ROOT, PAGE), "utf8");
  assert.match(page, /attribution\.mjs/);
  const glossary = readFileSync(join(ROOT, "GLOSSARY.md"), "utf8");
  const gates = glossary.slice(
    glossary.indexOf("### Gates and trust"),
    glossary.indexOf("### Manual QA"),
  );
  const entry = gates.slice(gates.indexOf("**Execution authority**:"));
  assert.ok(gates.includes("**Execution authority**:"));
  assert.match(entry.split("\n\n")[0], /_Avoid_: .*Execution record/);
  const map = readFileSync(join(ROOT, "docs/agents/docs-map.md"), "utf8");
  const row = map.split("\n").find((l) => l.startsWith("| `cli/src/factory/plan/`, `build/`"));
  assert.ok(row.includes(`\`${PAGE}\``));
});
