import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { inspectPatch } from "../cli/src/ci-recovery/verify.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const fixture = (name) => read(`scripts/fixtures/ci-recovery/verify/${name}.diff`);
const inspect = (name) =>
  inspectPatch({ patch: fixture(name), allowedPaths: ["src/**", "test/**", "package.json"] });

const CASES = {
  "fix-only": ["clean", []],
  "fix-with-regression-test": ["clean", []],
  "suppressed-error": ["rejected", ["suppressed-error"]],
  "skipped-test": ["rejected", ["skipped-test"]],
  "removed-assertion": ["rejected", ["assertion-removed"]],
  "changed-expectation": ["needs-approval", ["expectation-changed"]],
  dependency: ["needs-approval", ["dependency-change"]],
};

for (const [name, [verdict, rules]] of Object.entries(CASES)) {
  test(`the real git diff ${name} is ${verdict}`, () => {
    const r = inspect(name);
    assert.equal(r.verdict, verdict);
    assert.deepEqual([...new Set(r.findings.map((f) => f.rule))].sort(), rules);
  });
}

test("a repair that also adds a regression test changes only existing files", () => {
  assert.equal(inspect("fix-with-regression-test").files, 2);
});

test("nothing ships or runs the verification modules yet: only their tests import them", () => {
  const search = spawnSync(
    "git",
    ["grep", "-lE", "ci-recovery/verify(-run)?\\.mjs", "--", "cli", ".github", "examples"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(search.status, 1, "git grep must find nothing");
});

test("the modules start no process and read no environment beyond the PATH", () => {
  for (const file of ["verify.mjs", "verify-run.mjs"]) {
    const source = read(`cli/src/ci-recovery/${file}`);
    assert.ok(!/child_process|node:fs|fetch\(/.test(source), file);
    const reads = source.match(/process\.env[^\n]*/g) ?? [];
    assert.ok(
      reads.every((line) => /process\.env\.PATH/.test(line)),
      reads.join("\n"),
    );
  }
});

test("the modules import only the policy, the glob matcher and each other", () => {
  const imports = ["verify.mjs", "verify-run.mjs"].flatMap((file) =>
    [...read(`cli/src/ci-recovery/${file}`).matchAll(/^import [^;]*? from "([^"]+)";/gm)].map(
      (m) => m[1],
    ),
  );
  assert.deepEqual(imports.sort(), ["../factory/plan/risk.mjs", "./policy.mjs", "./verify.mjs"]);
});
