import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { SKILL } from "./repo.mjs";

const { inspectPatch, globToRegExp, RULES, MAX_FILES } = await import(join(SKILL, "rules.mjs"));

const diff = (path, removed = [], added = [], header = "") =>
  [
    `diff --git a/${path} b/${path}`,
    header,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1,3 +1,3 @@",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    "",
  ].join("\n");

const rules = (patch, allowedPaths = ["**"]) =>
  inspectPatch({ patch, allowedPaths })
    .findings.map((f) => f.rule)
    .sort();

test("a plain source edit is clean and a reflowed assertion asks", () => {
  assert.equal(
    inspectPatch({
      patch: diff("src/a.mjs", ["const a=1"], ["const a = 1;"]),
      allowedPaths: ["src/**"],
    }).verdict,
    "clean",
  );
  // A reflowed assertion cannot be told from an edited one by lines alone, so it asks rather than passes.
  const reflow = diff("tests/a.test.mjs", ["assert.equal(a, b);"], ["assert.equal(", "a,", "b);"]);
  assert.deepEqual(rules(reflow), ["expectation-changed"]);
});

test("each rejecting rule has a patch that trips it", () => {
  const cases = {
    "suppressed-error": [
      diff("src/a.mjs", [], ["// eslint-disable-next-line"]),
      diff("src/a.mjs", [], ["try { f(); } catch (e) {}"]),
      diff("src/a.mjs", [], ["try { f(); } catch (e) {", "}"]),
      diff("src/a.py", [], ["except ValueError:", "    pass"]),
      diff("src/a.sh", [], ["make test || true"]),
      diff("src/a.sh", [], ["set +e"]),
      diff("src/a.mjs", [], ["f().catch(() => {", "})"]),
      diff("src/a.mjs", [], ["try { f(); } catch (e) {", "  // ignore", "}"]),
      diff("src/a.mjs", [], ["try { f(); } catch (e) {", "", "}"]),
      diff("src/a.mjs", [], ["try { f(); } catch (e) { /* ignore */ }"]),
      diff("src/a.py", [], ["except ValueError:  # nothing to do", "    # ignore", "", "    pass"]),
    ],
    "skipped-test": [
      diff("tests/a.test.mjs", [], ['test.skip("x", () => {});']),
      diff("tests/a.test.mjs", [], ['it.only("x", () => {});']),
      diff("tests/test_a.py", [], ["@pytest.mark.skip"]),
    ],
    "excluded-check": [diff("jest.config.js", [], ["testPathIgnorePatterns: ['x'],"])],
    "retry-added": [diff("src/a.mjs", [], ["retries: 3,"])],
    "assertion-removed": [diff("tests/a.test.mjs", ["assert.equal(a, 1);"], [])],
    "weakened-assertion": [diff("tests/a.test.mjs", ["assert.equal(a, 1);"], ["assert.ok(true);"])],
    "test-removed": [
      diff(
        "tests/a.test.mjs",
        ['test("x", () => {', "  assert.ok(a);", "});"],
        ["assert.ok(a);", "assert.ok(b);", "assert.ok(c);"],
      ),
    ],
    "coverage-lowered": [diff("package.json", ['  "branches": 90'], ['  "branches": 80'])],
    "protected-path": [
      diff(".github/workflows/ci.yml", ["a"], ["b"]),
      diff("ci-recovery.config.yml", ["a"], ["b"]),
    ],
    "file-created": [diff("src/new.mjs", [], ["x"], "new file mode 100644")],
    "file-deleted": [diff("src/old.mjs", ["x"], [], "deleted file mode 100644")],
  };
  for (const [rule, patches] of Object.entries(cases))
    for (const patch of patches) {
      assert.ok(rules(patch).includes(rule), `${rule}: ${patch}`);
      assert.equal(inspectPatch({ patch, allowedPaths: ["**"] }).verdict, "rejected", rule);
    }
});

test("a rename counts as creating and deleting, so a moved protected file is still a protected file", () => {
  const rename = [
    "diff --git a/.github/workflows/ci.yml b/src/ci.yml",
    "rename from .github/workflows/ci.yml",
    "rename to src/ci.yml",
    "",
  ].join("\n");
  const found = rules(rename);
  for (const rule of ["file-created", "file-deleted", "protected-path"])
    assert.ok(found.includes(rule), rule);
});

