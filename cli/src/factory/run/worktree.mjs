// A checkout for one Stage call: a detached worktree of the host's repository at one commit
// (the pull request's head), made by the engine and removed by it when the Stage is done,
// whether it succeeded, failed or was cancelled. The host's own checkout, index and branch
// are never moved, so a Stage that judges a pull request's code runs on that code wherever
// the host's checkout sits.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Config for every git call here: no hook runs (a repository's `core.hooksPath` may be relative,
 * so git would resolve it inside the pull request's own tree, and a hook stub reads the head's
 * own config files) and no fsmonitor starts. Every filter driver in the host's git config is
 * blanked too (git-lfs, git-crypt, nbstripout, any other): the head's own `.gitattributes`
 * chooses the driver and the files it runs on, so an unblanked driver would run a program on
 * the pull request's say. The pull request's code reaches the host as files, never as something
 * that runs.
 */
const BASE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

/** The `-c` list that turns off each filter driver configured for this repository. */
function safeArgs(runner, cwd) {
  const listed = runner("git", ["config", "--name-only", "--get-regexp", "^filter\\."], { cwd });
  const drivers = new Set(["lfs"]);
  for (const key of String(listed.stdout ?? "").split("\n")) {
    const m = /^filter\.(.+)\.[^.]+$/.exec(key.trim());
    if (m) drivers.add(m[1]);
  }
  const off = [];
  for (const d of drivers) {
    for (const k of ["process", "smudge", "clean"]) off.push("-c", `filter.${d}.${k}=`);
    off.push("-c", `filter.${d}.required=false`);
  }
  return [...BASE, ...off];
}

/** A checkout older than this was left by a run that was killed: the sweep removes it. */
const STALE_MS = 24 * 60 * 60 * 1000;

/**
 * @param {{ runner: Function, cwd: string, tmpDir: string, fetchUrl: string, fetchEnv?: Record<string,string>, fs?: object }} deps
 * @returns {(sha: string) => { path: string, git: (args: string[]) => object, remove: () => void } | { error: string }}
 */
export function createCheckouts({ runner, cwd, tmpDir, fetchUrl, fetchEnv, fs = {} }) {
  const mkdtemp = fs.mkdtempSync ?? mkdtempSync;
  const rm = fs.rmSync ?? rmSync;
  const mkdir = fs.mkdirSync ?? mkdirSync;

  return (sha) => {
    if (!/^[0-9a-f]{40}$/i.test(String(sha)))
      return { error: "the pull request's head is not a commit" };
    const safe = safeArgs(runner, cwd);
    const git = (args, opts = {}) => runner("git", [...safe, ...args], { cwd, ...opts });
    const root = resolve(tmpDir, "worktrees");
    let path;
    try {
      mkdir(root, { recursive: true, mode: 0o700 });
      path = mkdtemp(join(root, "stage-"));
    } catch (error) {
      return { error: `no directory for the checkout: ${error.message}` };
    }
    // Only this engine's own `stage-*` worktrees are ever touched: git drops the entry, then the
    // directory goes. No repository-wide `git worktree prune`, which would also drop the entries
    // of the user's own worktrees whose folders are briefly unreachable.
    const removeOwn = (dir) => {
      git(["worktree", "remove", "--force", dir]);
      rm(dir, { recursive: true, force: true });
    };
    const cleanup = () => {
      // Removal never replaces the Stage's own result: a failure here leaves a directory the
      // stale sweep takes later.
      try {
        removeOwn(path);
      } catch {
        /* swept when stale */
      }
    };
    // A run that was killed leaves its worktree behind: remove the engine's own, a day old.
    try {
      for (const name of fs.readdirSync?.(root) ?? readdirSync(root)) {
        const old = join(root, name);
        if (/^stage-/.test(name) && old !== path && Date.now() - statSync(old).mtimeMs > STALE_MS)
          removeOwn(old);
      }
    } catch {
      /* nothing to sweep */
    }
    const add = () => {
      // No checkout inside `add`, so git runs no post-checkout hook; the files come from `reset`.
      const made = git(["worktree", "add", "--no-checkout", "--detach", path, sha]);
      return made.status === 0
        ? runner("git", [...safe, "reset", "--hard", "--quiet"], { cwd: path })
        : made;
    };
    let added = add();
    if (added.status !== 0) {
      // The head may not be in the host's repository yet: fetch that one commit by URL
      // (never the checkout's `origin`), then try again.
      const fetched = git(["fetch", "--no-tags", "--quiet", "--refmap=", fetchUrl, sha], {
        ...(fetchEnv ? { env: fetchEnv } : {}),
      });
      if (fetched.status === 0) added = add();
    }
    if (added.status !== 0) {
      cleanup();
      return {
        error: `the pull request's head ${sha.slice(0, 7)} could not be checked out: ${String(added.stderr || "git worktree add failed").trim()}`,
      };
    }
    let removed = false;
    return {
      path,
      git: (args) => runner("git", [...safe, ...args], { cwd: path }),
      remove: () => {
        if (removed) return;
        removed = true;
        cleanup();
      },
    };
  };
}
