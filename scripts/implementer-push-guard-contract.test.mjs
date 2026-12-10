// Contract for the implementer's pre-push PreToolUse hook. The implementer
// pushes and opens its draft PR inside the agent step, and a same-repository
// PR runs the branch's own workflow files with repository secrets. A check
// after the agent step is too late, so the push itself is refused when the
// branch changes a workflow or a local action.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { GUARDED, decidePush, pushRef } from "../.github/agent-runtime/guard-implementer-push.mjs";
import { parseKitOwnedPaths } from "../cli/src/kit-owned-paths.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (...parts) => readFileSync(join(root, ...parts), "utf8").replace(/\r\n/g, "\n");

const WRAPPER = "/home/runner/work/_actions/anthropics/claude-code-action/abc/scripts/git-push.sh";
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

describe("implementer push guard contract", () => {
  it("ignores everything but a push through the action's wrapper", () => {
    const never = () => assert.fail("must not diff for a non-push call");
    for (const payload of [
      bash("git status"),
      bash("git commit -m 'edit .github/workflows/ci.yml'"),
      { tool_name: "Write", tool_input: { file_path: ".github/workflows/x.yml" } },
      {},
      null,
    ]) {
      assert.equal(decidePush(payload, never), null, JSON.stringify(payload));
    }
  });

  it("reads the ref from a standalone push and refuses a chained one", () => {
    assert.equal(pushRef(`${WRAPPER} origin HEAD`), "HEAD");
    assert.equal(pushRef(`  ${WRAPPER} origin claude/issue-7-x  `), "claude/issue-7-x");
    // A commit chained before the push lands after this hook has already run,
    // so the diff would miss it.
    for (const command of [
      `git commit -am x && ${WRAPPER} origin HEAD`,
      `git add . ; ${WRAPPER} origin HEAD`,
      `x;${WRAPPER} origin HEAD`,
      `FOO=1 ${WRAPPER} origin HEAD`,
      `${WRAPPER} origin HEAD | cat`,
      `${WRAPPER} origin HEAD\ngit status`,
      `(${WRAPPER} origin HEAD)`,
      `${WRAPPER} origin $(git branch --show-current)`,
      `${WRAPPER} origin`,
    ]) {
      assert.equal(pushRef(command), null, command);
      assert.match(decidePush(bash(command), () => []) ?? "", /on its own/, command);
    }
  });

  it("refuses a push whose branch changes a workflow or a local action", () => {
    for (const files of [
      [".github/workflows/ci.yml"],
      ["src/a.ts", ".github/workflows/new.yaml"],
      [".github/actions/setup/action.yml"],
    ]) {
      assert.match(
        decidePush(bash(`${WRAPPER} origin HEAD`), () => files) ?? "",
        /\.github\/(workflows|actions)/,
        files.join(","),
      );
    }
  });

  it("refuses a push whose branch changes a kit-owned .github/ path", () => {
    // Review and audit restore these hooks and credentialed scripts as trusted,
    // so no unreviewed branch may carry a changed copy.
    for (const files of [
      [".github/agent-runtime/confine-reads-to-workspace.mjs"],
      ["src/a.ts", ".github/agent-runtime/security-audit.settings.json"],
      [".github/agent-pipeline/x.sh"],
      [".github/security-audit/publish-draft-advisory.sh"],
      [".github/agent-review-response/x.mjs"],
      [".github/agent-factory/sweep.mjs"],
    ]) {
      const reason = decidePush(bash(`${WRAPPER} origin HEAD`), () => files) ?? "";
      assert.match(reason, /kit-owned \.github\/ paths/, files.join(","));
      assert.match(reason, /\(agent-runtime, .*agent-factory\)/, "the message lists agent-factory");
      assert.ok(reason.includes(files.at(-1)), `${files.join(",")}: name the path`);
    }
  });

  it("guards every kit-owned .github/ path, and still lets the implementer change skills", () => {
    const kitOwned = parseKitOwnedPaths(readRepo("kit-owned-paths.txt"));
    const github = kitOwned.filter((path) => path.startsWith(".github/"));
    assert.ok(github.length > 0, "kit-owned-paths.txt lists .github/ paths");
    for (const path of github) {
      assert.ok(GUARDED.test(`${path}file`), `push guard must cover ${path}`);
    }
    for (const path of kitOwned.filter((p) => !p.startsWith(".github/"))) {
      assert.ok(!GUARDED.test(`${path}SKILL.md`), `${path} stays pushable`);
    }
    for (const path of ["AGENTS.md", "CLAUDE.md", ".claude/skills/custom/SKILL.md"]) {
      assert.ok(!GUARDED.test(path), `${path} stays pushable`);
    }
  });

  it("allows a push that changes neither", () => {
    const files = [
      "src/a.ts",
      ".github/CODEOWNERS",
      "docs/workflows.md",
      ".github/workflows-archive/x.yml",
    ];
    assert.equal(
      decidePush(bash(`${WRAPPER} origin HEAD`), () => files),
      null,
    );
  });

  it("fails closed when the branch's changes cannot be listed", () => {
    const reason = decidePush(bash(`${WRAPPER} origin HEAD`), () => null);
    assert.match(reason ?? "", /could not list/);
  });

  it("is registered for Bash beside the read-confinement hook", () => {
    const settings = JSON.parse(readRepo(".github/agent-runtime/implementer.settings.json"));
    const groups = settings.hooks?.PreToolUse ?? [];
    const byMatcher = Object.fromEntries(
      groups.map((g) => [g.matcher, g.hooks.map((h) => h.command)]),
    );
    // The write-confinement group is covered by implementer-git-config-contract.
    assert.deepEqual(Object.keys(byMatcher).sort(), [
      "Bash",
      "Edit|Write|MultiEdit|NotebookEdit",
      "Read|Grep|Glob",
    ]);
    // `|| exit 2`: a hook that crashes is a non-blocking error, so fail closed.
    assert.deepEqual(byMatcher.Bash, [
      'node "$RUNNER_TEMP/read-confinement/guard-implementer-push.mjs" || exit 2',
    ]);
    assert.deepEqual(byMatcher["Read|Grep|Glob"], [
      'node "$RUNNER_TEMP/read-confinement/confine-reads-to-workspace.mjs" || exit 2',
    ]);
  });
});
