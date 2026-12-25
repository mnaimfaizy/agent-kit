#!/usr/bin/env node
// Maintainer tooling: installs one approved CLI package into a fixed location
// under a store, checks it with the package verifier right before and right
// after each run, and starts the CLI from it without PATH. Commands, the order,
// the refusals and the record are in docs/design/cli-package-binding.md.
// See ADR 0076

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { constants } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { findKitPins } from "../cli/src/callers.mjs";
import { checkPins } from "../cli/src/checks/pins.mjs";
import { cliPinsOf } from "../cli/src/factory/doctor/files.mjs";
import { parseKitOwnedManifest } from "../cli/src/kit-owned-paths.mjs";
import { versionForTag } from "../cli/src/tags.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { Refusal, checkPrefixPermissions, execute, readExpected } from "./verify-cli-package.mjs";

const SCRIPT = fileURLToPath(import.meta.url);

const MAX_EXPECTED = 32 * 1024 * 1024;
// Never `os.tmpdir()`: it reads TMPDIR, and the verifier reads no environment
// variable but PATH.
const TEMP_ROOT = "/tmp";

const COMMANDS = {
  prepare: ["expected", "expected-sha256", "archive", "store"],
  run: [
    "use",
    "expected",
    "expected-sha256",
    "verifier-commit",
    "store",
    "consumer",
    "consumer-commit",
    "record",
  ],
  discard: ["expected-sha256", "store"],
};
const USES = ["qualification", "recovery"];
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST = /^[0-9a-f]{64}$/;
const WORKFLOW_MODES = ["100644", "100755"];

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Absolute entries alone, as the builder searches: a relative or empty one
// would find a `node` or `npm` in whatever folder the caller stands in.
const SEARCH = (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
const SEARCH_PATH = SEARCH.join(delimiter);

// A child's whole environment. Node adds NODE_V8_COVERAGE from the caller to
// any child whose environment does not name it, so it is named, as undefined,
// and every child holds PATH and HOME alone whatever the caller sets.
const childEnv = (home) => ({ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined });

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

// Git finds a working tree through any `.git` entry at or above a folder, so
// the walk needs no git and cannot run one.
function inWorkingTree(folder) {
  for (let at = folder; ; at = dirname(at)) {
    try {
      lstatSync(join(at, ".git"));
      return true;
    } catch {
      // No .git here.
    }
    if (dirname(at) === at) return false;
  }
}

function parseArgs(argv) {
  const [command, ...all] = argv;
  if (!Object.hasOwn(COMMANDS, command ?? "")) refuse("usage", "command");
  const end = all.indexOf("--");
  if ((command === "run") !== (end !== -1)) refuse("usage", "--");
  const rest = end === -1 ? all : all.slice(0, end);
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
    if (!Object.hasOwn(options, name)) refuse("usage", `--${name}`);
  }
  return { command, options, after: end === -1 ? [] : all.slice(end + 1) };
}

// Everything step 1 can refuse from the arguments alone, before any file is
// read or made. The digest becomes a folder name, so its form is checked here.
function checkUsage(command, options) {
  if (process.platform !== "linux") refuse("usage", "platform");
  if (!DIGEST.test(options["expected-sha256"])) refuse("usage", "--expected-sha256");
  for (const name of ["store", "consumer", "record"]) {
    if (options[name] !== undefined && !isAbsolute(options[name])) refuse("usage", `--${name}`);
  }
  if (command !== "run") return;
  if (!USES.includes(options.use)) refuse("usage", "--use");
  for (const name of ["verifier-commit", "consumer-commit"]) {
    if (!OBJECT_ID.test(options[name])) refuse("usage", `--${name}`);
  }
}

// The store as a real folder: a link at it or above it would let one name
// reach another folder.
function realStore(path, missing) {
  const store = resolve(path);
  let info;
  try {
    info = lstatSync(store);
  } catch {
    refuse(missing, "--store");
  }
  if (info.isSymbolicLink()) refuse("location-link", "--store");
  if (!info.isDirectory()) refuse(missing, "--store");
  let real;
  try {
    real = realpathSync(store);
  } catch {
    refuse(missing, "--store");
  }
  if (real !== store) refuse("location-link", "--store");
  return store;
}

