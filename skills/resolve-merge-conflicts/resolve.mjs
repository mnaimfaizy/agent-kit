#!/usr/bin/env node
// The mechanics of one Conflict resolution: the part that must not depend on
// the resolver's judgment. It merges the base into the branch in a worktree of
// its own, and moves the branch only to a merge commit that holds what the
// resolver listed and passed the tests. It never rebases, pushes or forces.
//
// Usage, from the repository root:
//   node resolve.mjs start --branch <branch> --base <ref> --dir <dir> [--path <glob>]...
//   node resolve.mjs finish --dir <dir> --notes <file> --test <command>
//   node resolve.mjs stop --dir <dir> --report <file>
//   node resolve.mjs abort --dir <dir>
//
// Each command prints JSON and exits 0, or says what is wrong on stderr and
// exits 1. Exit 2 is a usage error.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { problemsIn } from "./result.mjs";

class Refusal extends Error {}
class Usage extends Error {}

const USAGE = `usage: resolve.mjs start --branch <branch> --base <ref> --dir <dir> [--path <glob>]...
       resolve.mjs finish --dir <dir> --notes <file> --test <command>
       resolve.mjs stop --dir <dir> --report <file>
       resolve.mjs abort --dir <dir>
`;

const MAX_BUFFER = 64 * 1024 * 1024;

/** Run git in `cwd`, never through a shell. */
function run(cwd, args, env = process.env) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: MAX_BUFFER });
  if (result.error) throw result.error;
  return result;
}

