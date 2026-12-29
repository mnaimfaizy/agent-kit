#!/usr/bin/env node
// Maintainer tooling: compares a release-prepared commit with the candidate it
// was prepared from, and refuses any difference that nothing accounts for. It
// reads both as data, reaches no network, and never tags or publishes.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { filterDrivers, manifestProblem, serialise } from "./candidate-manifest.mjs";

const SCRIPT = fileURLToPath(import.meta.url);

const MAX_MANIFEST = 32 * 1024 * 1024;
const MAX_ARCHIVE = 64 * 1024 * 1024;
const MAX_EXPLAINED = 32 * 1024 * 1024;
const PYTHON_TIMEOUT = 5 * 60 * 1000;

const RELEASE_SCRIPTS = ["scripts/release.py", "scripts/verify_release_snapshot.py"];
const ANSWER_SCRIPT = "scripts/prepare_result.py";
const MAIN = "refs/remotes/origin/main";

const FILES = {
  "candidate-manifest": MAX_MANIFEST,
  "prepared-manifest": MAX_MANIFEST,
  archive: MAX_ARCHIVE,
  explained: MAX_EXPLAINED,
};
const OPTIONAL = ["explained", "explained-sha256"];
const COMMANDS = {
  prepared: [
    "repo",
    "tag",
    "from",
    ...Object.keys(FILES).flatMap((f) => [f, `${f}-sha256`]),
    "out",
  ],
};

const PYTHON_OPTIONS = ["-I", "-S", "-B", "-X", "utf8"];
const PYTHON_FLOOR = "import sys; sys.exit(sys.version_info < (3, 10))";

class Refusal extends Error {
  constructor(reason, detail) {
    super(`refused: ${reason}: ${oneLine(detail)}`);
    this.reason = reason;
  }
}

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

// A path or a key comes from a file under check, and could otherwise add a line
// of its own to the output.
const oneLine = (text) =>
  text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true });

// Absolute entries alone: a relative or empty one would find a `git` or a
// `python3` in whatever folder the caller stands in.
const SEARCH = (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
const SEARCH_PATH = SEARCH.join(delimiter);

function onPath(name) {
  for (const folder of SEARCH) {
    const candidate = join(folder, name);
    try {
      const info = statSync(candidate);
      if (info.isFile() && (info.mode & 0o111) !== 0) return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

const GIT = onPath("git");
const PYTHON = onPath("python3");

// Node adds NODE_V8_COVERAGE to any child whose environment does not name it.
const PYTHON_ENV = { PATH: SEARCH_PATH, NODE_V8_COVERAGE: undefined };

// The user's own configuration stays in reach, because the builder's git reads
// it too: a promisor remote or a filter driver named only there must be seen.
const GIT_ENV = {
  PATH: SEARCH_PATH,
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  GIT_NO_REPLACE_OBJECTS: "1",
  NODE_V8_COVERAGE: undefined,
};

function git(cwd, args) {
  if (GIT === null) return { status: null, stdout: Buffer.alloc(0), quiet: false };
  const run = spawnSync(GIT, ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args], {
    cwd,
    env: GIT_ENV,
    maxBuffer: 1024 * 1024 * 1024,
  });
  return {
    status: run.error ? null : run.status,
    stdout: run.stdout ?? Buffer.alloc(0),
    quiet: run.stderr?.length === 0,
  };
}

const gitText = (cwd, args) => {
  const run = git(cwd, args);
  return run.status === 0 ? run.stdout.toString("utf8").trim() : null;
};

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(COMMANDS, command ?? "")) refuse("usage", "command");
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const match = /^--([a-z0-9-]+)(?:=(.*))?$/s.exec(rest[i]);
    const name = match?.[1];
    if (!match || !COMMANDS[command].includes(name)) refuse("usage", "option");
    if (Object.hasOwn(options, name)) refuse("usage", `--${name}`);
    let value = match[2];
    if (value === undefined) {
      if (i + 1 >= rest.length) refuse("usage", `--${name}`);
      value = rest[++i];
    }
    if (value === "") refuse("usage", `--${name}`);
    options[name] = value;
  }
  for (const name of COMMANDS[command]) {
    if (!OPTIONAL.includes(name) && !Object.hasOwn(options, name)) refuse("usage", `--${name}`);
  }
  for (const [i, name] of OPTIONAL.entries()) {
    if (!Object.hasOwn(options, name) && Object.hasOwn(options, OPTIONAL[1 - i])) {
      refuse("usage", `--${name}`);
    }
  }
  return options;
}

