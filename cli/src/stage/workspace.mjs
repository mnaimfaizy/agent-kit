// The copy of the checkout a CI Stage's sandbox gets (ADR 0025), as a tar the
// Launcher builds itself, under `workspace/`: every file of the checked-out
// commit, read blob by blob from git's objects, so no `.gitattributes` in the
// tree can leave a file out or rewrite it; no listed harness config or branch
// `.agents/skills` at any depth; trusted instructions, including real Claude
// Code skills from the trusted commit; and untracked files only when asked
// for. Untracked files follow the same filtering and trusted-instruction
// rules. A submodule is not copied.

import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { firstLine } from "../exec.mjs";
import { tarOf } from "../deep-scan/tar.mjs";

/** The most the copy holds: the Launcher keeps it in memory. */
export const MAX_WORKSPACE_BYTES = 1024 * 1024 * 1024;
/** The most untracked files may add to it. */
export const MAX_UNTRACKED_BYTES = 256 * 1024 * 1024;

const PREFIX = "workspace";
const LINK = "120000";
const EXECUTABLE = "100755";
/** How many links an instruction file's link is followed through. */
const LINK_HOPS = 5;

/** Why the copy could not be made. */
export class WorkspaceError extends Error {}

/**
 * Whether `path` is one of `listed`, or sits in one, at any depth.
 * @param {string} path  a repository path
 * @param {readonly string[]} listed  paths as a launch plan names them
 */
export function underListed(path, listed) {
  const walled = `/${path}/`;
  return listed.some((entry) => walled.includes(`/${entry}/`));
}

/** Whether a link at `path` could stand in for a folder that holds a listed path. */
function standsFor(path, listed) {
  const segments = path.split("/");
  return listed.some((entry) => {
    const parts = entry.split("/");
    for (let n = 1; n < parts.length; n++) {
      if (segments.slice(-n).join("/") === parts.slice(0, n).join("/")) return true;
    }
    return false;
  });
}

/**
 * The tar to unpack at the sandbox's root.
 * @param {{
 *   runner: import("../exec.mjs").Runner,
 *   root: string,
 *   commit: string,
 *   trusted: string,
 *   checkoutConfig: readonly string[],
 *   instructionFiles: readonly string[],
 *   untracked?: boolean,
 * }} opts  `commit` is the checked-out commit and `trusted` the trusted one.
 * @returns {Promise<{ tar: Buffer, files: number, left: number, skipped: number }>}
 *   `left` counts the entries left out as harness config or untrusted
 *   instructions, and `skipped` the untracked entries not copied (not a
 *   regular file, or past the size cap).
 */
export async function workspaceTar({
  runner,
  root,
  commit,
  trusted,
  checkoutConfig,
  instructionFiles,
  untracked = false,
}) {
  const {
    entries: all,
    head,
    wanted,
    keeps,
  } = await copied({ runner, root, commit, trusted, checkoutConfig, instructionFiles });
  const size = all.reduce((n, e) => n + e.size, 0);
  if (size > MAX_WORKSPACE_BYTES) {
    throw new WorkspaceError(
      `the checkout is larger than ${MAX_WORKSPACE_BYTES / 1024 / 1024} MiB, the most the Launcher holds in memory to copy in`,
    );
  }
  const read = await blobs(runner, root, all);
  const entries = new Map();
  const add = (path, entry) => entries.set(path, { path: `${PREFIX}/${path}`, ...entry });
  for (const e of all) {
    const data = read.get(e.oid);
    if (e.mode === LINK) add(e.path, { link: data.toString("utf8") });
    else add(e.path, { data, executable: e.mode === EXECUTABLE });
  }

  let skipped = 0;
  if (untracked) {
    let room = MAX_UNTRACKED_BYTES;
    for (const path of untrackedPaths(runner, root)) {
      if (entries.has(path) || !keeps(path, false)) continue;
      const file = join(root, path);
      let stat;
      try {
        stat = lstatSync(file);
      } catch {
        skipped += 1;
        continue;
      }
      // No link of the runner's is followed.
      if (!stat.isFile() || stat.size > room || throughLink(root, path)) {
        skipped += 1;
        continue;
      }
      room -= stat.size;
      add(path, { data: readFileSync(file), executable: (stat.mode & 0o111) !== 0 });
    }
  }

  const tar = tarOf([{ path: PREFIX, dir: true }, ...entries.values()]);
  return { tar, files: entries.size, left: head.length - wanted.length, skipped };
}

