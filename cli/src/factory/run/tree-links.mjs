// Resolves symbolic links inside one commit's tree, for reads by path from git
// objects. `git show <commit>:<path>` does not follow a link on the way: a path
// through `.claude/skills` in Agent-kit's own repository, which is a link to
// `.agents/skills` whose entries link into `skills/` (ADR 0049), is "not in"
// the commit. A Consumer's copy is real folders, so it never needs this.
//
// Only links that stay inside the repository are followed, a bounded number of
// times; anything else resolves to null and the caller reports the path missing.

import { posix } from "node:path";

const LINK_MODE = "120000";
const MAX_HOPS = 8;

/**
 * `path` in `commit` with every link along it replaced by its target, or null
 * when a link leaves the repository or there are too many.
 *
 * @param {(args: string[]) => { status: number, stdout: string }} git
 * @param {string} commit
 * @param {string} path
 * @returns {string | null}
 */
export function resolveTreeLinks(git, commit, path) {
  let parts = path.split("/").filter(Boolean);
  let hops = 0;
  for (let i = 0; i < parts.length; i++) {
    const prefix = parts.slice(0, i + 1).join("/");
    const listed = git(["ls-tree", "--full-tree", "-z", commit, "--", prefix]);
    if (listed.status !== 0) return null;
    const entry = listed.stdout.split("\0").find((e) => e.endsWith(`\t${prefix}`));
    if (!entry) return null;
    if (!entry.startsWith(`${LINK_MODE} `)) continue;
    if (++hops > MAX_HOPS) return null;
    const target = git(["cat-file", "blob", `${commit}:${prefix}`]);
    if (target.status !== 0) return null;
    const joined = posix.normalize(posix.join(posix.dirname(prefix), target.stdout.trim()));
    if (posix.isAbsolute(target.stdout.trim()) || joined === ".." || joined.startsWith("../")) {
      return null;
    }
    parts = [...joined.split("/").filter((p) => p && p !== "."), ...parts.slice(i + 1)];
    i = -1;
  }
  return parts.join("/");
}