const realFolder = (path) => {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
};

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
};

function topOf(folder) {
  const top = gitText(folder, ["rev-parse", "--show-toplevel"]);
  return top === null || top === "" ? null : realFolder(top);
}

function configEntries(repo) {
  const run = git(repo, ["config", "-z", "--list"]);
  if (run.status !== 0) return null;
  return run.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((item) => {
      const cut = item.indexOf("\n");
      return cut < 0 ? [item, ""] : [item.slice(0, cut), item.slice(cut + 1)];
    });
}

const FALSE = new Set(["false", "no", "off", "0"]);

const isPartial = ([key, value]) => {
  const lower = key.toLowerCase();
  return (
    lower === "extensions.partialclone" ||
    /^remote\..*\.partialclonefilter$/.test(lower) ||
    (/^remote\..*\.promisor$/.test(lower) && !FALSE.has(value.toLowerCase()))
  );
};

// Read before any object is: in a partial clone git would fetch a missing one,
// and a replace ref or a graft would show another history than the real one.
function checkRepository(path) {
  const repo = realFolder(path);
  if (repo === null || topOf(repo) !== repo) refuse("usage", "--repo");
  if (gitText(repo, ["rev-parse", "--is-shallow-repository"]) !== "false") {
    refuse("usage", "--repo: shallow");
  }
  const config = configEntries(repo);
  if (config === null || config.some(isPartial)) refuse("usage", "--repo: partial clone");
  if (gitText(repo, ["for-each-ref", "--format=%(refname)", "refs/replace/"]) !== "") {
    refuse("usage", "--repo: refs/replace/");
  }
  const grafts = gitText(repo, ["rev-parse", "--git-path", "info/grafts"]);
  if (grafts === null || existsSync(resolve(repo, grafts))) refuse("usage", "--repo: info/grafts");
  return repo;
}

function checkUsage(options) {
  if (process.platform !== "linux") refuse("usage", "platform");
  // Both are printed as part of one line.
  for (const name of ["tag", "from"]) {
    if (!/^[\x21-\x7e]+$/.test(options[name])) refuse("usage", `--${name}`);
  }
  if (options.from === options.tag) refuse("usage", "--from");
  const version = /^git version (\d+)\.(\d+)/.exec(gitText("/", ["--version"]) ?? "");
  if (!version || +version[1] < 2 || (+version[1] === 2 && +version[2] < 41)) {
    refuse("usage", "git");
  }
  if (PYTHON === null) refuse("usage", "python3");
  const python = spawnSync(PYTHON, [...PYTHON_OPTIONS, "-c", PYTHON_FLOOR], {
    cwd: "/",
    env: PYTHON_ENV,
    timeout: PYTHON_TIMEOUT,
    stdio: "ignore",
  });
  if (python.status !== 0) refuse("usage", "python3");
  const repo = checkRepository(options.repo);
  const out = realFolder(options.out);
  const own = topOf(dirname(SCRIPT));
  if (
    out === null ||
    readdirSync(out).length !== 0 ||
    inside(out, repo) ||
    (own !== null && inside(out, own))
  ) {
    refuse("usage", "--out");
  }
  return { repo, own };
}

/** A regular file's blob in one commit, or null. */
function blobAt(repo, commit, path) {
  const text = gitText(repo, ["ls-tree", "-z", "--full-tree", commit, "--", path]);
  const match = /^100(?:644|755) blob ([0-9a-f]+)\t([^\0]*)\0$/.exec(text ?? "");
  return match && match[2] === path ? match[1] : null;
}