/**
 * What a writing Stage needs to make the sandbox's copy a git repository: a
 * pack of `commit`, its trees and its files (no history), the tracked paths the
 * copy leaves out or holds with other text (`skip`), and the files the copy
 * adds that `commit` does not track (`added`).
 * @param {Parameters<typeof workspaceTar>[0]} opts  as the copy's own
 */
export async function seedPack({
  runner,
  root,
  commit,
  trusted,
  checkoutConfig,
  instructionFiles,
}) {
  const r = runner("git", ["-C", root, "ls-tree", "-r", "-t", "-z", "--full-tree", commit], {
    maxBuffer: MAX_WORKSPACE_BYTES,
  });
  if (r.status !== 0) throw new WorkspaceError(firstLine(r.stderr) || "git ls-tree failed");
  const tracked = r.stdout
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      const [mode, type, oid] = line.slice(0, tab).split(" ");
      return { mode, type, oid, path: line.slice(tab + 1) };
    });
  const copy = await copied({ runner, root, commit, trusted, checkoutConfig, instructionFiles });
  const placed = new Map(copy.entries.map((e) => [e.path, e.oid]));
  const skip = tracked
    .filter((e) => e.type !== "tree" && placed.get(e.path) !== e.oid)
    .map((e) => e.path);
  const known = new Set(tracked.map((e) => e.path));
  const added = [...placed.keys()].filter((path) => !known.has(path));
  const tree = runner("git", ["-C", root, "rev-parse", `${commit}^{tree}`]);
  if (tree.status !== 0) throw new WorkspaceError(firstLine(tree.stderr) || "git rev-parse failed");
  // A submodule's commit is not one of this repository's objects.
  const objects = [
    commit,
    tree.stdout.trim(),
    ...tracked.filter((e) => e.type !== "commit").map((e) => e.oid),
  ];
  const packed = await runner.start("git", ["-C", root, "pack-objects", "-q", "--stdout"], {
    stdin: `${[...new Set(objects)].join("\n")}\n`,
    maxOutput: MAX_WORKSPACE_BYTES,
  });
  if (packed.truncated || packed.status !== 0) {
    throw new WorkspaceError(firstLine(packed.stderr) || "git pack-objects failed");
  }
  return { pack: packed.stdout, skip, added };
}

