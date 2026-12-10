// Contract for keeping the implementer away from git's own configuration. git
// runs commands that its config, or a hook in .git/hooks, names. The
// implementer holds Write and the Claude GitHub App token, and the action's
// commit and push plumbing, the push guard, and the checks after the agent all
// run git in its checkout. So the implementer cannot write inside .git or
// outside the workspace, and git configuration is checked against an allowlist
// before each credentialed git call that is not the agent's own.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkGitDir, unexpectedConfigNames } from "../.github/agent-runtime/check-git-config.mjs";
import { decideWrite } from "../.github/agent-runtime/confine-writes-to-worktree.mjs";
import { GIT_HARDENING } from "../.github/agent-runtime/guard-implementer-push.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (...parts) => readFileSync(join(root, ...parts), "utf8").replace(/\r\n/g, "\n");
const WRITE_HOOK = 'node "$RUNNER_TEMP/read-confinement/confine-writes-to-worktree.mjs" || exit 2';

const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path } });

describe("implementer write confinement", () => {
  const ws = "/home/runner/work/repo/repo";

  it("refuses writes inside .git, anywhere in the tree", () => {
    for (const payload of [
      write(".git/config"),
      write("./.git/hooks/pre-push"),
      write(`${ws}/.git/info/attributes`),
      write("sub/.git/config"),
      write("src/../.git/config"),
      { tool_name: "Edit", tool_input: { file_path: ".git/config" } },
      { tool_name: "MultiEdit", tool_input: { file_path: ".git/config" } },
      { tool_name: "NotebookEdit", tool_input: { notebook_path: ".git/x.ipynb" } },
    ]) {
      assert.match(decideWrite(payload, ws) ?? "", /inside \.git/, JSON.stringify(payload));
    }
  });

  it("refuses writes outside the workspace", () => {
    for (const target of [
      "/home/runner/.gitconfig",
      "/home/runner/.config/git/config",
      "../other/file",
      "/tmp/x",
      `${ws}-evil/x`,
    ]) {
      assert.match(decideWrite(write(target), ws) ?? "", /outside GITHUB_WORKSPACE/, target);
    }
  });

  it("refuses a home-relative or whitespace-padded target for every write tool", () => {
    // Resolved against the workspace, these are in-tree names; the tool may
    // expand `~` or trim the string and write outside the tree.
    const unjudgeable = [
      "~",
      "~/.gitconfig",
      "~/.config/git/config",
      "~runner/.bashrc",
      " /tmp/x",
      "/tmp/x ",
      " a.txt",
      "a.txt ",
      "\t/tmp/x",
      "/tmp/x\t",
      "\n/tmp/x",
      "/tmp/x\n",
    ];
    for (const value of unjudgeable) {
      for (const payload of [
        { tool_name: "Write", tool_input: { file_path: value } },
        { tool_name: "Edit", tool_input: { file_path: value } },
        { tool_name: "MultiEdit", tool_input: { file_path: value } },
        { tool_name: "NotebookEdit", tool_input: { notebook_path: value } },
      ]) {
        const reason = decideWrite(payload, ws);
        assert.match(
          reason ?? "",
          /refused a (home-relative path|path with leading or trailing whitespace)/,
          JSON.stringify(payload),
        );
        assert.match(reason, /outside GITHUB_WORKSPACE/);
      }
    }
    // A `~` or a space that is not at either end is an ordinary name.
    for (const target of ["docs/~draft.md", "a~b", "docs/my notes.md"]) {
      assert.doesNotMatch(decideWrite(write(target), ws) ?? "", /home-relative|whitespace/, target);
    }
  });

  it("ignores other tools and fails closed without a workspace", () => {
    assert.equal(decideWrite({ tool_name: "Read", tool_input: { file_path: "/etc/x" } }, ws), null);
    assert.equal(decideWrite({ tool_name: "Bash", tool_input: { command: "x" } }, ws), null);
    assert.match(decideWrite(write("a.txt"), "") ?? "", /GITHUB_WORKSPACE is unset/);
  });

  describe("on disk", () => {
    let dir;
    let linked = true;
    before(() => {
      dir = mkdtempSync(join(tmpdir(), "write-confine-"));
      mkdirSync(join(dir, ".git"));
      mkdirSync(join(dir, "src"));
      try {
        symlinkSync(join(dir, ".git"), join(dir, "git-link"), "dir");
        symlinkSync(tmpdir(), join(dir, "out-link"), "dir");
        symlinkSync(join(tmpdir(), "no-such-target-xyz"), join(dir, "dangling"));
      } catch {
        linked = false;
      }
    });
    after(() => rmSync(dir, { recursive: true, force: true }));

    it("refuses a link that leads into .git or out of the tree, and a dangling link", (t) => {
      if (!linked) return t.skip("symlinks unavailable on this machine");
      assert.match(decideWrite(write("git-link/config"), dir) ?? "", /resolves inside \.git/);
      assert.match(decideWrite(write("out-link/new.txt"), dir) ?? "", /resolves outside/);
      assert.match(
        decideWrite(write("dangling"), dir) ?? "",
        /resolves outside|cannot be resolved/,
      );
    });

    it("allows ordinary edits, including names that only start with .git", () => {
      for (const target of [
        "src/a.ts",
        "src/new/dir/file.ts",
        ".gitignore",
        ".gitattributes",
        ".github/CODEOWNERS",
        "a/.gitkeep",
      ]) {
        assert.equal(decideWrite(write(target), dir), null, target);
      }
    });

    it("fails closed when the workspace does not exist", () => {
      assert.match(decideWrite(write("a.txt"), join(dir, "missing")) ?? "", /cannot be resolved/);
    });
  });
});