function toolRevision(top) {
  if (top === null) refuse("tool-unclean", "checkout");
  const drivers = filterDrivers(configEntries(top) ?? refuse("tool-unclean", "configuration"));
  // A name `-c` cannot carry would leave its driver unemptied.
  if (drivers.some((d) => d.includes("="))) refuse("tool-unclean", "filter");
  const off = drivers.flatMap((d) =>
    ["clean", "smudge", "process"].flatMap((kind) => ["-c", `filter.${d}.${kind}=`]),
  );
  const status = git(top, [
    ...off,
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=dirty",
  ]);
  if (status.status !== 0) refuse("tool-unclean", "status");
  if (status.stdout.length > 0) {
    refuse("tool-unclean", status.stdout.toString("utf8").split("\0")[0].slice(3));
  }
  const commit = gitText(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (commit === null) refuse("tool-unclean", "HEAD");
  const blobs = new Map();
  for (const path of [ANSWER_SCRIPT, ...RELEASE_SCRIPTS]) {
    blobs.set(path, blobAt(top, commit, path) ?? refuse("tool-unclean", path));
  }
  return { top, commit, blobs };
}

// The three files come from Git and run in a folder of their own: a checkout
// that is clean for Git can still hold ignored compiled code beside them.
function askPython(tool, question) {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), "reconcile-release-"));
  try {
    for (const [path, blob] of tool.blobs) {
      const read = git(tool.top, ["cat-file", "blob", blob]);
      if (read.status !== 0) throw new Error("a blob of the tool's own revision");
      writeFileSync(join(temp, basename(path)), read.stdout, { flag: "wx", mode: 0o600 });
    }
    const run = spawnSync(PYTHON, [...PYTHON_OPTIONS, join(temp, basename(ANSWER_SCRIPT))], {
      cwd: temp,
      env: PYTHON_ENV,
      input: JSON.stringify(question),
      timeout: PYTHON_TIMEOUT,
      maxBuffer: 1024 * 1024 * 1024,
    });
    if (run.status !== 0 || run.error) throw new Error("python3");
    return JSON.parse(utf8.decode(run.stdout));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function readBounded(path, limit) {
  // Without O_NONBLOCK, opening a named pipe would wait for a writer.
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.size > limit) return null;
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    for (;;) {
      const count = readSync(file, bytes, length, bytes.length - length, null);
      length += count;
      if (count === 0) return bytes.subarray(0, length);
      if (length === bytes.length) return null;
    }
  } finally {
    closeSync(file);
  }
}

// A problem is kept, not refused: each file's row comes later, in its order.
function readGiven(options, name) {
  let bytes = null;
  try {
    bytes = readBounded(options[name], FILES[name]);
  } catch {
    // Reported as the option below.
  }
  if (bytes === null) return { bytes, problem: `--${name}` };
  const matches = sha256(bytes) === options[`${name}-sha256`];
  return { bytes, problem: matches ? null : `--${name}-sha256` };
}

function parseManifest(name, given) {
  if (given.problem !== null) refuse("manifest-invalid", given.problem);
  const option = `--${name}`;
  let manifest;
  try {
    manifest = JSON.parse(utf8.decode(given.bytes));
  } catch {
    refuse("manifest-invalid", `${option}: JSON`);
  }
  if (!isObject(manifest)) refuse("manifest-invalid", `${option}: JSON`);
  const problem = manifestProblem(manifest);
  if (problem !== null) refuse("manifest-invalid", `${option}: ${problem}`);
  if (!serialise(manifest).equals(given.bytes)) {
    refuse("manifest-invalid", `${option}: canonical bytes`);
  }
  return manifest;
}

