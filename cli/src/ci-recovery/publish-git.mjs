import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AGENT_COMMIT_IDENTITY } from "../factory/checks/bundle-paths.mjs";

const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^[A-Za-z0-9@_][A-Za-z0-9/_.#+,@()-]*$/;

export class PublishGitError extends Error {
  constructor(code) {
    super(code);
    this.name = "PublishGitError";
    this.code = code;
  }
}

export const isBranchName = (name) =>
  typeof name === "string" &&
  name.length <= 200 &&
  BRANCH.test(name) &&
  !name.includes("..") &&
  !name.includes("//") &&
  !name.endsWith("/") &&
  !name.endsWith(".lock") &&
  !name.endsWith(".");

const commitTime = (ms) => `${Math.floor(ms / 1000)} +0000`;

function parseRaw(out) {
  const parts = out.split("\0");
  const entries = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = /^:(\d+) (\d+) [0-9a-f]+ [0-9a-f]+ (\S+)$/.exec(parts[i]);
    if (!meta) throw new PublishGitError("tree-unreadable");
    entries.push({ oldMode: meta[1], newMode: meta[2], status: meta[3], path: parts[i + 1] });
  }
  return entries;
}

/**
 * The git operations a publication needs. Every failure is a PublishGitError with a fixed code;
 * git's own text is never passed on.
 * `runner` is the CLI's injected command runner; `pushEnv` (a token, say) reaches the push alone.
 * @param {{ runner: import("../exec.mjs").Runner, cwd: string, pushEnv?: Record<string, string>, remote?: string }} input
 */