describe("git configuration allowlist", () => {
  it("accepts what checkout and the action write", () => {
    const names = [
      "core.repositoryformatversion",
      "core.filemode",
      "core.bare",
      "core.logallrefupdates",
      "gc.auto",
      "remote.origin.url",
      "remote.origin.fetch",
      "branch.main.remote",
      "branch.main.merge",
      "branch.claude/issue-7.x.remote",
      "user.name",
      "user.email",
    ];
    assert.deepEqual(unexpectedConfigNames(names), []);
  });

  it("refuses any key that can name a command or pull in more config", () => {
    for (const name of [
      "core.fsmonitor",
      "core.hookspath",
      "core.sshcommand",
      "core.pager",
      "core.alternaterefscommand",
      "include.path",
      "includeif.gitdir:/x/.path",
      "credential.helper",
      "diff.external",
      "diff.x.textconv",
      "filter.x.clean",
      "alias.st",
      "remote.origin.uploadpack",
      "remote.evil.url",
      "extensions.worktreeconfig",
      "protocol.allow",
    ]) {
      assert.deepEqual(unexpectedConfigNames([name]), [name], name);
    }
  });

  describe("on a real repository", () => {
    let dir;
    const git = (...args) =>
      execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    before(() => {
      dir = mkdtempSync(join(tmpdir(), "git-config-check-"));
      git("init", "-q");
      git("config", "user.name", "x");
    });
    after(() => rmSync(dir, { recursive: true, force: true }));

    it("passes a fresh repository and fails one with an unexpected key or hook", () => {
      const gitDir = join(dir, ".git");
      assert.deepEqual(checkGitDir(gitDir), []);

      git("config", "core.fsmonitor", "true");
      assert.match(checkGitDir(gitDir).join("\n"), /core\.fsmonitor/);
      git("config", "--unset", "core.fsmonitor");
      assert.deepEqual(checkGitDir(gitDir), []);

      writeFileSync(join(gitDir, "hooks", "pre-push"), "#!/bin/sh\n");
      assert.match(checkGitDir(gitDir).join("\n"), /hooks\/pre-push/);
      rmSync(join(gitDir, "hooks", "pre-push"));
      assert.deepEqual(checkGitDir(gitDir), []);
    });

    it("fails closed when the config cannot be read", () => {
      assert.notDeepEqual(checkGitDir(join(dir, "missing")), []);
    });

    it("exits non-zero from the command line on an unexpected key", () => {
      const script = join(root, ".github/agent-runtime/check-git-config.mjs");
      const staged = mkdtempSync(join(tmpdir(), "staged-check-"));
      try {
        copyFileSync(script, join(staged, "check-git-config.mjs"));
        const run = () =>
          spawnSync(process.execPath, [join(staged, "check-git-config.mjs"), join(dir, ".git")], {
            encoding: "utf8",
          });
        assert.equal(run().status, 0);
        git("config", "credential.helper", "x");
        const result = run();
        assert.equal(result.status, 1);
        assert.match(result.stdout + result.stderr, /credential\.helper/);
      } finally {
        git("config", "--unset", "credential.helper");
        rmSync(staged, { recursive: true, force: true });
      }
    });
  });
});

describe("implementer hook wiring", () => {
  it("registers the write hook for every file-writing tool, failing closed", () => {
    const settings = JSON.parse(readRepo(".github/agent-runtime/implementer.settings.json"));
    const group = (settings.hooks?.PreToolUse ?? []).find((g) =>
      g.hooks.some((h) => h.command === WRITE_HOOK),
    );
    assert.ok(group, "implementer settings must run the staged write hook");
    assert.deepEqual(group.matcher.split("|").sort(), [
      "Edit",
      "MultiEdit",
      "NotebookEdit",
      "Write",
    ]);
  });

  it("runs the push guard's git with config overrides and the config check", () => {
    assert.deepEqual(GIT_HARDENING, [
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
    ]);
    const guard = readRepo(".github/agent-runtime/guard-implementer-push.mjs");
    assert.match(guard, /from "\.\/check-git-config\.mjs"/);
    assert.match(guard, /checkGitDir\(/);
  });
});
