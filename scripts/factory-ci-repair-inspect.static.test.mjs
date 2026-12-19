// The repair Stage's patch rules against the recovery module's, over one corpus.
import assert from "node:assert/strict";
import { test } from "node:test";

import { repairPatchRules } from "../cli/src/factory/ci-repair/inspect.mjs";
import { inspectPatch, RULES } from "../cli/src/ci-recovery/verify.mjs";
import { CI_RECOVERY_POLICY_PATH } from "../cli/src/ci-recovery/policy.mjs";

const diff = (path, { removed = [], added = [], status = "modified", to = path } = {}) =>
  [
    `diff --git a/${path} b/${to}`,
    ...(status === "added" ? ["new file mode 100644"] : []),
    ...(status === "deleted" ? ["deleted file mode 100644"] : []),
    ...(status === "renamed" ? [`rename from ${path}`, `rename to ${to}`] : []),
    `--- ${status === "added" ? "/dev/null" : `a/${path}`}`,
    `+++ ${status === "deleted" ? "/dev/null" : `b/${to}`}`,
    "@@ -1,9 +1,9 @@",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    "",
  ].join("\n");

const covers = (path) => /^(src|tests)\//.test(path);
const ALLOWED = ["src/**", "tests/**"];

const refused = {
  "a suppression comment": diff("src/a.mjs", { added: ["x(); // eslint-disable-line"] }),
  "an empty catch": diff("src/a.mjs", { added: ["try { x(); } catch (e) {}"] }),
  "an empty catch over two lines": diff("src/a.mjs", { added: ["try { x(); } catch (e) {", "}"] }),
  "an or-true": diff("src/a.mjs", { added: ["run || true"] }),
  "a python pass handler": diff("src/a.py", { added: ["except Exception: pass"] }),
  "a skipped test": diff("tests/a.test.mjs", { added: ["it.skip('x', () => {});"] }),
  "an only test": diff("tests/a.test.mjs", { added: ["test.only('x', () => {});"] }),
  "a pytest skip": diff("tests/test_a.py", { added: ["@pytest.mark.skip"] }),
  "a removed assertion": diff("tests/a.test.mjs", { removed: ["assert.equal(a, 1);"] }),
  "a removed test": diff("tests/a.test.mjs", { removed: ["it('does x', () => {"] }),
  "a trivial assertion": diff("tests/a.test.mjs", { added: ["assert.ok(true);"] }),
  "a changed expectation": diff("tests/a.test.mjs", {
    removed: ["assert.equal(a, 1);"],
    added: ["assert.equal(a, 2);"],
  }),
  "an excluded check": diff("src/a.mjs", { added: ["testPathIgnorePatterns: ['x']"] }),
  "a retry": diff("src/a.mjs", { added: ["retries: 3"] }),
  "a recovery policy edit": diff(CI_RECOVERY_POLICY_PATH, { added: ["enabled: true"] }),
  "a binary change": [
    "diff --git a/src/a.png b/src/a.png",
    "index 1111111..2222222 100644",
    "Binary files a/src/a.png and b/src/a.png differ",
    "",
  ].join("\n"),
  "a workflow edit": diff(".github/workflows/ci.yml", { added: ["on: push"] }),
  "a lowered coverage threshold": diff("package.json", {
    removed: ['"lines": 90'],
    added: ['"lines": 50'],
  }),
  "a changed check script": diff("package.json", {
    removed: ['"test": "node --test"'],
    added: ['"test": "true"'],
  }),
  "a lockfile": diff("package-lock.json", { added: ["x"] }),
  "a dependency": diff("package.json", { added: ['"left-pad": "^1.0.0"'] }),
  "a snapshot": diff("tests/__snapshots__/a.snap", { added: ["x"] }),
  "a created file": diff("src/new.mjs", { status: "added", added: ["x"] }),
  "a deleted file": diff("src/a.mjs", { status: "deleted", removed: ["x"] }),
  "a renamed file": diff("src/a.mjs", { status: "renamed", to: "src/b.mjs" }),
  "a path outside the plan": diff("docs/a.md", { added: ["x"] }),
  "no change at all": "",
  "too many lines": diff("src/a.mjs", { added: Array.from({ length: 151 }, (_, i) => `x${i}();`) }),
  "too many files": Array.from({ length: 6 }, (_, i) =>
    diff(`src/f${i}.mjs`, { added: ["x();"] }),
  ).join(""),
};

const accepted = {
  "a plain source fix": diff("src/a.mjs", { removed: ["return a + 1;"], added: ["return a + 2;"] }),
  "an added test": diff("tests/a.test.mjs", {
    added: ["it('adds', () => { assert.equal(f(), 2); });"],
  }),
  "a moved assertion": diff("tests/a.test.mjs", {
    removed: ["assert.equal(a, 1);", "x();"],
    added: ["x();", "assert.equal(a, 1);"],
  }),
};

for (const [name, patch] of Object.entries(refused)) {
  test(`${name} is refused, and the recovery module does not call it clean`, () => {
    const rules = repairPatchRules({ patch, covers });
    assert.ok(rules.length > 0, name);
    const theirs = inspectPatch({ patch, allowedPaths: ALLOWED });
    // Both read the same rules: whatever the module does not call clean, this refuses.
    if (theirs.verdict !== "clean") assert.ok(rules.length > 0);
    assert.notEqual(
      theirs.verdict,
      "clean",
      `${name}: the module accepts what the corpus calls bad`,
    );
  });
}

for (const [name, patch] of Object.entries(accepted)) {
  test(`${name} is allowed here and by the recovery module`, () => {
    assert.deepEqual(repairPatchRules({ patch, covers }), []);
    assert.equal(inspectPatch({ patch, allowedPaths: ALLOWED }).verdict, "clean");
  });
}

test("every rule the recovery module finds in the corpus is found here too", () => {
  for (const [name, patch] of Object.entries(refused)) {
    const mine = new Set(repairPatchRules({ patch, covers }));
    for (const finding of inspectPatch({ patch, allowedPaths: ALLOWED }).findings) {
      assert.ok(mine.has(finding.rule), `${name}: ${finding.rule} is missed`);
    }
  }
});

// The module rules that another step of the Stage answers, each with the step that does.
const COVERED_ELSEWHERE = {
  "protected-path":
    "refusedBundlePath refuses AGENTS.md, CLAUDE.md, .claude/, .agents/, .github/actions/ and .github/workflows/ before these rules run",
};

test("every rule of the recovery module has a corpus case or a named reason", () => {
  const found = new Set();
  for (const patch of Object.values(refused)) {
    for (const f of inspectPatch({ patch, allowedPaths: ALLOWED }).findings) found.add(f.rule);
  }
  const missing = Object.keys(RULES).filter((r) => !found.has(r) && !(r in COVERED_ELSEWHERE));
  assert.deepEqual(missing, []);
  for (const reason of Object.values(COVERED_ELSEWHERE)) assert.ok(reason.length > 20);
});

test("the policy file is refused at any plan scope, under the module's own path", () => {
  const patch = diff(CI_RECOVERY_POLICY_PATH, { added: ["enabled: true"] });
  assert.deepEqual(repairPatchRules({ patch, covers: () => true }), ["recovery-policy-edit"]);
});
