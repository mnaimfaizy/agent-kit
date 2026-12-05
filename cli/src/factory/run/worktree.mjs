// A checkout for one Stage call: a detached worktree of the host's repository at one commit
// (the pull request's head), made by the engine and removed by it when the Stage is done,
// whether it succeeded, failed or was cancelled. The host's own checkout, index and branch
// are never moved, so a Stage that judges a pull request's code runs on that code wherever
// the host's checkout sits.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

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
  const git = (args, opts = {}) => runner("git", args, { cwd, ...opts });

  return (sha) => {
    if (!/^[0-9a-f]{40}$/i.test(String(sha)))
      return { error: "the pull request's head is not a commit" };
    const root = resolve(tmpDir, "worktrees");
    let path;
    try {
      mkdir(root, { recursive: true, mode: 0o700 });
      path = mkdtemp(join(root, "stage-"));
    } catch (error) {
      return { error: `no directory for the checkout: ${error.message}` };
    }
    const cleanup = () => {
      // Removal never replaces the Stage's own result: a failure here leaves a directory the
      // stale sweep takes later.
      try {
        git(["worktree", "remove", "--force", path]);
        rm(path, { recursive: true, force: true });
        git(["worktree", "prune"]);
      } catch {
        /* swept when stale */
      }
    };
    // A run that was killed leaves its directory behind (and its entry in the repository's
    // worktree list): remove the ones a day old, then prune the entries whose directory is gone.
    try {
      for (const name of fs.readdirSync?.(root) ?? readdirSync(root)) {
        const old = join(root, name);
        if (old !== path && Date.now() - statSync(old).mtimeMs > STALE_MS)
          rm(old, { recursive: true, force: true });
      }
    } catch {
      /* nothing to sweep */
    }
    git(["worktree", "prune"]);
    let added = git(["worktree", "add", "--detach", path, sha]);
    if (added.status !== 0) {
      // The head may not be in the host's repository yet: fetch that one commit by URL
      // (never the checkout's `origin`), then try again.
      const fetched = git(["fetch", "--no-tags", "--quiet", "--refmap=", fetchUrl, sha], {
        ...(fetchEnv ? { env: fetchEnv } : {}),
      });
      if (fetched.status === 0) added = git(["worktree", "add", "--detach", path, sha]);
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
      git: (args) => runner("git", args, { cwd: path }),
      remove: () => {
        if (removed) return;
        removed = true;
        cleanup();
      },
    };
  };
}
