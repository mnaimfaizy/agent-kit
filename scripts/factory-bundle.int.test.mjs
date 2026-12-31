// The Kit-owned bundle (.github/agent-factory/sweep.mjs, ADR 0043): it is the
// sweep's modules joined by cli/src/factory/bundle.mjs, it matches that
// output exactly, and it runs on its own, with only `node` and a `gh` on PATH.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { STATES } from "../cli/src/factory/sweep/states.mjs";

import {
  buildBundle,
  buildFromCheckout,
  BUNDLE_PATH,
  moduleOrder,
  REPO_ROOT,
  RUNTIME_BUNDLE_PATH,
  RUNTIME_ENTRY,
  ENTRY,
  SCOPED,
} from "../cli/src/factory/bundle.mjs";

const files = (map) => ({ read: (path) => map[path] ?? null, entry: "a.mjs" });

test("the committed bundle is exactly what the builder makes from the sources", () => {
  assert.equal(
    readFileSync(join(REPO_ROOT, BUNDLE_PATH), "utf8"),
    buildFromCheckout(),
    "stale bundle: run node cli/src/factory/bundle.mjs",
  );
});

test("the plan publisher's runtime bundle is exactly what the builder makes, and exports one object", async () => {
  assert.equal(
    readFileSync(join(REPO_ROOT, RUNTIME_BUNDLE_PATH), "utf8"),
    buildFromCheckout(REPO_ROOT, { entry: RUNTIME_ENTRY, runtime: true }),
    "stale runtime bundle: run node cli/src/factory/bundle.mjs",
  );
  const text = readFileSync(join(REPO_ROOT, RUNTIME_BUNDLE_PATH), "utf8");
  assert.deepEqual(
    [...text.matchAll(/^export\s+(?:const|function)\s+(\w+)/gm)].map((m) => m[1]),
    ["planRuntime"],
  );
  assert.doesNotMatch(text, /^import\s[^\n]*from "\./m, "no relative import is left");
  const { planRuntime } = await import(`${join(REPO_ROOT, RUNTIME_BUNDLE_PATH)}`);
  assert.equal(typeof planRuntime.evaluatePlanResult, "function");
  assert.equal(
    planRuntime.evaluatePlanResult(Buffer.from("## Agent plan\n\nx")).outcome,
    "ineligible",
  );
});

test("with `runtime`, only the entry keeps its exports", () => {
  const out = buildBundle({
    entry: "a.mjs",
    runtime: true,
    read: (path) =>
      ({
        "a.mjs": 'import { b } from "./b.mjs";\nexport const a = b + 1;\n',
        "b.mjs": "export const b = 1;\n",
      })[path] ?? null,
  });
  assert.match(out, /^const b = 1;$/m);
  assert.match(out, /^export const a = b \+ 1;$/m);
});

test("the bundle imports only node: modules, and keeps no relative import", () => {
  const text = readFileSync(join(REPO_ROOT, BUNDLE_PATH), "utf8");
  const specs = [...text.matchAll(/^import\s[^\n]*from "([^"]+)";/gm)].map((m) => m[1]);
  assert.ok(specs.length > 0);
  assert.ok(
    specs.every((s) => s.startsWith("node:")),
    specs.join(", "),
  );
  assert.doesNotMatch(text, /^export\s/m);
});

test("the builder joins modules dependencies first and drops imports and exports", () => {
  const out = buildBundle({
    entry: "a.mjs",
    read: files({
      "a.mjs":
        'import { b } from "./b.mjs";\nimport { join } from "node:path";\nconsole.log(b, join("x"));\n',
      "b.mjs": "export const b = 1;\n",
    }).read,
  });
  assert.ok(out.indexOf("const b = 1;") < out.indexOf("console.log"));
  assert.match(out, /^import \{ join \} from "node:path";$/m);
  assert.doesNotMatch(out, /from "\.\/b\.mjs"/);
  assert.doesNotMatch(out, /^export /m);
});

test("the builder refuses what it cannot join safely", () => {
  const build = (map) => () => buildBundle(files(map));
  assert.throws(
    build({ "a.mjs": 'import x from "left-pad";\n' }),
    /only relative and node: imports/,
  );
  assert.throws(
    build({ "a.mjs": 'import { b as c } from "./b.mjs";\n', "b.mjs": "export const b = 1;\n" }),
    /alias/,
  );
  assert.throws(
    build({
      "a.mjs": 'import { b } from "./b.mjs";\nconst b2 = 1;\nfunction x() {}\n',
      "b.mjs": "export const b = 1;\nexport function x() {}\n",
    }),
    /both declare x/,
  );
  assert.throws(build({ "a.mjs": "const a = 1;\nexport { a };\n" }), /name each export/);
  assert.throws(build({ "a.mjs": 'import { b } from "./gone.mjs";\n' }), /does not exist/);
});

const scopedBuild = (map, options = {}) =>
  buildBundle({ ...files(map), scoped: ["s.mjs"], ...options });
const SCOPE = {
  "a.mjs": 'import { ask } from "./s.mjs";\nconst same = 1;\nconsole.log(same, ask());\n',
  "s.mjs": 'import { inner } from "./t.mjs";\nexport const ask = () => inner();\n',
  "t.mjs": "const same = 2;\nexport function inner() {\n  return same;\n}\n",
};

test("a scoped module and what it imports keep their names to themselves, and one export comes out", () => {
  const out = scopedBuild(SCOPE);
  const said = [];
  new Function("console", out.replace(/^import .*$/gm, ""))({ log: (...v) => said.push(v) });
  assert.deepEqual(said, [[1, 2]]);
  assert.match(out, /^\/\/ t\.mjs, s\.mjs, a\.mjs\.$/m);
  assert.deepEqual(
    [...out.matchAll(/^\/\/ ---- (.+)$/gm)].map((m) => m[1]),
    ["a scope of its own: s.mjs and what it imports", "t.mjs", "s.mjs", "a.mjs"],
  );
  assert.match(out, /^\/\/ prettier-ignore\nconst \{ ask \} = \(\(\) => \{$/m);
  assert.throws(() => buildBundle({ ...files(SCOPE), scoped: [] }), /both declare same/);
});

test("the builder refuses a scope that would leak or hide a name", () => {
  const build = (map) => () => scopedBuild({ ...SCOPE, ...map });
  assert.throws(
    build({
      "a.mjs":
        'import { inner } from "./t.mjs";\nimport { ask } from "./s.mjs";\nconsole.log(inner, ask);\n',
    }),
    /t\.mjs is needed both inside and outside the scope of s\.mjs/,
  );
  assert.throws(
    build({ "s.mjs": "export const ask = 1;\nexport const more = 2;\n" }),
    /s\.mjs must have exactly one export/,
  );
  assert.throws(build({ "s.mjs": "const ask = 1;\n" }), /must have exactly one export/);
  assert.throws(
    build({ "a.mjs": 'import { ask } from "./s.mjs";\nconst ask = 1;\n' }),
    /both declare ask/,
  );
  assert.throws(
    build({
      "s.mjs": 'import { inner } from "./t.mjs";\nconst same = inner;\nexport const ask = 1;\n',
    }),
    /both declare same/,
  );
  assert.throws(
    build({
      "a.mjs": 'import { join } from "node:path";\nimport { ask } from "./s.mjs";\njoin(ask);\n',
      "t.mjs": "const join = 1;\nexport const inner = join;\n",
    }),
    /t\.mjs declares join, a node: import/,
  );
});

test("the builder writes a schema file into the bundle, and refuses any other import.meta", () => {
  const schema = { type: "object", title: "$& it's `one`" };
  const load = (path, tail = "") =>
    `import { readFileSync } from "node:fs";\nconst S = JSON.parse(\n  readFileSync(new URL("${path}", import.meta.url), "utf8"${tail})${tail}\n);\nconsole.log(S);\n`;
  const build = (text) =>
    buildBundle(files({ "a.mjs": text, "x.schema.json": JSON.stringify(schema, null, 2) }));
  for (const tail of ["", ","]) {
    const out = build(load("./x.schema.json", tail));
    const said = [];
    new Function("console", out.replace(/^import .*$/gm, ""))({ log: (v) => said.push(v) });
    assert.deepEqual(said, [schema]);
  }
  assert.throws(
    () => build(load("./gone.schema.json")),
    /gone\.schema\.json, which does not exist/,
  );
  assert.throws(() => build(load("./x.json")), /uses import\.meta/);
  assert.throws(() => build("console.log(import.meta.url);\n"), /uses import\.meta/);
});

test("the policy's scope aside, the bundle is the plain join of the sweep's modules", () => {
  const read = (path) => readFileSync(join(REPO_ROOT, path), "utf8");
  const text = read(BUNDLE_PATH);
  const [open, close] = ["// ---- a scope of its own: ", "\n})();\n"];
  assert.equal(text.split(open).length, 2, "one scope");
  assert.deepEqual([...SCOPED], ["cli/src/factory/sweep/policy-file.mjs"]);
  const from = text.indexOf(open);
  const to = text.indexOf(close, from) + close.length;
  const outside = `${text.slice(0, from)}${text.slice(to + 1)}`;
  const plain = moduleOrder(ENTRY, read, SCOPED)
    .filter((path) => !SCOPED.includes(path))
    .map((path) => {
      const body = read(path)
        // A module's literal read of its schema stands in the bundle as that schema.
        .replace(
          /JSON\.parse\(\s*readFileSync\(\s*new URL\(\s*"([^"]+\.schema\.json)",\s*import\.meta\.url,?\s*\),\s*"utf8",?\s*\),?\s*\)/g,
          (_, spec) => JSON.stringify(JSON.parse(read(join(dirname(path), spec)))),
        )
        .replace(/^import\s+(?:[\s\S]*?\s+from\s+)?"[^"]+";[ \t]*\n/gm, "")
        .replace(/^export\s+/gm, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      return `// ---- ${path}\n${body}\n`;
    })
    .join("\n");
  assert.ok(outside.endsWith(plain), "every part outside the scope is its module's text");
  const inside = [...text.slice(from, to).matchAll(/^\/\/ ---- (cli\/\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(inside, moduleOrder(SCOPED[0], read));
  assert.ok(!text.includes("import.meta"));
});

// A fake `gh` on PATH that records its calls and answers an empty tracker.
function fakeGhDir() {
  const dir = mkdtempSync(join(tmpdir(), "factory-bundle-"));
  const log = join(dir, "calls.log");
  const script = join(dir, "gh");
  const repository = Object.fromEntries(
    Array.from({ length: STATES.length }, (_, i) => [
      `s${i}`,
      { pageInfo: { hasNextPage: false }, nodes: [] },
    ]),
  );
  writeFileSync(
    script,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");
process.stdout.write(${JSON.stringify(JSON.stringify({ data: { repository } }))});
`,
  );
  chmodSync(script, 0o755);
  return { dir, log };
}

function runBundle(env) {
  const { dir, log } = fakeGhDir();
  const result = spawnSync(process.execPath, [join(REPO_ROOT, BUNDLE_PATH)], {
    encoding: "utf8",
    env: { PATH: `${dir}:${dirname(process.execPath)}`, ...env },
  });
  let calls = "";
  try {
    calls = readFileSync(log, "utf8");
  } catch {
    // no gh call was made
  }
  return { ...result, calls };
}

test("run by node alone, with the Kill switch off, the bundle makes no gh call", () => {
  const r = runBundle({ GITHUB_REPOSITORY: "o/r" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls, "");
  assert.match(r.stdout, /not exactly `true`/);
});

test("run by node alone, with the Kill switch on, the bundle makes one GraphQL read of an empty tracker", () => {
  const r = runBundle({
    GITHUB_REPOSITORY: "o/r",
    AGENT_KIT_FACTORY_ENABLED: "true",
    AGENT_KIT_FACTORY_DAILY_TOKENS: "",
    GITHUB_RUN_ID: "5",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.match(/^api graphql /gm).length, 1, "one GraphQL read");
  // The rest: the default branch, and the factory config read from it.
  assert.ok(r.calls.match(/^api /gm).length <= 3, r.calls);
  assert.match(r.stdout, /0 actions, 0 failed/);
});

test("the bundle refuses to run with no repository", () => {
  const r = runBundle({});
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no repository/);
});
