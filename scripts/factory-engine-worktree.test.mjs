// The engine's per-Stage checkout (#664): a detached worktree at the pull request's head,
// over a real throwaway git repository, made without moving the host's checkout and removed
// on demand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

test("no hook runs while a head is checked out, even one a relative core.hooksPath finds in the head's own tree", () => {
  const { dir, git } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  const marker = join(state, "hook-ran");
  try {
    // A tracked hooks directory, as husky sets up, named by a relative core.hooksPath.
    mkdirSync(join(dir, ".husky"));
    writeFileSync(join(dir, ".husky", "post-checkout"), `#!/bin/sh\necho ran > '${marker}'\n`);
    chmodSync(join(dir, ".husky", "post-checkout"), 0o755);
    git("add", ".");
    git("commit", "-qm", "hooks");
    git("config", "core.hooksPath", ".husky");
    const head = git("rev-parse", "HEAD");
    // The control: plain git does run that hook for a worktree add.
    const control = join(state, "control");
    runner("git", ["worktree", "add", "--detach", control, head], { cwd: dir });
    assert.ok(existsSync(marker), "the hook setup is live, so the test can fail");
    rmSync(marker);
    runner("git", ["worktree", "remove", "--force", control], { cwd: dir });
    const made = createCheckouts({ runner, cwd: dir, tmpDir: state, fetchUrl: "unused" })(head);
    assert.equal(made.error, undefined);
    assert.equal(readFileSync(join(made.path, ".husky", "post-checkout"), "utf8").length > 0, true);
    made.git(["rev-parse", "HEAD"]);
    made.remove();
    assert.ok(!existsSync(marker), "a post-checkout hook ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("the engine's cleanup leaves the user's own worktrees alone, even one whose folder is unreachable", () => {
  const { dir, head, git } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  const away = mkdtempSync(join(tmpdir(), "wt-away-"));
  try {
    const mine = join(away, "mine");
    git("worktree", "add", "--detach", mine, head);
    // Its folder is gone for now (an unmounted drive): a repository-wide prune would drop its entry.
    renameSync(mine, join(away, "elsewhere"));
    const checkout = createCheckouts({ runner, cwd: dir, tmpDir: state, fetchUrl: "unused" });
    const made = checkout(head);
    made.remove();
    checkout(head).remove();
    assert.match(git("worktree", "list", "--porcelain"), /mine/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
    rmSync(away, { recursive: true, force: true });
  }
});

test("no filter driver runs while a head is checked out, whichever driver the head's .gitattributes names", () => {
  const { dir, git } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  const marker = join(state, "filter-ran");
  try {
    // A driver in the host's config (git-crypt, nbstripout) and a head that routes every file to it.
    git("config", "filter.crypt.smudge", `sh -c 'echo ran >> ${marker}; cat'`);
    git("config", "filter.crypt.clean", "cat");
    writeFileSync(join(dir, ".gitattributes"), "* filter=crypt\n");
    git("add", ".");
    git("commit", "-qm", "attributes");
    const head = git("rev-parse", "HEAD");
    // The control: plain git runs the driver for a worktree add.
    const control = join(state, "control");
    runner("git", ["worktree", "add", "--detach", control, head], { cwd: dir });
    assert.ok(existsSync(marker), "the driver setup is live, so the test can fail");
    rmSync(marker);
    runner("git", ["worktree", "remove", "--force", control], { cwd: dir });
    const made = createCheckouts({ runner, cwd: dir, tmpDir: state, fetchUrl: "unused" })(head);
    assert.equal(made.error, undefined);
    assert.equal(readFileSync(join(made.path, "f.txt"), "utf8"), "two");
    made.git(["status", "--porcelain"]);
    made.remove();
    assert.ok(!existsSync(marker), "a filter driver ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

/** A runner that records every git call and answers the config listing as told. */
function recording({ listing = "", listStatus = 0 } = {}) {
  const calls = [];
  const fake = (cmd, args, opts) => {
    calls.push(args);
    if (args.includes("--get-regexp")) return { status: listStatus, stdout: listing, stderr: "" };
    return runner(cmd, args, opts);
  };
  return { fake, calls };
}

test("every git call carries no gc or maintenance, and blanks smudge for each configured driver", () => {
  const { dir, head } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    const { fake, calls } = recording({ listing: "filter.crypt.smudge\nfilter.crypt.clean\n" });
    const made = createCheckouts({ runner: fake, cwd: dir, tmpDir: state, fetchUrl: "unused" })(
      head,
    );
    assert.equal(made.error, undefined);
    made.git(["rev-parse", "HEAD"]);
    made.remove();
    const gits = calls.filter((a) => !a.includes("--get-regexp"));
    assert.ok(gits.length > 3);
    for (const args of gits) {
      for (const want of ["gc.auto=0", "maintenance.auto=false", "filter.crypt.smudge="]) {
        assert.ok(args.includes(want), `${want} missing from git ${args.join(" ")}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("a driver name git cannot be told to turn off holds the checkout", () => {
  const { dir, head } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    for (const bad of ["a=b", "a\rb"]) {
      const { fake, calls } = recording({ listing: `filter.${bad}.smudge\n` });
      const made = createCheckouts({ runner: fake, cwd: dir, tmpDir: state, fetchUrl: "unused" })(
        head,
      );
      assert.match(made.error, /filter driver/);
      assert.ok(!calls.some((a) => a.includes("worktree")));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("a config listing that fails for any reason but 'no match' holds the checkout", () => {
  const { dir, head } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    const failed = recording({ listStatus: 128 });
    const made = createCheckouts({
      runner: failed.fake,
      cwd: dir,
      tmpDir: state,
      fetchUrl: "unused",
    })(head);
    assert.match(made.error, /filter/);
    assert.ok(!failed.calls.some((a) => a.includes("worktree")));
    // Exit 1 is "no filter configured": the checkout goes on.
    const none = recording({ listStatus: 1 });
    const ok = createCheckouts({ runner: none.fake, cwd: dir, tmpDir: state, fetchUrl: "unused" })(
      head,
    );
    assert.equal(ok.error, undefined);
    ok.remove();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("a reset that fails is reported as it is, with no fetch and no second add", () => {
  const { dir, head } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    const calls = [];
    const fake = (cmd, args, opts) => {
      calls.push(args);
      if (args.includes("reset")) return { status: 1, stdout: "", stderr: "disk full" };
      return runner(cmd, args, opts);
    };
    const made = createCheckouts({ runner: fake, cwd: dir, tmpDir: state, fetchUrl: "unused" })(
      head,
    );
    assert.match(made.error, /disk full/);
    assert.ok(!calls.some((a) => a.includes("fetch")));
    assert.equal(calls.filter((a) => a.includes("add")).length, 1);
    assert.ok(calls.some((a) => a.includes("remove")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test("a head whose fetch fails is held with the fetch's reason, and no token reaches the message", () => {
  const { dir } = repo();
  const state = mkdtempSync(join(tmpdir(), "wt-state-"));
  try {
    const fake = (cmd, args, opts) => {
      if (args.includes("fetch"))
        return { status: 128, stdout: "", stderr: "fatal: Authentication failed: s3cr3t-token" };
      return runner(cmd, args, opts);
    };
    const made = createCheckouts({
      runner: fake,
      cwd: dir,
      tmpDir: state,
      fetchUrl: "unused",
      fetchEnv: { GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic s3cr3t-token" },
    })("f".repeat(40));
    assert.match(made.error, /could not fetch the head: .*Authentication failed/);
    assert.ok(!made.error.includes("s3cr3t-token"));
    assert.ok(!/invalid reference/.test(made.error));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});