/** `run`, refusing on failure; returns stdout without its last newline. */
function git(cwd, ...args) {
  const result = run(cwd, args);
  if (result.status !== 0) throw new Refusal(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.replace(/\n$/, "");
}

const nulList = (text) => text.split("\0").filter(Boolean);

/** `git status`'s two letters for an unmerged path; "us" is the branch. */
const CONFLICTS = {
  UU: "both modified",
  AA: "both added",
  DD: "both deleted",
  DU: "deleted on the branch",
  UD: "deleted on the base",
  AU: "added on the branch",
  UA: "added on the base",
};

function unmerged(worktree) {
  return nulList(git(worktree, "status", "--porcelain", "-z", "--no-renames"))
    .filter((entry) => Object.hasOwn(CONFLICTS, entry.slice(0, 2)))
    .map((entry) => ({ path: entry.slice(3), conflict: CONFLICTS[entry.slice(0, 2)] }));
}

const commitOf = (cwd, ref) =>
  git(cwd, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);

/**
 * The worktree's files as a tree, untracked ones included and ignored ones not,
 * read through a copy of the index so the real one is left alone.
 */
function snapshot(worktree, work) {
  const index = join(work, "snapshot.index");
  copyFileSync(resolve(worktree, git(worktree, "rev-parse", "--git-path", "index")), index);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const add = run(worktree, ["add", "-A"], env);
  const tree = run(worktree, ["write-tree"], env);
  rmSync(index, { force: true });
  const failed = [add, tree].find((result) => result.status !== 0);
  if (failed) throw new Refusal(`cannot snapshot the worktree: ${failed.stderr.trim()}`);
  return tree.stdout.trim();
}

/** `*` stays in one folder, `**` crosses them, a trailing `/` is a whole folder. */
function glob(pattern) {
  const whole = pattern.endsWith("/") ? `${pattern}**` : pattern;
  const source = whole
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`, "s");
}

/** Whether the resolver may change `path`. With no globs given, it may change any. */
const mayChange = (allowed, path) => !allowed.length || allowed.some((p) => glob(p).test(path));

const isAncestor = (cwd, older, newer) =>
  run(cwd, ["merge-base", "--is-ancestor", older, newer]).status === 0;

/** The working folder, created; refused where its files would show up as the repository's own. */
function workingFolder(root, dir) {
  const work = resolve(dir);
  if (existsSync(join(work, "worktree")))
    throw new Refusal(`a resolution is already in progress in ${work}: finish, stop or abort it`);
  mkdirSync(work, { recursive: true });
  const inside = relative(realpathSync(root), realpathSync(work));
  const outside = inside.startsWith("..") || isAbsolute(inside);
  if (!outside && run(root, ["check-ignore", "-q", join(realpathSync(work), "x")]).status !== 0)
    throw new Refusal(`${work} is inside the repository and not ignored by git`);
  return work;
}

/** A submodule is a commit id, not hunks: there is nothing here to settle or to test. */
function submoduleConflicts(worktree) {
  const entries = nulList(git(worktree, "ls-files", "-u", "-z"));
  return [...new Set(entries.filter((e) => e.startsWith("160000 ")).map((e) => e.split("\t")[1]))];
}

function start({ branch, base, dir, path: allowed = [] }) {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel");
  const from = commitOf(root, `refs/heads/${branch}`);
  const baseSha = commitOf(root, base);
  if (isAncestor(root, baseSha, from)) return { status: "up-to-date", from, base_sha: baseSha };
  const checkout = checkoutOf(root, branch);
  if (checkout && git(checkout, "status", "--porcelain", "--untracked-files=no"))
    throw new Refusal(`${checkout} has uncommitted changes on ${branch}: commit them first`);

  const work = workingFolder(root, dir);
  const worktree = join(work, "worktree");
  rmSync(join(work, "result.json"), { force: true });
  git(root, "worktree", "add", "-q", "--detach", worktree, from);
  try {
    // A recorded resolution (rerere) would settle hunks nobody looked at.
    const merge = run(worktree, [
      "-c",
      "rerere.enabled=false",
      "merge",
      "--no-ff",
      "--no-commit",
      baseSha,
    ]);
    const conflicts = unmerged(worktree);
    if (!conflicts.length) {
      if (merge.status !== 0) throw new Refusal(`git merge failed: ${merge.stderr.trim()}`);
      remove({ root, worktree });
      return { status: "clean", from, base_sha: baseSha };
    }
    const submodules = submoduleConflicts(worktree);
    if (submodules.length)
      throw new Refusal(`a submodule conflicts (${submodules.join(", ")}): resolve it by hand`);
    // What the merge alone gives: anything that differs from it later is the resolver's.
    const merged = snapshot(worktree, work);
    const state = { root, branch, base, base_sha: baseSha, from, allowed, conflicts, merged };
    writeFileSync(join(work, "state.json"), `${JSON.stringify(state, null, 2)}\n`);
    return { status: "conflicted", worktree, from, base_sha: baseSha, conflicts };
  } catch (error) {
    // Nothing can resume a half-started run, so don't leave its worktree behind.
    remove({ root, worktree });
    throw error;
  }
}

function session(dir) {
  const work = resolve(dir);
  const worktree = join(work, "worktree");
  if (!existsSync(worktree) || !existsSync(join(work, "state.json")))
    throw new Refusal(`no resolution is in progress in ${work}: run \`start\` first`);
  const state = JSON.parse(readFileSync(join(work, "state.json"), "utf8"));
  return { work, worktree, ...state };
}