function realLocation(store, digest) {
  const location = join(store, digest);
  let info;
  try {
    info = lstatSync(location);
  } catch {
    refuse("location-missing", location);
  }
  if (info.isSymbolicLink()) refuse("location-link", location);
  if (!info.isDirectory()) refuse("location-missing", location);
  return location;
}

function prepare(options) {
  const digest = options["expected-sha256"];
  const store = realStore(options.store, "usage");
  if (inWorkingTree(store)) refuse("usage", "--store");
  checkPrefixPermissions(store);
  const location = join(store, digest);
  try {
    mkdirSync(location, { mode: 0o700 });
  } catch (e) {
    refuse(e?.code === "EEXIST" ? "location-exists" : "usage", location);
  }
  // The folder this call made, by identity: a refusal removes it and nothing
  // that has taken its name since.
  const made = lstatSync(location);
  try {
    chmodSync(location, 0o700);
    return execute([
      "install",
      `--expected=${options.expected}`,
      `--expected-sha256=${digest}`,
      `--archive=${options.archive}`,
      `--prefix=${location}`,
    ]);
  } catch (e) {
    let now;
    try {
      now = lstatSync(location);
    } catch {
      now = null;
    }
    if (now?.isDirectory() && now.dev === made.dev && now.ino === made.ino) {
      rmSync(location, { recursive: true, force: true });
    }
    throw e;
  }
}

function discard(options) {
  const store = realStore(options.store, "location-missing");
  const location = realLocation(store, options["expected-sha256"]);
  rmSync(location, { recursive: true });
}

// The record file, opened once: every later write goes through this
// descriptor, emptied first, so a killed run leaves it empty or whole.
function openRecord(path) {
  let fd;
  try {
    const folder = realpathSync(dirname(path));
    if (inWorkingTree(folder)) throw new Error();
    fd = openSync(path, "wx", 0o600);
  } catch {
    refuse("usage", "--record");
  }
  return (value) => {
    const bytes = serialise(value);
    ftruncateSync(fd, 0);
    // A full disk or a file-size limit can write part of it without an error.
    if (writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) {
      throw new Error("record: short write");
    }
    fsyncSync(fd);
  };
}

// Git with the verifier's environment, a fresh empty HOME and every pathspec
// read literally; null on any failure. Replace refs are off: a ref in either
// repository could otherwise make one id read as another's content, and the
// environment, equal to the verifier's, cannot carry GIT_NO_REPLACE_OBJECTS.
function gitReader(home) {
  const gitPath = onPath("git");
  return (cwd, args) => {
    if (gitPath === null) return null;
    const run = spawnSync(
      gitPath,
      ["-c", "core.fsmonitor=false", "--no-replace-objects", "--literal-pathspecs", ...args],
      { cwd, env: childEnv(home), maxBuffer: 64 * 1024 * 1024 },
    );
    return run.status === 0 && !run.error ? run.stdout : null;
  };
}

// A partial clone fetches a missing object from its promisor remote on
// demand, and the git environment cannot carry a switch that stops it.
function canFetchLazily(git, cwd) {
  const config = git(cwd, ["config", "-z", "--list"]);
  if (config === null) return true;
  return config
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((item) => item.split("\n", 1)[0].toLowerCase())
    .some((key) => key === "extensions.partialclone" || /^remote\..*\.promisor$/s.test(key));
}

/** One tree entry at `commit:path`, as `{ mode, type, oid }`, or null. */
function entryAt(git, cwd, commit, path) {
  const out = git(cwd, ["ls-tree", "-z", "--full-tree", commit, "--", path]);
  if (out === null) return null;
  for (const item of out.toString("utf8").split("\0")) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(item);
    if (match && match[4] === path) return { mode: match[1], type: match[2], oid: match[3] };
  }
  return null;
}

const treeAt = (git, cwd, commit, path) => {
  const entry = entryAt(git, cwd, commit, path);
  return entry?.type === "tree" ? entry.oid : null;
};