function checkInGit(repo, name, manifest) {
  const { object_format: format, commit, tree } = manifest.subject.repository;
  const differs = (key) =>
    refuse("manifest-invalid", `--${name}: manifest.subject.repository.${key}`);
  if (gitText(repo, ["rev-parse", "--show-object-format"]) !== format) differs("object_format");
  const resolved = (kind) =>
    gitText(repo, ["rev-parse", "--verify", "--quiet", `${commit}^{${kind}}`]);
  if (resolved("commit") !== commit) differs("commit");
  if (resolved("tree") !== tree) differs("tree");
}

function isAncestor(repo, older, newer) {
  const { status } = git(repo, ["merge-base", "--is-ancestor", older, newer]);
  if (status !== 0 && status !== 1) throw new Error("git merge-base");
  return status === 0;
}

/** The object one full ref name holds, null when there is no such ref. */
function readRef(repo, name) {
  const run = git(repo, ["for-each-ref", "--format=%(refname) %(objectname)", name]);
  // git only warns about a ref it cannot read, and leaves it out.
  if (run.status !== 0 || !run.quiet) return "unreadable";
  const lines = run.stdout.toString("utf8").split("\n");
  // The name is a pattern to git, so it can match more than itself.
  const own = lines.find((line) => line.slice(0, line.lastIndexOf(" ")) === name);
  return own === undefined ? null : own.slice(own.lastIndexOf(" ") + 1);
}

function checkStart(repo, tool, options, releaseLine, given) {
  const names = ["candidate-manifest", "prepared-manifest"];
  const manifests = names.map((name) => parseManifest(name, given[name]));
  const commits = manifests.map((m) => m.subject.repository.commit);
  for (const [i, commit] of commits.entries()) {
    if (commit === tool.commit) refuse("self-verification", `--${names[i]}`);
  }
  for (const [i, manifest] of manifests.entries()) checkInGit(repo, names[i], manifest);

  const [candidate, prepared] = manifests;
  const builder = candidate.build.builder.commit;
  if (builder === null || builder !== prepared.build.builder.commit) {
    refuse("builder-differs", "manifest.build.builder.commit");
  }
  if (!isAncestor(repo, commits[0], commits[1])) {
    refuse("not-descended", "--prepared-manifest: manifest.subject.repository.commit");
  }
  if (readRef(repo, MAIN) !== commits[1]) refuse("main-moved", MAIN);
  const tagRef = `refs/tags/${options.tag}`;
  if (readRef(repo, tagRef) !== null) refuse("tag-exists", tagRef);

  if (!releaseLine.tag) refuse("version-mismatch", "--tag");
  if (`v${prepared.subject.product.version}` !== options.tag) {
    refuse("version-mismatch", "--prepared-manifest: manifest.subject.product.version");
  }
  const was = `v${candidate.subject.product.version}`;
  if (was !== options.from && was !== options.tag) refuse("version-mismatch", "--from");

  for (const path of RELEASE_SCRIPTS) {
    const own = tool.blobs.get(path);
    if (commits.some((commit) => blobAt(repo, commit, path) !== own)) {
      refuse("rules-changed", path);
    }
  }
  return { candidate, prepared };
}

function execute(argv) {
  const options = parseArgs(argv);
  const { repo, own } = checkUsage(options);
  const tool = toolRevision(own);
  const { release_line: releaseLine } = askPython(tool, { from: options.from, tag: options.tag });
  if (!releaseLine.from) refuse("usage", "--from");
  const given = {};
  for (const name of Object.keys(FILES)) {
    if (options[name] !== undefined) given[name] = readGiven(options, name);
  }
  checkStart(repo, tool, options, releaseLine, given);
  // Until the comparison exists, no run may end as if it had passed.
  refuse("not-built", "comparison");
}

try {
  for (const line of execute(process.argv.slice(2))) console.log(line);
} catch (e) {
  // Any other error's message can hold what a file held, so it is not printed.
  console.error(e instanceof Refusal ? e.message : "failed: unexpected error");
  process.exitCode = e instanceof Refusal && e.reason === "usage" ? 2 : 1;
}