/** The tracked entries the copy holds, from `commit` and the trusted commit. */
async function copied({ runner, root, commit, trusted, checkoutConfig, instructionFiles }) {
  const withheld = [...checkoutConfig, ...instructionFiles];
  const keeps = (path, link) =>
    !underListed(path, withheld) && !(link && standsFor(path, withheld));

  const head = treeOf(runner, root, commit);
  const wanted = head.filter((e) => keeps(e.path, e.mode === LINK));
  const base = trusted === commit ? head : treeOf(runner, root, trusted);
  const instructions = base.filter(
    (e) => underListed(e.path, instructionFiles) && !underListed(e.path, checkoutConfig),
  );

  // A trusted instruction file that is a link is placed as what it names in the
  // trusted commit, a file or a folder's files (a Kit skill under
  // `.claude/skills`), so the checkout under audit does not decide its text.
  const byPath = new Map(base.map((e) => [e.path, e]));
  const links = await blobs(
    runner,
    root,
    base.filter((e) => e.mode === LINK),
  );
  // The entries `entry` puts at the path `at`. `entered` holds the folders
  // already being placed, so that links cannot lead round in a circle.
  const place = (entry, at, entered = [], hops = 0) => {
    if (entry.mode !== LINK) return [{ ...entry, path: at }];
    const target = links.get(entry.oid).toString("utf8");
    if (hops >= LINK_HOPS || posix.isAbsolute(target)) return [];
    const named = posix.join(posix.dirname(entry.path), target).replace(/\/$/, "");
    const file = byPath.get(named);
    if (file) return place(file, at, entered, hops + 1);
    if (entered.includes(named)) return [];
    // A target outside the tree, or the tree's root, has nothing under it here.
    return base
      .filter((e) => e.path.startsWith(`${named}/`))
      .flatMap((e) =>
        place(e, `${at}${e.path.slice(named.length)}`, [...entered, named], hops + 1),
      );
  };
  const placed = instructions
    .flatMap((e) => place(e, e.path))
    .filter((e) => !underListed(e.path, checkoutConfig));
  // A file or link of the checkout's where a trusted instruction file needs a
  // folder would send it elsewhere, or stop the unpacking: it is left out.
  const shadows = (e) => placed.some((p) => p.path.startsWith(`${e.path}/`));

  const all = [...wanted.filter((e) => !shadows(e)), ...placed];
  return { entries: all, head, wanted, keeps };
}

/** Whether any folder on the way to `path` is a symbolic link. */
function throughLink(root, path) {
  const segments = path.split("/").slice(0, -1);
  return segments.some((_, i) =>
    lstatSync(join(root, ...segments.slice(0, i + 1))).isSymbolicLink(),
  );
}

/** Every file and link of `commit`, as { mode, oid, size, path }. */
function treeOf(runner, root, commit) {
  const r = runner("git", ["-C", root, "ls-tree", "-r", "-l", "-z", "--full-tree", commit], {
    maxBuffer: MAX_WORKSPACE_BYTES,
  });
  if (r.status !== 0) throw new WorkspaceError(firstLine(r.stderr) || "git ls-tree failed");
  return r.stdout
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      const [mode, type, oid, size] = line.slice(0, tab).split(/ +/);
      return { mode, type, oid, size: Number(size), path: line.slice(tab + 1) };
    })
    .filter((e) => e.type === "blob");
}

/** The bytes of each entry's blob, by object id. */
async function blobs(runner, root, entries) {
  const oids = [...new Set(entries.map((e) => e.oid))];
  const found = new Map();
  if (!oids.length) return found;
  const r = await runner.start("git", ["-C", root, "cat-file", "--batch"], {
    stdin: `${oids.join("\n")}\n`,
    maxOutput: MAX_WORKSPACE_BYTES + oids.length * 128,
  });
  if (r.truncated || r.status !== 0) {
    throw new WorkspaceError(firstLine(r.stderr) || "git cat-file failed");
  }
  let at = 0;
  for (const oid of oids) {
    const end = r.stdout.indexOf(0x0a, at);
    const [name, type, size] = r.stdout.subarray(at, end).toString("utf8").split(" ");
    if (end < 0 || name !== oid || type !== "blob") {
      throw new WorkspaceError(`git cat-file did not give the object ${oid}`);
    }
    found.set(oid, r.stdout.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return found;
}

/** Every untracked file, ignored ones included. A nested repository is not entered. */
function untrackedPaths(runner, root) {
  const r = runner("git", ["-C", root, "ls-files", "-z", "--others", "--full-name"], {
    maxBuffer: MAX_WORKSPACE_BYTES,
  });
  if (r.status !== 0) throw new WorkspaceError(firstLine(r.stderr) || "git ls-files failed");
  return r.stdout
    .split("\0")
    .filter((p) => p && !p.endsWith("/") && !p.split("/").includes(".git"));
}