// The Callers as `listWorkflowFiles` picks them, read from the commit.
function workflowFiles(git, cwd, commit, incompatible) {
  const folder = entryAt(git, cwd, commit, ".github/workflows");
  if (folder === null) return [];
  if (folder.type !== "tree") incompatible(".github/workflows");
  const out = git(cwd, ["ls-tree", "-z", folder.oid]);
  if (out === null) incompatible(".github/workflows");
  const files = [];
  for (const item of out.toString("utf8").split("\0").filter(Boolean)) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(item);
    if (!match) incompatible(".github/workflows");
    const [, mode, type, oid, name] = match;
    if (type !== "blob" || !WORKFLOW_MODES.includes(mode) || !/\.ya?ml$/.test(name)) continue;
    const text = git(cwd, ["cat-file", "blob", oid]);
    if (text === null) incompatible(`.github/workflows/${name}`);
    files.push({ path: `.github/workflows/${name}`, text: text.toString("utf8") });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function checkConsumer(git, { repository, tag, version, consumer, consumerCommit }) {
  const incompatible = (detail) => refuse("consumer-incompatible", detail);
  const here = dirname(SCRIPT);
  const top = git(consumer, ["rev-parse", "--show-toplevel"]);
  let same = false;
  try {
    same = top !== null && realpathSync(top.toString("utf8").trim()) === realpathSync(consumer);
  } catch {
    same = false;
  }
  if (!same || canFetchLazily(git, consumer)) incompatible("--consumer");
  if (canFetchLazily(git, here)) refuse("release-commit-missing", "checkout");

  const theirs = git(consumer, ["rev-parse", "--show-object-format"]);
  const ours = git(here, ["rev-parse", "--show-object-format"]);
  if (theirs === null) incompatible("--consumer");
  if (ours === null) refuse("release-commit-missing", "checkout");
  const format = repository.object_format;
  if (theirs.toString("utf8").trim() !== format) refuse("object-format-differs", "--consumer");
  if (ours.toString("utf8").trim() !== format) refuse("object-format-differs", "checkout");
  if (git(here, ["cat-file", "-e", `${repository.commit}^{commit}`]) === null) {
    refuse("release-commit-missing", repository.commit);
  }
  const tree = git(here, ["rev-parse", "--verify", "--quiet", `${repository.commit}^{tree}`]);
  if (tree === null || tree.toString("utf8").trim() !== repository.tree) {
    refuse("release-commit-missing", "repository.tree");
  }

  if (git(consumer, ["cat-file", "-e", `${consumerCommit}^{commit}`]) === null) {
    incompatible("--consumer-commit");
  }

  const manifest = git(here, ["cat-file", "blob", `${repository.commit}:kit-owned-paths.txt`]);
  if (manifest === null) incompatible("kit-owned-paths.txt");
  let entries;
  try {
    entries = parseKitOwnedManifest(manifest.toString("utf8"));
  } catch {
    incompatible("kit-owned-paths.txt");
  }
  for (const { source, destination } of entries) {
    const want = treeAt(git, here, repository.commit, source.slice(0, -1));
    const have = treeAt(git, consumer, consumerCommit, destination.slice(0, -1));
    if (want === null || have === null || want !== have) incompatible(destination);
  }

  const callers = [];
  for (const { path, text } of workflowFiles(git, consumer, consumerCommit, incompatible)) {
    if (cliPinsOf(text).some((v) => v !== version)) incompatible(path);
    const pins = findKitPins(text);
    if (pins.length > 0) callers.push({ path, pins });
  }
  if (callers.length === 0) return;
  const pinned = checkPins(callers);
  let pinnedVersion = null;
  try {
    pinnedVersion = pinned.tag === null ? null : versionForTag(pinned.tag);
  } catch {
    pinnedVersion = null;
  }
  if (pinned.result.status !== "pass" || pinned.tag !== tag || pinnedVersion !== version) {
    incompatible(".github/workflows");
  }
}

function withGit(fn) {
  let temp;
  try {
    temp = mkdtempSync(join(TEMP_ROOT, `bind-cli-package-${process.pid}-`));
  } catch {
    refuse("consumer-incompatible", "temporary folder");
  }
  try {
    const home = join(temp, "home");
    mkdirSync(home);
    return fn(gitReader(home));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// The second read of step 4: the verifier's own rules, then the same bytes
// once more for the two keys its result does not carry.
function expectedRelease(path, digest) {
  readExpected(path, digest);
  let bytes;
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_EXPECTED) throw new Error();
    bytes = readFileSync(path);
  } catch {
    refuse("expected-identity", "--expected");
  }
  if (sha256(bytes) !== digest) refuse("expected-identity", "--expected-sha256");
  const value = JSON.parse(bytes.toString("utf8"));
  return {
    tag: typeof value.tag === "string" ? value.tag : null,
    repository: value.repository ?? null,
  };
}

function start(file, args, cwd) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(process.execPath, [file, ...args], { cwd, env: process.env, stdio: "inherit" });
    } catch {
      done({ error: true });
      return;
    }
    child.once("error", () => done({ error: true }));
    child.once("exit", (status, signal) => done({ status, signal }));
  });
}

