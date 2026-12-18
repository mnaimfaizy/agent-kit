// The Orchestrate engine's copy of the bundle path rules (cli/src/factory/checks/bundle-paths.mjs)
// refuses exactly what the Workflow engine's publish step refuses: receiveRound's protected,
// workflow and unportable paths, with the local actions added, and the implementer's harness
// paths. The npm package cannot import the .github copies, so this holds them equal.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AGENT_COMMIT_IDENTITY as ROUND_IDENTITY,
  KIT_OWNED_PATHS as ROUND_KIT_OWNED,
  agentCommitRefusal as roundRefusal,
  closesAnIssue as roundCloses,
  isRefusedInRound,
  isUnportablePath,
} from "../.github/agent-review-response/review-response.mjs";
import { LOCAL_ACTIONS, isHarnessPath } from "../.github/agent-runtime/implement-publish.mjs";
import { FIX_IDENTITY } from "../.github/agent-runtime/security-fix.mjs";
import { IDENTITY } from "../cli/src/stage/implement.mjs";
import {
  AGENT_COMMIT_IDENTITY,
  KIT_OWNED_PATHS,
  agentCommitRefusal,
  closesAnIssue,
  refusedBundlePath,
} from "../cli/src/factory/checks/bundle-paths.mjs";

const publishRefuses = (path) =>
  isRefusedInRound(path, [LOCAL_ACTIONS]) || isHarnessPath(path) || isUnportablePath(path);

const PATHS = [
  "README.md",
  "docs/a.md",
  "src/index.mjs",
  "CLAUDE.md",
  "docs/claude.md",
  "CLAUDE.md.",
  "CLAUDE.local.md",
  "AGENTS.md",
  "pkg/AGENTS.md",
  ".mcp.json",
  ".claude.json",
  ".gitmodules",
  ".claude/settings.json",
  "a/.Claude/x",
  ".agents/skills/x/SKILL.md",
  "deep/.agents/skills/y.md",
  ".husky/pre-commit",
  ".github/agent-runtime/x.mjs",
  ".github/workflows/ci.yml",
  ".GitHub/Workflows/ci.yml",
  ".github/workflows",
  ".github/actions/a/action.yml",
  ".github/actionsx/a.yml",
  ".github/factory/config.yml",
  ...KIT_OWNED_PATHS.map((p) => `${p}x.md`),
  "AGENTS.override.md",
  "docs/GEMINI.md",
  ".agent/x",
  "_agents/x",
  ".codex/config.toml",
  ".cursor/rules/a.mdc",
  "a/.cursorrules",
  ".env",
  "app/.ENV",
  ".gemini/settings.json",
  ".opencode/x",
  "opencode.json",
  "opencode.jsonc",
  "docs/nul.txt",
  "docs/COM1",
  "docs/a.",
  "docs/a ",
  "docs/a:b",
  'docs/a"b',
  "docs/a\\b",
  "docs/.git/config",
  "docs/GIT~1/config",
  "docs/aux.md",
  "docs/auxiliary.md",
  "docs/conin$",
];

test("the Kit-owned paths are the same list", () => {
  assert.deepEqual([...KIT_OWNED_PATHS], [...ROUND_KIT_OWNED]);
});

test("the bundle path rules refuse exactly what the publish step refuses", () => {
  for (const path of PATHS) {
    assert.equal(refusedBundlePath(path) !== null, publishRefuses(path), path);
  }
});

test("the closing-keyword rule reads every message as the publish step does", () => {
  const cases = [
    ["Closes #1", true],
    ["closed #1", true],
    ["fix #1", true],
    ["FIXES: #1", true],
    ["fixed  o/r#2", true],
    ["Resolve GH-3", true],
    ["resolves https://github.com/o/r/issues/4", true],
    ["fix the bug in #1", false],
    ["prefixes #1", false],
    ["closes the file", false],
    ["see #1", false],
  ];
  for (const [message, closes] of cases) {
    assert.equal(closesAnIssue(message), closes, message);
    assert.equal(roundCloses(message), closes, message);
  }
});

const rawCommit = ({
  author = AGENT_COMMIT_IDENTITY,
  committer = AGENT_COMMIT_IDENTITY,
  message,
}) =>
  [
    `tree ${"a".repeat(40)}`,
    `parent ${"b".repeat(40)}`,
    `author ${author.name} <${author.email}> 1700000000 +0200`,
    `committer ${committer.name} <${committer.email}> 1800000000 -0700`,
    "",
    message,
    "",
  ].join("\n");

test("the Stage's fixed identity is the implement Stage's and the Fix pass's, in every copy", () => {
  assert.deepEqual({ ...AGENT_COMMIT_IDENTITY }, { ...IDENTITY });
  assert.deepEqual({ ...ROUND_IDENTITY }, { ...IDENTITY });
  assert.deepEqual({ ...FIX_IDENTITY }, { ...IDENTITY });
});

test("the identity and trailer rule reads every commit as the publish step does", () => {
  const other = { name: "x", email: "x@example.test" };
  const cases = [
    [rawCommit({ message: "fix" }), null],
    [rawCommit({ message: "fix\n\nReviewed-by: a\nNot co-authored" }), null],
    [rawCommit({ author: other, message: "fix" }), "identity"],
    [rawCommit({ committer: other, message: "fix" }), "identity"],
    [rawCommit({ message: "fix\n\nCo-authored-by: a <a@b.c>" }), "trailer"],
    [rawCommit({ message: "fix\n\nco-AUTHORED-by: a <a@b.c>" }), "trailer"],
    [rawCommit({ message: "fix\n\nSigned-off-by: a <a@b.c>" }), "trailer"],
    [rawCommit({ message: "fix\n\nsigned-off-by : a <a@b.c>" }), "trailer"],
    ["tree x\nauthor nobody\ncommitter nobody\n\nfix\n", "identity"],
    [rawCommit({ message: "fix" }).replace(/^committer.*\n/m, ""), "identity"],
    [
      `${rawCommit({ message: "fix" }).replace("\n\n", `\nauthor ${other.name} <${other.email}> 1 +0000\n\n`)}`,
      "identity",
    ],
  ];
  for (const [raw, refusal] of cases) {
    assert.equal(agentCommitRefusal(raw), refusal, raw);
    assert.equal(roundRefusal(raw), refusal, raw);
  }
});