test("each approval rule asks, and none rejects", () => {
  const cases = {
    "expectation-changed": diff(
      "tests/a.test.mjs",
      ["assert.equal(a, 1);"],
      ["assert.equal(a, 2);"],
    ),
    "snapshot-change": diff("tests/__snapshots__/a.snap", ["a"], ["b"]),
    "dependency-change": diff("package-lock.json", ["a"], ["b"]),
    "check-command-change": diff("package.json", ['  "test": "node a"'], ['  "test": "node b"']),
    "unreviewable-binary": [
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
      "",
    ].join("\n"),
  };
  for (const [rule, patch] of Object.entries(cases)) {
    assert.equal(RULES[rule], "approval");
    assert.deepEqual(rules(patch), [rule], rule);
    assert.equal(inspectPatch({ patch, allowedPaths: ["**"] }).verdict, "needs-approval", rule);
  }
});

test("a commented-out assertion is not a kept one", () => {
  const patch = diff("tests/a.test.mjs", ["assert.equal(a, 1);"], ["// assert.equal(a, 1);"]);
  assert.ok(rules(patch).includes("assertion-removed"));
});

test("scope: nothing is in scope without globs, and a glob does not cross folders unless it says so", () => {
  const patch = diff("src/deep/a.mjs", ["a"], ["b"]);
  assert.deepEqual(rules(patch, []), ["out-of-scope"]);
  assert.deepEqual(rules(patch, ["src/*"]), ["out-of-scope"]);
  assert.deepEqual(rules(patch, ["src/**"]), []);
  assert.deepEqual(rules(patch, ["src/"]), []);
  assert.deepEqual(rules(patch, ["src/deep/a.mjs"]), []);
  assert.equal(globToRegExp("src/a.mjs").test("src/aXmjs"), false);
});

test("an empty patch and an oversized one are rejected", () => {
  assert.deepEqual(rules(""), ["empty-patch"]);
  const many = Array.from({ length: MAX_FILES + 1 }, (_, i) =>
    diff(`src/f${i}.mjs`, ["a"], ["b"]),
  ).join("\n");
  assert.ok(rules(many).includes("too-many-files"));
  const long = diff(
    "src/a.mjs",
    [],
    Array.from({ length: 401 }, (_, i) => `const x${i} = 1;`),
  );
  assert.ok(rules(long).includes("too-many-lines"));
});

test("a patch that only grows a test file is additive", () => {
  const patch = diff("tests/a.test.mjs", [], ['test("more", () => {', "  assert.ok(a);", "});"]);
  assert.equal(inspectPatch({ patch, allowedPaths: ["**"] }).additiveTest, true);
  const edit = diff("tests/a.test.mjs", ["assert.ok(b);"], ['test("more", () => {']);
  assert.equal(inspectPatch({ patch: edit, allowedPaths: ["**"] }).additiveTest, false);
});

test("a change to checker or runner config asks for approval", () => {
  for (const path of [
    "eslint.config.js",
    ".eslintrc.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "pyproject.toml",
    ".prettierignore",
    ".mocharc.yml",
    "ruff.toml",
    "pytest.ini",
    "web/vitest.config.ts",
    ".pre-commit-config.yaml",
    "Makefile",
  ])
    assert.deepEqual(
      rules(diff(path, ['"strict": true'], ['"strict": false'])),
      ["check-command-change"],
      path,
    );
  assert.deepEqual(rules(diff("src/eslint.config.js.bak", ["a"], ["b"])), []);
});

test("a script the checks run asks for approval, a test file the checks run does not by that rule", () => {
  const scripted = (patch) =>
    inspectPatch({ patch, allowedPaths: ["**"], runnerFiles: ["scripts/lint.mjs"] });
  assert.deepEqual(
    scripted(diff("scripts/lint.mjs", ["a"], ["b"])).findings.map((f) => f.rule),
    ["check-command-change"],
  );
  const testFile = inspectPatch({
    patch: diff("tests/a.test.mjs", [], ['test("more", () => {', "});"]),
    allowedPaths: ["**"],
    runnerFiles: ["tests/a.test.mjs"],
  });
  assert.equal(testFile.verdict, "clean");
});

test("a diff -u patch without git headers is read, and a removed line that looks like a header is not", () => {
  const plain = "--- a/src/a.mjs\t2026-01-01\n+++ b/src/a.mjs\t2026-01-02\n@@ -1 +1 @@\n-a\n+b\n";
  const found = inspectPatch({ patch: plain, allowedPaths: ["src/**"] });
  assert.equal(found.verdict, "clean");
  assert.deepEqual(found.files, ["src/a.mjs"]);
  const two = `${plain}--- a/src/b.mjs\n+++ b/src/b.mjs\n@@ -1 +1 @@\n--- a note\n+b\n`;
  assert.deepEqual(inspectPatch({ patch: two, allowedPaths: ["src/**"] }).files, [
    "src/a.mjs",
    "src/b.mjs",
  ]);
  const created = "--- /dev/null\n+++ b/src/new.mjs\n@@ -0,0 +1 @@\n+x\n";
  assert.ok(rules(created).includes("file-created"));
});
