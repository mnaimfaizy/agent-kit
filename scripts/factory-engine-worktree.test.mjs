// The engine's per-Stage checkout (#664): a detached worktree at the pull request's head,
// over a real throwaway git repository, made without moving the host's checkout and removed
// on demand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createCheckouts } from "../cli/src/factory/run/worktree.mjs";

const runner = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: "utf8", ...opts, env: { ...process.env, ...opts.env } });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "wt-test-"));
  const git = (...args) => {
    const r = runner(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
      { cwd: dir },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "f.txt"), "one");
  git("add", ".");
  git("commit", "-qm", "one");
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "f.txt"), "two");
  git("commit", "-qam", "two");
  return { dir, git, head, tip: git("rev-parse", "HEAD") };
}

test("a checkout is a detached worktree at the head, and the host's checkout does not move", () => {
  const { dir, head, tip } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    const checkout = createCheckouts({ runner, cwd: dir, tmpDir: state, fetchUrl: "unused" });
    const made = checkout(head);
    assert.equal(made.error, undefined);
    assert.equal(made.git(["rev-parse", "HEAD"]).stdout.trim(), head);
    assert.equal(readFileSync(join(made.path, "f.txt"), "utf8"), "one");
    assert.equal(runner("git", ["rev-parse", "HEAD"], { cwd: dir }).stdout.trim(), tip);
    made.remove();
    made.remove();
    assert.ok(!existsSync(made.path));
    assert.ok(!runner("git", ["worktree", "list"], { cwd: dir }).stdout.includes(made.path));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("a commit the repository does not have is an error and leaves no directory behind", () => {
  const { dir } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    const checkout = createCheckouts({
      runner,
      cwd: dir,
      tmpDir: state,
      fetchUrl: join(dir, "nowhere.git"),
    });
    const made = checkout("f".repeat(40));
    assert.match(made.error, /could not be checked out/);
    assert.equal(made.path, undefined);
    const left = runner("ls", [join(state, "worktrees")]).stdout.trim();
    assert.equal(left, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("a head that is not a commit id is refused before git runs", () => {
  const checkout = createCheckouts({
    runner: () => assert.fail("git ran"),
    cwd: ".",
    tmpDir: ".",
    fetchUrl: "",
  });
  assert.match(checkout("--upload-pack=x").error, /not a commit/);
});
