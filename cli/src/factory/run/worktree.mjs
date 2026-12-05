// A checkout for one Stage call: a detached worktree of the host's repository at one commit
// (the pull request's head), made by the engine and removed by it when the Stage is done,
// whether it succeeded, failed or was cancelled. The host's own checkout, index and branch
// are never moved, so a Stage that judges a pull request's code runs on that code wherever
// the host's checkout sits.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { gitSafetyArgs } from "../../local-tree.mjs";

/**
 * Config for every git call here: no hook runs (a repository's `core.hooksPath` may be relative,
 * so git would resolve it inside the pull request's own tree), no fsmonitor, no automatic gc or
 * maintenance (which also prunes worktree entries), and every filter driver in the host's git
 * config is blanked (git-lfs, git-crypt, nbstripout, any other): the head's own `.gitattributes`
 * chooses the driver and the files it runs on, so an unblanked driver would run a program on the
 * pull request's say. The Kit's own `gitSafetyArgs` builds the list; a checkout also needs
 * `smudge` blanked, which that helper leaves alone, so the keys are added on top. A listing that
 * fails (other than "no filter configured") or a driver name git cannot be told to turn off
 * throws: the checkout is held, never made with a driver left on.
 */
function safeArgs(runner, cwd, noHooks) {
  const listed = runner("git", ["config", "--name-only", "--get-regexp", "^filter\\."], { cwd });
  if (listed.status !== 0 && listed.status !== 1) {
    throw new Error("the git filter drivers could not be listed");
  }
  // Parsed here, not with the helper's `filterDrivers`, whose `.` skips a name holding a CR: that
  // driver would stay on, unseen. A name git cannot be told to turn off is refused, never skipped.
  const drivers = new Set(["lfs"]);
  if (listed.status === 0) {
    for (const key of String(listed.stdout ?? "").split("\n")) {
      const m = /^filter\.([\s\S]+)\.[^.]+$/i.exec(key.trim());
      if (!m) continue;
      if (/[=\r\n]/.test(m[1])) {
        throw new Error(`cannot turn off git filter driver ${JSON.stringify(m[1])}`);
      }
      drivers.add(m[1]);
    }
  }
  const args = gitSafetyArgs({ runner, root: cwd, noHooks });
  for (const d of drivers)
    args.push(
      "-c",
      `filter.${d}.smudge=`,
      "-c",
      `filter.${d}.process=`,
      "-c",
      `filter.${d}.clean=`,
      "-c",
      `filter.${d}.required=false`,
    );
  return args;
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
  const stat = fs.statSync ?? statSync;
  const readdir = fs.readdirSync ?? readdirSync;

  return (sha) => {
    if (!/^[0-9a-f]{40}$/i.test(String(sha)))
      return { error: "the pull request's head is not a commit" };
    let safe;
    try {
      const noHooks = resolve(tmpDir, "no-hooks");
      mkdir(noHooks, { recursive: true, mode: 0o700 });
      safe = safeArgs(runner, cwd, noHooks);
    } catch (error) {
      return { error: `no safe git for the checkout: ${error.message}` };
    }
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
      for (const name of readdir(root)) {
        const old = join(root, name);
        if (/^stage-/.test(name) && old !== path && Date.now() - stat(old).mtimeMs > STALE_MS)
          removeOwn(old);
      }
    } catch {
      /* nothing to sweep */
    }
    const hold = (why, result) => {
      cleanup();
      return {
        error: `the pull request's head ${sha.slice(0, 7)} could not be checked out: ${String(result.stderr || why).trim()}`,
      };
    };
    // No checkout inside `add`, so git runs no post-checkout hook; the files come from `reset`.
    const add = () => git(["worktree", "add", "--no-checkout", "--detach", path, sha]);
    let added = add();
    if (added.status !== 0) {
      // The head may not be in the host's repository yet: fetch that one commit by URL
      // (never the checkout's `origin`), then try again. Only a failed `add` earns the fetch.
      const fetched = git(["fetch", "--no-tags", "--quiet", "--refmap=", fetchUrl, sha], {
        ...(fetchEnv ? { env: fetchEnv } : {}),
      });
      if (fetched.status === 0) added = add();
      else {
        // The fetch's own reason (auth, network, a head that is gone), with no secret in it: the
        // token rides in the child's environment, and any of those values is scrubbed from the text.
        let why = String(fetched.stderr || "git fetch failed").trim();
        for (const secret of Object.values(fetchEnv ?? {})) {
          for (const part of String(secret).split(/\s+/)) {
            if (part.length >= 8) why = why.split(part).join("***");
          }
        }
        return hold(`could not fetch the head: ${why}`, {
          stderr: `could not fetch the head: ${why}`,
        });
      }
    }
    if (added.status !== 0) return hold("git worktree add failed", added);
    const filled = runner("git", [...safe, "reset", "--hard", "--quiet"], { cwd: path });
    if (filled.status !== 0) return hold("git reset failed", filled);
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
