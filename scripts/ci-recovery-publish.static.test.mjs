import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const code = (path) => read(path).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
const importsOf = (path) => [...read(path).matchAll(/from "([^"]+)"/g)].map((m) => m[1]);

test("no module spawns a process itself, and none calls a model or GitHub", () => {
  for (const path of ["publish.mjs", "publish-checks.mjs"])
    assert.doesNotMatch(
      code(`cli/src/ci-recovery/${path}`),
      /child_process|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|node:fs|node:net|node:http|harness|\bmodel\b|\bgh\(/i,
    );
  assert.deepEqual(importsOf("cli/src/ci-recovery/publish-git.mjs").sort(), [
    "../factory/checks/bundle-paths.mjs",
    "node:fs",
    "node:os",
    "node:path",
  ]);
  assert.doesNotMatch(code("cli/src/ci-recovery/publish-git.mjs"), /\bfetch\(|\bgh\b|model/i);
});

test("the push is guarded by a lease on the head and never forced", () => {
  const source = code("cli/src/ci-recovery/publish-git.mjs");
  assert.match(source, /--force-with-lease=\$\{ref\}:\$\{expect\}/);
  assert.doesNotMatch(source, /["'`]--force["'`]|["'`]-f["'`]|\+\$\{/);
  assert.equal([...source.matchAll(/"push"/g)].length, 1);
});

test("the publication modules import nothing from .github or a workflow", () => {
  for (const path of ["publish.mjs", "publish-checks.mjs", "publish-git.mjs"])
    for (const spec of importsOf(`cli/src/ci-recovery/${path}`))
      assert.doesNotMatch(spec, /\.github/);
});

test("no workflow, runtime or installation file refers to the publication modules", () => {
  for (const path of [
    ".github/agent-runtime/agent-command.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-factory/sweep.mjs",
    ".github/workflows/dogfood-review-response.yml",
  ])
    assert.doesNotMatch(read(path), /ci-recovery\/publish/);
});

test("the docs map names the modules once and the changelog holds one line", () => {
  const rows = read("docs/agents/docs-map.md")
    .split("\n")
    .filter((l) => l.includes("cli/src/ci-recovery/publish*.mjs"));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /docs\/security-model\.md/);
  assert.match(read("docs/security-model.md"), /## CI recovery publication/);
  // The release moves [Unreleased] into a dated section, so the line is counted across the file.
  const changelog = read("CHANGELOG.md");
  assert.equal(
    changelog.split("\n").filter((l) => l.includes("ci-recovery/publish.mjs")).length,
    1,
  );
});