function say(e) {
  process.stderr.write(`${e.message}\n`);
}

async function runCommand(options, after) {
  if (process.env.NODE_OPTIONS !== undefined) refuse("environment", "NODE_OPTIONS");
  const write = openRecord(options.record);
  const digest = options["expected-sha256"];
  const record = {
    version: 1,
    use: options.use,
    outcome: "refused",
    before: null,
    after: null,
    consumer_commit: options["consumer-commit"],
    tag: null,
    status: null,
    signal: null,
  };
  const checkArgs = [
    "check",
    `--expected=${options.expected}`,
    `--expected-sha256=${digest}`,
    `--prefix=${join(resolve(options.store), digest)}`,
  ];

  let line;
  let file;
  try {
    const store = realStore(options.store, "location-missing");
    realLocation(store, digest);
    checkPrefixPermissions(store);

    try {
      line = execute(checkArgs);
    } catch (e) {
      if (e instanceof Refusal) throw e;
      refuse("check-error", "check");
    }
    const result = JSON.parse(line);
    record.before = result;

    const { tag, repository } = expectedRelease(options.expected, digest);
    record.tag = tag;
    if (result.verifier.commit === null) refuse("verifier-unknown", "verifier.commit");
    if (result.verifier.from_expected) refuse("self-verification", "verifier.commit");
    if (result.verifier.commit !== options["verifier-commit"]) {
      refuse("verifier-not-approved", "verifier.commit");
    }

    if (result.kind !== "release") refuse("kind-not-supported", result.kind);

    withGit((git) =>
      checkConsumer(git, {
        repository,
        tag,
        version: result.product.version,
        consumer: options.consumer,
        consumerCommit: options["consumer-commit"],
      }),
    );

    const command = result.commands.find((c) => c.name === "agent-kit");
    if (command === undefined) refuse("start-failed", "agent-kit");
    file = resolve(result.prefix, "bin", command.target);
    const under = relative(result.package_root, file);
    if (under === "" || under.startsWith(`..${sep}`) || isAbsolute(under)) {
      refuse("start-failed", "agent-kit");
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    write({ ...record, reason: e.reason });
    say(e);
    return 1;
  }

  // From here a signal meant for the CLI reaches it through its process group
  // or control group; `run` outlives it to write the record.
  for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => {});
  write({ ...record, outcome: "started" });
  const ended = await start(file, after, options.consumer);
  if (ended.error) {
    write({ ...record, reason: "start-failed" });
    say(new Refusal("start-failed", "agent-kit"));
    return 1;
  }
  const exit = { status: ended.status, signal: ended.signal };

  let second = null;
  try {
    second = execute(checkArgs);
  } catch {
    second = null;
  }
  if (second !== line) {
    write({
      ...record,
      ...exit,
      outcome: "changed-after-use",
      after: second === null ? null : JSON.parse(second),
    });
    process.stderr.write(
      "changed-after-use: the location differs from the check before the start\n",
    );
    return 1;
  }
  write({ ...record, ...exit, outcome: "ran", after: JSON.parse(second) });
  return exit.signal === null ? exit.status : 128 + constants.signals[exit.signal];
}

/**
 * Runs `prepare`, `run` or `discard`.
 * @param {string[]} argv
 * @returns {Promise<number>} the exit status
 */
export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
    checkUsage(parsed.command, parsed.options);
    if (parsed.command === "prepare") {
      process.stdout.write(`${prepare(parsed.options)}\n`);
      return 0;
    }
    if (parsed.command === "discard") {
      discard(parsed.options);
      return 0;
    }
    return await runCommand(parsed.options, parsed.after);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    say(e);
    return 1;
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === SCRIPT) {
  process.exitCode = await main(process.argv.slice(2));
}
