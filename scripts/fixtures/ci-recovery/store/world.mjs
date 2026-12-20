import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runnerFor } from "../../../../cli/src/exec.mjs";
import { createRefStore, REF_ROOT } from "../../../../cli/src/ci-recovery/ref-store.mjs";

export const T0 = Date.parse("2026-12-19T00:00:00Z");

export function git(dir, args) {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

/**
 * A bare remote and any number of checkouts of it, each with its own store. `hooks.before` sees
 * every git command a store runs, so a test decides exactly which write lands between a read and
 * a push: no timer, no sleep.
 */
export function makeStoreWorld(kinds, { clock = () => T0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agent-kit-ref-store-"));
  const remote = join(root, "remote.git");
  git(root, ["init", "--bare", "--quiet", "-b", "main", remote]);
  const real = runnerFor("factory-run");
  const world = { root, remote, calls: [], hooks: { before: null, after: null } };
  let n = 0;
  world.writer = (extra = {}) => {
    const cwd = join(root, `w${(n += 1)}`);
    git(root, ["init", "--quiet", cwd]);
    git(cwd, ["remote", "add", "origin", remote]);
    const calls = [];
    const runner = (cmd, args, options) => {
      calls.push({ args, env: options?.env ?? {} });
      world.calls.push({ args, env: options?.env ?? {} });
      const hooked = extra.hooks?.before ?? world.hooks.before;
      const forced = hooked?.(args, options);
      if (forced) return forced;
      const out = real(cmd, args, options);
      const after = extra.hooks?.after ?? world.hooks.after;
      return after?.(args, out, options) ?? out;
    };
    const refs = createRefStore({ runner, cwd, kinds, clock, ...extra.options });
    return { refs, cwd, calls, runner };
  };
  world.refOf = (kind, name) => `${REF_ROOT}/${kind}/${name}`;
  world.tip = (kind, name) => {
    try {
      return git(root, [
        "--git-dir",
        remote,
        "rev-parse",
        "--verify",
        "-q",
        world.refOf(kind, name),
      ]);
    } catch {
      return null;
    }
  };
  world.refs = () =>
    git(root, ["--git-dir", remote, "for-each-ref", "--format=%(refname)", REF_ROOT])
      .split("\n")
      .filter(Boolean);
  world.git = (args) => git(root, ["--git-dir", remote, ...args]);
  world.cleanup = () => rmSync(root, { recursive: true, force: true });
  return world;
}