export function createGit({ runner, cwd, pushEnv = {}, remote = "origin" }) {
  const run = (args, { extraEnv } = {}) => {
    const out = runner("git", args, { cwd, env: { GIT_TERMINAL_PROMPT: "0", ...extraEnv } });
    return { status: out.status ?? 1, stdout: out.stdout ?? "" };
  };
  const must = (args, code, options) => {
    const out = run(args, options);
    if (out.status !== 0) throw new PublishGitError(code);
    return out.stdout;
  };
  const has = (sha) => run(["cat-file", "-e", `${sha}^{commit}`]).status === 0;

  function ensure(sha) {
    if (!SHA.test(sha)) throw new PublishGitError("bad-revision");
    if (has(sha)) return;
    must(["fetch", "--quiet", remote, sha], "fetch-failed");
    if (!has(sha)) throw new PublishGitError("fetch-failed");
  }

  function tip(branch) {
    if (!isBranchName(branch)) throw new PublishGitError("bad-branch");
    const out = must(["ls-remote", remote, `refs/heads/${branch}`], "remote-unreadable");
    const line = out.split("\n").find((l) => l.endsWith(`\trefs/heads/${branch}`));
    if (!line) return null;
    const sha = line.split("\t")[0];
    if (!SHA.test(sha)) throw new PublishGitError("remote-unreadable");
    return sha;
  }

  return {
    tip,
    has,
    ensure,

    /** Whether `commit` is the branch's tip or reachable from it. */
    landed(branch, commit) {
      const at = tip(branch);
      if (at === null) return false;
      if (at === commit) return true;
      ensure(at);
      return has(commit) && run(["merge-base", "--is-ancestor", commit, at]).status === 0;
    },

    /**
     * The commit that applies `patch` to `head`: built in a temporary index with no work tree,
     * its only parent `head`, the same inputs always giving the same commit.
     */
    build({ head, patch, message, dateMs, identity = AGENT_COMMIT_IDENTITY }) {
      ensure(head);
      const dir = mkdtempSync(join(tmpdir(), "agent-kit-publish-"));
      try {
        const env = { GIT_INDEX_FILE: join(dir, "index") };
        must(["read-tree", head], "tree-unreadable", { extraEnv: env });
        const file = join(dir, "patch");
        writeFileSync(file, patch);
        const applied = run(["apply", "--cached", "--whitespace=nowarn", file], { extraEnv: env });
        if (applied.status !== 0) throw new PublishGitError("patch-does-not-apply");
        const tree = must(["write-tree"], "tree-unreadable", { extraEnv: env }).trim();
        const entries = parseRaw(
          must(["diff-tree", "-r", "-z", "--no-renames", "--raw", head, tree], "tree-unreadable"),
        );
        const counts = new Map();
        const numstat = must(
          ["diff-tree", "-r", "-z", "--no-renames", "--numstat", head, tree],
          "tree-unreadable",
        );
        for (const row of numstat.split("\0").filter(Boolean)) {
          const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(row);
          if (!m) throw new PublishGitError("tree-unreadable");
          counts.set(m[3], { added: Number(m[1]) || 0, removed: Number(m[2]) || 0 });
        }
        for (const entry of entries) Object.assign(entry, counts.get(entry.path) ?? {});
        const when = commitTime(dateMs);
        const commit = must(
          ["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", head, "-m", message],
          "commit-failed",
          {
            extraEnv: {
              GIT_AUTHOR_NAME: identity.name,
              GIT_AUTHOR_EMAIL: identity.email,
              GIT_AUTHOR_DATE: when,
              GIT_COMMITTER_NAME: identity.name,
              GIT_COMMITTER_EMAIL: identity.email,
              GIT_COMMITTER_DATE: when,
            },
          },
        ).trim();
        return { commit, tree, entries };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    /** Each commit in `base..tip`, oldest first, with the paths it touched. */
    range(base, tipSha) {
      ensure(base);
      const list = must(
        ["rev-list", "--reverse", "--parents", `${base}..${tipSha}`],
        "range-failed",
      )
        .split("\n")
        .filter(Boolean);
      return list.map((row) => {
        const [sha, ...parents] = row.split(" ");
        const merge = parents.length > 1;
        const paths = merge
          ? []
          : must(
              [
                "diff-tree",
                "-r",
                "-z",
                "--no-renames",
                "--no-commit-id",
                "--name-only",
                "--root",
                sha,
              ],
              "range-failed",
            )
              .split("\0")
              .filter(Boolean);
        return { sha, merge, paths };
      });
    },

    /** The paths and changed line count of `base..tipSha`, for the Risk tier. */
    changed(base, tipSha) {
      ensure(base);
      const paths = must(
        ["diff", "--name-only", "-z", "--no-renames", `${base}..${tipSha}`],
        "range-failed",
      )
        .split("\0")
        .filter(Boolean);
      const lines = must(
        ["diff", "--numstat", "--no-renames", `${base}..${tipSha}`],
        "range-failed",
      )
        .split("\n")
        .filter(Boolean)
        .reduce((n, row) => {
          const [a, d] = row.split("\t");
          return n + (Number(a) || 0) + (Number(d) || 0);
        }, 0);
      return { paths, lines };
    },

    /**
     * Move the branch from exactly `expect` to `commit`. The lease passes only when the remote
     * holds `expect`, and `commit` is a child of it, so the push is a fast-forward and can
     * overwrite nothing; a branch that moved or was reset fails it.
     * Answers "pushed", "rejected" when git reports the ref was not updated, or "unknown" for
     * any other failure, a lost connection included, which may still have reached the remote.
     */
    push({ branch, commit, expect }) {
      if (!isBranchName(branch)) throw new PublishGitError("bad-branch");
      if (!SHA.test(commit) || !SHA.test(expect)) throw new PublishGitError("bad-revision");
      const ref = `refs/heads/${branch}`;
      const out = run(
        ["push", "--porcelain", `--force-with-lease=${ref}:${expect}`, remote, `${commit}:${ref}`],
        { extraEnv: { ...pushEnv, LC_ALL: "C" } },
      );
      if (out.status === 0) return "pushed";
      // Only these two say the ref was not updated; a lost report ("[remote failure]") or any
      // text not recognised may still have landed.
      const refused = out.stdout.split("\n").some((line) => {
        const [mark, refs, summary = ""] = line.split("\t");
        return (
          mark === "!" &&
          refs?.endsWith(`:${ref}`) &&
          (summary.startsWith("[rejected]") || summary.startsWith("[remote rejected]"))
        );
      });
      return refused ? "rejected" : "unknown";
    },
  };
}