/** Where `branch` is checked out, or undefined. */
function checkoutOf(root, branch) {
  let path;
  for (const line of git(root, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    if (line === `branch refs/heads/${branch}`) return path;
  }
}

/** Move the branch forward to `head`, and its checkout with it. Never anything but forward. */
function advance({ root, branch, from }, head) {
  const checkout = checkoutOf(root, branch);
  if (checkout) git(checkout, "merge", "-q", "--ff-only", head);
  else git(root, "update-ref", `refs/heads/${branch}`, head, from);
}

function remove({ root, worktree }) {
  git(root, "worktree", "remove", "--force", worktree);
}

/** The fields every result carries. */
const common = ({ branch, base, base_sha, from }, kind, head) => ({
  version: 1,
  result: kind,
  branch,
  base,
  base_sha,
  from,
  head,
});

function checked(result) {
  const problems = problemsIn(result);
  if (problems.length) throw new Refusal(problems.join("\n"));
  return result;
}

/** Write the result file, drop the worktree, and return the result. */
function end(current, result) {
  writeFileSync(join(current.work, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  remove(current);
  return result;
}

function runTests(worktree, command) {
  const test = spawnSync(command, {
    cwd: worktree,
    shell: true,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  const output = `${test.stdout ?? ""}${test.stderr ?? ""}`.trim().slice(-2000);
  return { command, exit_code: test.status ?? 1, output };
}

const MARKERS = /^(?:<{7}|>{7})(?: |$)/gm;
const markersIn = (text) => text.match(MARKERS)?.length ?? 0;

/** The entry at `path` itself, a symlink not followed, or undefined. */
const entryAt = (path) => lstatSync(path, { throwIfNoEntry: false });

/** Whether a conflicted file holds more marker lines than either side had on its own. */
function hasMarkers({ worktree, from, base_sha }, path) {
  const file = join(worktree, path);
  if (!entryAt(file)?.isFile()) return false;
  const sides = [from, base_sha].map((sha) =>
    markersIn(run(worktree, ["show", `${sha}:${path}`]).stdout),
  );
  return markersIn(readFileSync(file, "utf8")) > Math.max(...sides);
}

/** Every way the notes and the worktree disagree. */
function disagreements(current, files, outside) {
  const { worktree, work, conflicts, merged } = current;
  const conflicted = new Set(conflicts.map((c) => c.path));
  const changed = nulList(
    git(
      worktree,
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-only",
      merged,
      snapshot(worktree, work),
    ),
  ).filter((path) => !conflicted.has(path));
  const noted = new Set(files.map((f) => f.path));
  const listed = new Set(outside.map((o) => o.path));
  return [
    ...[...conflicted]
      .filter((path) => !noted.has(path))
      .map((path) => `${path} conflicted, but has no entry in \`files\``),
    ...[...noted]
      .filter((path) => !conflicted.has(path))
      .map((path) => `${path} is in \`files\`, but did not conflict`),
    ...changed
      .filter((path) => !listed.has(path))
      .map((path) => `${path} changed, but is not in \`outside\`: list it with why, or undo it`),
    ...[...listed]
      .filter((path) => !changed.includes(path))
      .map((path) => `${path} is in \`outside\`, but did not change`),
    ...[...conflicted]
      .filter((path) => hasMarkers(current, path))
      .map((path) => `${path} still has conflict markers`),
  ];
}

function readNotes(file) {
  const notes = JSON.parse(readFileSync(file, "utf8"));
  const entries = (list, field) =>
    Array.isArray(list) &&
    list.every(
      (e) => typeof e?.path === "string" && typeof e?.[field] === "string" && e[field].trim(),
    );
  if (!entries(notes?.files, "kept") || !entries(notes?.outside, "why"))
    throw new Refusal(
      'the notes must be {"files": [{"path", "kept"}], "outside": [{"path", "why"}]}, with no empty text',
    );
  return notes;
}

/**
 * Why the branch's checkout, if it has one, could not follow the merge of
 * `tree`. Asked before the commit, so that it can be put right and run again.
 */
function checkoutProblems({ root, worktree, branch, from }, tree) {
  const checkout = checkoutOf(root, branch);
  if (!checkout) return [];
  if (git(checkout, "status", "--porcelain", "--untracked-files=no"))
    return [`${checkout} has uncommitted changes on ${branch}: set them aside, then finish again`];
  const added = nulList(
    git(
      worktree,
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-only",
      "--diff-filter=A",
      from,
      tree,
    ),
  );
  return added
    .filter((path) => entryAt(join(checkout, path))?.isDirectory() === false)
    .map((path) => `${path} is untracked in ${checkout} and in the way of the merge: move it`);
}

/** Commit the merge, and refuse a commit that is not exactly the two parents and the checked tree. */
function commitMerge({ worktree, branch, base, from, base_sha }, tree) {
  git(worktree, "commit", "-q", "-m", `Merge ${base} into ${branch}`);
  const [head, ...parents] = git(worktree, "rev-list", "--parents", "-n", "1", "HEAD").split(" ");
  if (
    parents.join(" ") !== `${from} ${base_sha}` ||
    git(worktree, "rev-parse", "HEAD^{tree}") !== tree
  )
    throw new Refusal(
      "the commit is not what was checked: the test command or a git hook changed what was staged. " +
        `${branch} was not moved: abort, and start again`,
    );
  return head;
}

function finish({ dir, notes, test }) {
  const current = session(dir);
  const { worktree, branch, conflicts, allowed, base_sha } = current;
  const { files, outside } = readNotes(notes);
  if (commitOf(current.root, `refs/heads/${branch}`) !== current.from)
    throw new Refusal(`${branch} moved since \`start\`: abort, and start again from its new head`);
  if (commitOf(worktree, "HEAD") !== current.from)
    throw new Refusal("something committed in the worktree: abort, and start again");
  if (run(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).stdout.trim() !== base_sha)
    throw new Refusal(`the worktree is no longer merging ${base_sha}: abort, and start again`);
  const problems = disagreements(current, files, outside);
  if (problems.length) throw new Refusal(problems.join("\n"));

  const kept = new Map(files.map((file) => [file.path, file.kept]));
  const reasons = outside.map(({ path, why }) => ({ path, why }));
  const wider = [
    ...conflicts.map((c) => ({ path: c.path, why: kept.get(c.path) })),
    ...reasons,
  ].filter((change) => !mayChange(allowed, change.path));
  if (wider.length)
    return end(current, checked({ ...common(current, "wider-paths", current.from), paths: wider }));

  git(worktree, "add", "-A");
  const tree = git(worktree, "write-tree");
  const blocked = checkoutProblems(current, tree);
  if (blocked.length) throw new Refusal(blocked.join("\n"));

  const tests = runTests(worktree, test);
  if (tests.exit_code !== 0)
    throw new Refusal(
      `the tests failed (exit ${tests.exit_code}), so nothing was committed:\n${tests.output}`,
    );

  const head = commitMerge(current, tree);
  const result = checked({
    ...common(current, "resolved", head),
    files: conflicts.map((c) => ({ ...c, kept: kept.get(c.path) })),
    outside: reasons,
    tests,
  });
  advance(current, head);
  return end(current, result);
}

/** End the resolution with no commit: a question for a person, or paths it may not change. */
function stop({ dir, report }) {
  const current = session(dir);
  const { result: kind, ...body } = JSON.parse(readFileSync(report, "utf8"));
  if (kind === "resolved") throw new Refusal("only `finish` ends a resolution as resolved");
  const result = checked({ ...body, ...common(current, kind, current.from) });
  const inside = (result.paths ?? []).filter(({ path }) => mayChange(current.allowed, path));
  if (inside.length)
    throw new Refusal(
      inside.map(({ path }) => `${path} is already inside the paths you may change`).join("\n"),
    );
  return end(current, result);
}

function abort({ dir }) {
  const current = session(dir);
  remove(current);
  return { status: "aborted", from: current.from };
}

const COMMANDS = {
  start: { run: start, required: ["branch", "base", "dir"], repeated: ["path"] },
  finish: { run: finish, required: ["dir", "notes", "test"] },
  stop: { run: stop, required: ["dir", "report"] },
  abort: { run: abort, required: ["dir"] },
};

function parse(argv) {
  const [name, ...rest] = argv;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) throw new Usage();
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i].replace(/^--/, "");
    const value = rest[i + 1];
    if (flag === rest[i] || value === undefined) throw new Usage();
    if (command.repeated?.includes(flag)) (options[flag] ??= []).push(value);
    else if (command.required.includes(flag)) options[flag] = value;
    else throw new Usage();
  }
  if (command.required.some((flag) => !options[flag])) throw new Usage();
  return { command, options };
}

function main(argv) {
  try {
    const { command, options } = parse(argv);
    process.stdout.write(`${JSON.stringify(command.run(options), null, 2)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof Usage) {
      process.stderr.write(USAGE);
      return 2;
    }
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  process.exitCode = main(process.argv.slice(2));
