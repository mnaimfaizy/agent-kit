/**
 * Real repositories with real conflicts, built from `fixtures/<scenario>/`:
 * `ancestor/` is the common commit, `branch/` and `base/` are each side's
 * change on top of it, and `resolution/` holds the files a resolver would
 * write. The checkout is left on `feature`, as a person with a conflicted
 * branch has it, and `origin` is a bare copy that nothing may change.
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The skill this suite checks, beside tests/ in the repository or in a copy. */
export const SKILL = join(HERE, "..", "..", "..", "skills", "resolve-merge-conflicts");

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
};

export function makeRepo(t, scenario) {
  const root = mkdtempSync(join(tmpdir(), "resolve-merge-conflicts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  const trace = join(root, "git-trace.log");
  const fixture = join(HERE, "fixtures", scenario);
  mkdirSync(repo);

  const git = (...args) => {
    const run = spawnSync("git", args, { cwd: repo, env: ENV, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const commitSide = (side) => {
    cpSync(join(fixture, side), repo, { recursive: true });
    git("add", "-A");
    git("commit", "-qm", side);
    return git("rev-parse", "HEAD");
  };

  git("init", "-q", "-b", "main");
  commitSide("ancestor");
  git("switch", "-qc", "feature");
  const from = commitSide("branch");
  git("switch", "-q", "main");
  const baseSha = commitSide("base");
  git("switch", "-q", "feature");
  git("init", "-q", "--bare", origin);
  git("remote", "add", "origin", origin);
  git("push", "-q", "origin", "main", "feature");
  const remoteRefs = git("ls-remote", "origin");

  /** Run one of the skill's scripts from the repository, tracing every git command it starts. */
  const script = (name, ...args) =>
    spawnSync(process.execPath, [join(SKILL, name), ...args], {
      cwd: repo,
      env: { ...ENV, GIT_TRACE: trace },
      encoding: "utf8",
    });

  return {
    root,
    repo,
    work,
    from,
    baseSha,
    remoteRefs,
    git,
    script,
    resolve: (...args) => script("resolve.mjs", ...args),
    /** Write the fixture's resolution of `path` into the resolver's worktree. */
    apply: (path) => cpSync(join(fixture, "resolution", path), join(work, "worktree", path)),
    trace: () => (existsSync(trace) ? readFileSync(trace, "utf8") : ""),
  };
}
