#!/usr/bin/env node
// Maintainer tooling: compares a release-prepared commit with the candidate it
// was prepared from, and a published release with the prepared one, and refuses
// any difference that nothing accounts for. It reads all of them as data,
// reaches no network, and never tags or publishes. The commands and the
// refusals are in docs/design/release-reconciliation.md.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { hasRepeatedKey } from "../cli/src/security/repeated-key.mjs";
import {
  Refusal as BuilderRefusal,
  compareArchive,
  filterDrivers,
  inventory,
  manifestProblem,
  serialise,
} from "./candidate-manifest.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const TOOL_SCRIPT = "scripts/reconcile-release.mjs";
// Every file of the repository that a run loads, but not the Python files,
// which are taken from Git's own objects.
const LOADED = [
  TOOL_SCRIPT,
  "scripts/release-explanation.schema.json",
  "scripts/release-preparation.schema.json",
  "scripts/release-publication.schema.json",
  "scripts/release-publication-record.schema.json",
  "scripts/cli-package-expected.schema.json",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "cli/src/harness/custom/schema.mjs",
  "cli/src/security/repeated-key.mjs",
];
const startedBytes = (path) => {
  try {
    // A copy under another name is refused later, so it must still be read here.
    return readFileSync(path === TOOL_SCRIPT ? SCRIPT : join(dirname(dirname(SCRIPT)), path));
  } catch {
    // Refused with the other differences from the tool's commit.
    return null;
  }
};
// Their bytes as the run starts: the checkout can move before it ends.
const STARTED = new Map(LOADED.map((path) => [path, startedBytes(path)]));
// Parsed only where it is used, which is after the bytes were compared: a
// damaged one would otherwise end the run in Node's own words.
const schemaOf = (path) => JSON.parse(STARTED.get(path).toString("utf8"));
const EXPLANATION = "scripts/release-explanation.schema.json";
const PREPARATION = "scripts/release-preparation.schema.json";
const PUBLICATION = "scripts/release-publication.schema.json";
const RECORD = "scripts/release-publication-record.schema.json";
const EXPECTED = "scripts/cli-package-expected.schema.json";

const MAX_JSON = 32 * 1024 * 1024;
const MAX_ARCHIVE = 64 * 1024 * 1024;
const MAX_LINE = 1024 * 1024;
const MAX_GH = 256 * 1024 * 1024;
const PYTHON_TIMEOUT = 5 * 60 * 1000;
const GH_TIMEOUT = 2 * 60 * 1000;

const RELEASE_SCRIPTS = ["scripts/release.py", "scripts/verify_release_snapshot.py"];
const ANSWER_SCRIPT = "scripts/prepare_result.py";
const MAIN = "refs/remotes/origin/main";
const CHANGELOG = "CHANGELOG.md";
const README = "README.md";
const PREPARATION_FILE = "preparation.json";
const EXPECTED_FILE = "expected.json";
const PUBLICATION_FILE = "publication.json";
const RECORD_FILE = "publication-record.json";
const CLASSES = ["transformation", "release-text", "explained"];
// How much of a file `git grep -I` looks at to call it binary.
const BINARY_PROBE = 8000;

// The files each command reads, with the most each may hold.
const FILES = {
  prepared: {
    "candidate-manifest": MAX_JSON,
    "prepared-manifest": MAX_JSON,
    archive: MAX_ARCHIVE,
    explained: MAX_JSON,
  },
  published: {
    preparation: MAX_JSON,
    "prepared-manifest": MAX_JSON,
    "prepared-archive": MAX_ARCHIVE,
    "published-archive": MAX_ARCHIVE,
    registry: MAX_JSON,
    attestations: MAX_JSON,
    "trusted-root": MAX_JSON,
  },
  record: {
    publication: MAX_JSON,
    expected: MAX_JSON,
    "install-line": MAX_LINE,
    "check-line": MAX_LINE,
  },
};
// Nobody has a digest of these from elsewhere, so none is asked for.
const WITHOUT_DIGEST = [
  "published-archive",
  "registry",
  "attestations",
  "trusted-root",
  "install-line",
  "check-line",
];
const fileOptions = (command) =>
  Object.keys(FILES[command]).flatMap((name) =>
    WITHOUT_DIGEST.includes(name) ? [name] : [name, `${name}-sha256`],
  );
const COMMANDS = {
  prepared: ["repo", "tag", "from", ...fileOptions("prepared"), "out"],
  published: ["repo", "gh", ...fileOptions("published"), "digest-reason", "out"],
  record: [...fileOptions("record"), "qualification-sha256", "out"],
};
const OPTIONAL = {
  prepared: ["explained", "explained-sha256"],
  published: ["digest-reason"],
  record: [],
};

const PYTHON_OPTIONS = ["-I", "-S", "-B", "-X", "utf8"];
const PYTHON_FLOOR = "import sys; sys.exit(sys.version_info < (3, 10))";

const REPOSITORY = "mnaimfaizy/agent-kit";
const WORKFLOW = `${REPOSITORY}/.github/workflows/publish-cli.yml`;
const PROVENANCE = "https://slsa.dev/provenance/v1";
const RUN_URL =
  /^https:\/\/github\.com\/mnaimfaizy\/agent-kit\/actions\/runs\/[1-9]\d*\/attempts\/[1-9]\d*$/;
// Before this version gh took the signer workflow as a prefix and ignored the
// case of the source ref.
const GH_FLOOR = [2, 102, 0];

const ghArguments = (tag, commit) => [
  "attestation",
  "verify",
  "package.tgz",
  "--bundle",
  "bundle.json",
  "--custom-trusted-root",
  "trusted_root.jsonl",
  "--hostname",
  "github.com",
  "--repo",
  REPOSITORY,
  "--digest-alg",
  "sha512",
  "--predicate-type",
  PROVENANCE,
  "--signer-workflow",
  WORKFLOW,
  "--source-ref",
  `refs/tags/${tag}`,
  "--source-digest",
  commit,
  "--deny-self-hosted-runners",
  "--format",
  "json",
];

// Without the second pair gh sends usage data and looks for a new version.
const ghEnvironment = (folder) => ({
  HOME: join(folder, "home"),
  GH_CONFIG_DIR: join(folder, "config"),
  GH_TELEMETRY: "0",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_PROMPT_DISABLED: "1",
  NO_COLOR: "1",
  NODE_V8_COVERAGE: undefined,
});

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
const sha512 = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const same = (a, b) => serialise(a).equals(serialise(b));
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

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

function git(cwd, args, input) {
  if (GIT === null) return { status: null, stdout: Buffer.alloc(0), quiet: false };
  const run = spawnSync(GIT, ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args], {
    cwd,
    env: GIT_ENV,
    input,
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
    if (Object.hasOwn(options, name)) continue;
    const pair = name.endsWith("-sha256") ? name.slice(0, -"-sha256".length) : `${name}-sha256`;
    if (!OPTIONAL[command].includes(name) || Object.hasOwn(options, pair)) {
      refuse("usage", `--${name}`);
    }
  }
  return { command, options };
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

function checkTags(options) {
  // Both are printed as part of one line.
  for (const name of ["tag", "from"]) {
    if (!/^[\x21-\x7e]+$/.test(options[name])) refuse("usage", `--${name}`);
  }
  if (options.from === options.tag) refuse("usage", "--from");
}

function checkPublishedOptions({ gh: given, "digest-reason": reason }) {
  let gh = null;
  try {
    // Hashed and started by this one path, so a link cannot move in between.
    const real = realpathSync(given);
    const info = statSync(real);
    if (isAbsolute(given) && info.isFile() && (info.mode & 0o111) !== 0) gh = real;
  } catch {
    // Reported as the option below.
  }
  if (gh === null) refuse("usage", "--gh");
  // The record writes `none` where there is no reason.
  if (reason === "none") refuse("usage", "--digest-reason");
  if (reason !== undefined && !/^(?=.*\S)[^\p{C}\p{Zl}\p{Zp}]{1,1000}$/u.test(reason)) {
    refuse("usage", "--digest-reason");
  }
  return { gh };
}

function checkRecordOptions(options) {
  if (!/^[0-9a-f]{64}$/.test(options["qualification-sha256"])) {
    refuse("usage", "--qualification-sha256");
  }
}

function checkGit() {
  const version = /^git version (\d+)\.(\d+)/.exec(gitText("/", ["--version"]) ?? "");
  if (!version || +version[1] < 2 || (+version[1] === 2 && +version[2] < 41)) {
    refuse("usage", "git");
  }
}

function checkPython() {
  if (PYTHON === null) refuse("usage", "python3");
  const python = spawnSync(PYTHON, [...PYTHON_OPTIONS, "-c", PYTHON_FLOOR], {
    cwd: "/",
    env: PYTHON_ENV,
    timeout: PYTHON_TIMEOUT,
    stdio: "ignore",
  });
  if (python.status !== 0) refuse("usage", "python3");
}

const CHECK_OPTIONS = {
  prepared: checkTags,
  published: checkPublishedOptions,
  record: checkRecordOptions,
};

function checkUsage(command, options) {
  if (process.platform !== "linux") refuse("usage", "platform");
  const found = CHECK_OPTIONS[command](options);
  checkGit();
  if (command === "prepared") checkPython();
  const repo = options.repo === undefined ? null : checkRepository(options.repo);
  const out = realFolder(options.out);
  const own = topOf(dirname(SCRIPT));
  if (
    out === null ||
    readdirSync(out).length !== 0 ||
    [repo, own].some((top) => top !== null && inside(out, top))
  ) {
    refuse("usage", "--out");
  }
  return { ...found, repo, own, out };
}

/** A regular file's blob in one commit, or null. */
function blobAt(repo, commit, path) {
  const text = gitText(repo, ["ls-tree", "-z", "--full-tree", commit, "--", path]);
  const match = /^100(?:644|755) blob ([0-9a-f]+)\t([^\0]*)\0$/.exec(text ?? "");
  return match && match[2] === path ? match[1] : null;
}

function toolRevision(top) {
  if (top === null) refuse("tool-unclean", "checkout");
  // A copy in an ignored folder leaves the checkout around it clean.
  if (SCRIPT !== join(top, TOOL_SCRIPT)) refuse("tool-unclean", TOOL_SCRIPT);
  const config = configEntries(top) ?? refuse("tool-unclean", "configuration");
  if (config.some(isPartial)) refuse("tool-unclean", "partial clone");
  const drivers = filterDrivers(config);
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
  // `git status` takes a file with either flag as unchanged without looking.
  const listed = git(top, ["ls-files", "-v", "-z"]);
  if (listed.status !== 0) refuse("tool-unclean", "index");
  const hidden = listed.stdout
    .toString("utf8")
    .split("\0")
    .find((record) => /^[a-zS] /.test(record));
  if (hidden !== undefined) refuse("tool-unclean", hidden.slice(2));
  const commit = gitText(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (commit === null) refuse("tool-unclean", "HEAD");
  // An ignored file, an attribute or a restored time can hide a difference from
  // status, so the loaded files are compared byte for byte.
  for (const [path, bytes] of STARTED) {
    const held = git(top, ["cat-file", "blob", `${commit}:${path}`]);
    if (bytes === null || held.status !== 0 || !held.stdout.equals(bytes)) {
      refuse("tool-unclean", path);
    }
  }
  const blobs = new Map();
  for (const path of [ANSWER_SCRIPT, ...RELEASE_SCRIPTS]) {
    blobs.set(path, blobAt(top, commit, path) ?? refuse("tool-unclean", path));
  }
  return { top, commit, blobs };
}

function inTemporaryFolder(use) {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), "reconcile-release-"));
  try {
    return use(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// The three files come from Git and run in a folder of their own: a checkout
// that is clean for Git can still hold ignored compiled code beside them.
function askPython(tool, question) {
  return inTemporaryFolder((temp) => {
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
  });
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
function readGiven(command, options) {
  const given = {};
  for (const [name, limit] of Object.entries(FILES[command])) {
    if (options[name] === undefined) continue;
    let bytes = null;
    try {
      bytes = readBounded(options[name], limit);
    } catch {
      // Reported as the option below.
    }
    const digest = options[`${name}-sha256`];
    let problem = null;
    if (bytes === null) problem = `--${name}`;
    else if (digest !== undefined && sha256(bytes) !== digest) problem = `--${name}-sha256`;
    given[name] = { bytes, problem };
  }
  return given;
}

/** The JSON object of one given file in canonical bytes, by its own check. */
function parseOwn(reason, name, given, problemOf) {
  if (given.problem !== null) refuse(reason, given.problem);
  const invalid = (what) => refuse(reason, `--${name}: ${what}`);
  let value;
  try {
    value = JSON.parse(utf8.decode(given.bytes));
  } catch {
    invalid("JSON");
  }
  if (!isObject(value)) invalid("JSON");
  const problem = problemOf(value);
  if (problem !== null) invalid(problem);
  if (!serialise(value).equals(given.bytes)) invalid("canonical bytes");
  return value;
}

const schemaProblem = (schema) => (value) => problems(schema, value)[0] ?? null;

function checkInGit(reason, repo, name, manifest) {
  const { object_format: format, commit, tree } = manifest.subject.repository;
  const differs = (key) => refuse(reason, `--${name}: manifest.subject.repository.${key}`);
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

function checkStart(repo, tool, options, facts, given) {
  const names = ["candidate-manifest", "prepared-manifest"];
  const manifests = names.map((name) =>
    parseOwn("manifest-invalid", name, given[name], manifestProblem),
  );
  const commits = manifests.map((m) => m.subject.repository.commit);
  for (const [i, commit] of commits.entries()) {
    if (commit === tool.commit) refuse("self-verification", `--${names[i]}`);
  }
  for (const [i, manifest] of manifests.entries()) {
    checkInGit("manifest-invalid", repo, names[i], manifest);
  }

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

  if (!facts.release_line.tag) refuse("version-mismatch", "--tag");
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

const optionOf = (which) => `--${which}-manifest`;

function readExplained(given) {
  if (given === undefined) return [];
  const invalid = (detail) => refuse("explanation-invalid", detail);
  if (given.problem !== null) invalid(given.problem);
  const schema = schemaOf(EXPLANATION);
  let explained;
  let problem;
  try {
    const text = utf8.decode(given.bytes);
    explained = JSON.parse(text);
    problem = hasRepeatedKey(text) ? "a repeated key" : problems(schema, explained)[0];
  } catch {
    invalid("JSON");
  }
  if (problem !== undefined) invalid(problem);
  const seen = new Set();
  for (const { path } of explained.entries) {
    if (seen.has(path)) invalid(path);
    seen.add(path);
  }
  return explained.entries;
}

// Keys hold a path's bytes one by one, so that two paths which are not UTF-8
// never become one, and so that keys sort in byte order.
const keyOf = (path) => Buffer.from(path, "utf8").toString("latin1");
const bytesOf = (key) => Buffer.from(key, "latin1");
const pathOf = (key) => {
  try {
    return utf8.decode(bytesOf(key));
  } catch {
    return null;
  }
};

function readTree(repo, which, { commit, tree }) {
  const run = git(repo, ["ls-tree", "-r", "-t", "-z", "--full-tree", commit]);
  if (run.status !== 0) refuse("subject-delta", `${optionOf(which)}: missing-object: tree`);
  const files = new Map();
  const folders = new Map([["", tree]]);
  for (const record of run.stdout.toString("latin1").split("\0").slice(0, -1)) {
    const [, mode, type, blob, key] = /^(\d{6}) (\w+) ([0-9a-f]+)\t([^]*)$/.exec(record);
    // Two entries of one name would hide one of them from the comparison.
    if (files.has(key) || folders.has(key)) throw new Error("a repeated path");
    if (type === "tree") folders.set(key, blob);
    else files.set(key, { mode, blob });
  }
  return { files, folders };
}

const isRegular = (side) => side !== null && /^100(?:644|755)$/.test(side.mode);

/** Each blob's bytes by object id; one that is missing is left out. */
function readBlobs(repo, ids) {
  const blobs = new Map();
  const run = git(repo, ["cat-file", "--batch"], [...new Set(ids)].map((id) => `${id}\n`).join(""));
  if (run.status !== 0) throw new Error("git cat-file");
  for (let at = 0; at < run.stdout.length;) {
    const end = run.stdout.indexOf(0x0a, at);
    const header = run.stdout.subarray(at, end).toString("latin1").split(" ");
    at = end + 1;
    if (header[1] === "missing") continue;
    const size = Number(header[2]);
    if (header[1] !== "blob" || !Number.isSafeInteger(size)) throw new Error("git cat-file");
    blobs.set(header[0], run.stdout.subarray(at, at + size));
    at += size + 1;
  }
  return blobs;
}

function takeInventory(repo, repository) {
  try {
    return { subject: inventory(repo, repository).subject, refusal: null };
  } catch (e) {
    if (!(e instanceof BuilderRefusal)) throw e;
    return { subject: null, refusal: e };
  }
}

function checkPackage(sides) {
  const { candidate, prepared } = sides;
  const subjects = [candidate, prepared].map((side) => side.built.subject ?? side.manifest.subject);
  for (const { path } of subjects[0].archive_expected) {
    const file = `cli/${path.slice("package/".length)}`;
    const key = keyOf(file);
    const was = candidate.tree.files.get(key);
    const now = prepared.tree.files.get(key);
    const moved = now === undefined ? prepared.tree.folders.has(key) : now.mode !== was?.mode;
    if (was !== undefined && moved) refuse("package-delta", file);
  }
  const { refusal } = prepared.built;
  if (refusal?.reason === "package-rule") refuse("package-delta", refusal.detail);
  // A file can enter the archive that the candidate had, but did not pack.
  for (const { path } of subjects[1].archive_expected) {
    const file = `cli/${path.slice("package/".length)}`;
    const key = keyOf(file);
    const was = candidate.tree.files.get(key);
    const now = prepared.tree.files.get(key);
    // Only a given manifest that is wrong lists a path the commit does not have.
    if (now === undefined) continue;
    const moved = was === undefined ? candidate.tree.folders.has(key) : now.mode !== was.mode;
    if (moved) refuse("package-delta", file);
    for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
      const folder = file.slice(0, at);
      if (candidate.tree.files.has(keyOf(folder))) refuse("package-delta", folder);
    }
  }
  const owned = subjects
    .flatMap((subject) => subject.kit_owned_paths.entries)
    .flatMap((entry) => [entry.source, entry.destination ?? entry.source]);
  for (const { path } of subjects[1].archive_expected) {
    const inside = `${path.slice("package/".length)}/`;
    if (owned.some((folder) => inside.startsWith(folder))) refuse("package-delta", path);
  }
}

// Cut where `move_unreleased` of scripts/release.py cuts: at each line that
// starts with `## [`.
function cutChangelog(bytes) {
  const text = bytes.toString("latin1");
  const starts = [...text.matchAll(/(?<![^\n])## \[/g)].map((match) => match.index);
  const heading = starts.find((at) => text.startsWith("## [Unreleased]", at));
  const end = heading === undefined ? -1 : text.indexOf("\n", heading);
  if (end < 0) return null;
  const next = starts.filter((at) => at > heading);
  return {
    head: text.slice(0, end + 1),
    unreleased: text.slice(end + 1, next[0]),
    section: next.length === 0 ? "" : text.slice(next[0], next[1]),
    after: next.length < 2 ? "" : text.slice(next[1]),
    older: next.length === 0 ? "" : text.slice(next[0]),
    has: (title) => starts.some((at) => text.startsWith(title, at)),
  };
}

function checkReleaseTexts(sides, tag, facts, readBlob) {
  const bad = (path, what) => refuse("release-text", `${path}: ${what}`);
  const [was, now] = [sides.candidate, sides.prepared].map(
    (side) => (path) => side.tree.files.get(keyOf(path)) ?? null,
  );
  const textOf = (path) => {
    const side = now(path);
    const old = was(path);
    if (!isRegular(side)) bad(path, "no regular file");
    if (side.mode !== (old?.mode ?? "100644")) bad(path, "mode");
    return readBlob(side) ?? bad(path, "missing object");
  };

  const next = cutChangelog(textOf(CHANGELOG));
  const old = isRegular(was(CHANGELOG)) ? readBlob(was(CHANGELOG)) : undefined;
  const before = old === undefined ? null : cutChangelog(old);
  const title = `## [${tag.slice(1)}]`;
  if (before === null || before.has(title)) bad(CHANGELOG, "the candidate's own");
  if (next === null || next.head !== before.head) bad(CHANGELOG, "before the new section");
  if (!/^\n*$/.test(next.unreleased)) bad(CHANGELOG, "[Unreleased]");
  if (!next.section.startsWith(title)) bad(CHANGELOG, "the new section");
  if (next.after !== before.older) bad(CHANGELOG, "after the new section");

  const notes = `release-notes/${tag}.md`;
  const present = [was, now].some((at) => at(notes) !== null);
  if (present || facts.notes_required) {
    if (textOf(notes).includes(facts.notes_marker)) bad(notes, facts.notes_marker);
  }
  return new Set([CHANGELOG, ...(present ? [notes] : [])].map(keyOf));
}

/** What Prepare makes of the candidate's files, by key, where it changes one. */
function prepareResult(tool, tree, options, readBlob) {
  const version = options.from.slice(1);
  const files = [];
  for (const [key, side] of tree.files) {
    const path = pathOf(key);
    const bytes = isRegular(side) && path !== null ? readBlob(side) : undefined;
    if (bytes === undefined) continue;
    const pins = bytes.includes(version) && !bytes.subarray(0, BINARY_PROBE).includes(0);
    const statusLine = path === README;
    if (pins || statusLine) {
      files.push({ path, bytes: bytes.toString("base64"), pins, status_line: statusLine });
    }
  }
  const { changed } = askPython(tool, { from: options.from, tag: options.tag, files });
  return new Map(
    Object.entries(changed).map(([path, bytes]) => [keyOf(path), Buffer.from(bytes, "base64")]),
  );
}

function classify(sides, made, texts, explained, readBlob) {
  const [was, now] = [sides.candidate.tree.files, sides.prepared.tree.files];
  const entries = new Map(explained.map((entry) => [keyOf(entry.path), entry]));
  const used = new Set();
  const paths = [];
  for (const key of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const old = was.get(key) ?? null;
    const next = now.get(key) ?? null;
    if (same(old, next) && !made.has(key) && !texts.has(key)) continue;
    const path = pathOf(key);
    const entry = entries.get(key);
    const item = { path, old, new: next };
    if (made.has(key) && next?.mode === old.mode && readBlob(next)?.equals(made.get(key))) {
      paths.push({ ...item, class: "transformation" });
    } else if (texts.has(key)) {
      paths.push({ ...item, class: "release-text", read: "by a person" });
    } else if (entry !== undefined && same(entry.old, old) && same(entry.new, next)) {
      used.add(entry);
      paths.push({ ...item, class: "explained" });
    } else {
      refuse("unexplained", path ?? bytesOf(key).toString("utf8"));
    }
  }
  const unused = explained.find((entry) => !used.has(entry));
  if (unused !== undefined) refuse("explanation-unused", unused.path);
  return paths;
}

/** Every folder above one of these paths, the root as the empty key. */
function foldersAbove(keys) {
  const found = new Set();
  for (const key of keys) {
    for (let at = key; at !== "";) {
      at = at.slice(0, Math.max(at.lastIndexOf("/"), 0));
      if (found.has(at)) break;
      found.add(at);
    }
  }
  return found;
}

// Git can record a folder that holds nothing. It is no path of the list, and
// yet it changes the object id of every folder above it.
function checkFolders(sides, paths) {
  const [was, now] = [sides.candidate.tree.folders, sides.prepared.tree.folders];
  const changed = paths.filter((item) => !same(item.old, item.new));
  const accounted = foldersAbove(changed.map((item) => keyOf(item.path)));
  // Git removes a folder with its last file, so one that stays was put there.
  const filled = foldersAbove(sides.prepared.tree.files.keys());
  const emptied = (key) => now.has(key) && !filled.has(key);
  const left = [...new Set([...was.keys(), ...now.keys()])]
    .filter((key) => was.get(key) !== now.get(key) && (!accounted.has(key) || emptied(key)))
    .sort();
  // The last has none of the others below it, so it is where the difference is.
  const key = left.at(-1);
  if (key !== undefined) {
    refuse("subject-delta", key === "" ? "the root folder" : bytesOf(key).toString("utf8"));
  }
}

function firstDifference(a, b, path) {
  const [left, right] = [a, b].map((v) => (typeof v === "object" && v !== null ? v : null));
  if (left === null || right === null || Array.isArray(a) !== Array.isArray(b)) {
    return a === b ? null : path;
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of Array.isArray(a) ? keys : keys.sort()) {
    const at = Array.isArray(a) ? `${path}[${key}]` : `${path}.${key}`;
    const found = firstDifference(a[key], b[key], at);
    if (found !== null) return found;
  }
  return null;
}

function checkSubjects(sides) {
  for (const [which, { built, manifest }] of Object.entries(sides)) {
    const { subject, refusal } = built;
    if (refusal !== null) {
      refuse("subject-delta", `${optionOf(which)}: ${refusal.reason}: ${refusal.detail}`);
    }
    const key = firstDifference(manifest.subject, subject, "manifest.subject");
    if (key !== null) refuse("subject-delta", `${optionOf(which)}: ${key}`);
  }
}

function checkArchive(given, { subject, build }) {
  if (given.problem !== null) refuse("archive-mismatch", given.problem);
  const { bytes } = given;
  const found = { size: bytes.length, sha256: sha256(bytes), sha512: sha512(bytes) };
  for (const [key, value] of Object.entries(found)) {
    if (build.archive[key] !== value) {
      refuse("archive-mismatch", `--prepared-manifest: manifest.build.archive.${key}`);
    }
  }
  let modes;
  try {
    modes = compareArchive(bytes, subject.archive_expected, subject.archive_transformations);
  } catch (e) {
    if (!(e instanceof BuilderRefusal)) throw e;
    refuse("archive-mismatch", e.detail);
  }
  if (!same(modes, build.archive.modes)) {
    refuse("archive-mismatch", "--prepared-manifest: manifest.build.archive.modes");
  }
  return { sha256: found.sha256, sha512: found.sha512 };
}

function compare(repo, tool, options, facts, given, manifests) {
  const explained = readExplained(given.explained);
  const sides = Object.fromEntries(
    Object.entries(manifests).map(([which, manifest]) => {
      const { repository } = manifest.subject;
      const built = takeInventory(repo, repository);
      return [which, { manifest, built, tree: readTree(repo, which, repository) }];
    }),
  );
  checkPackage(sides);

  const regular = Object.values(sides)
    .flatMap(({ tree }) => [...tree.files.values()])
    .filter(isRegular);
  const blobs = readBlobs(
    repo,
    regular.map((side) => side.blob),
  );
  const readBlob = (side) => blobs.get(side.blob);
  const texts = checkReleaseTexts(sides, options.tag, facts, readBlob);
  const made = prepareResult(tool, sides.candidate.tree, options, readBlob);
  const paths = classify(sides, made, texts, explained, readBlob);
  checkFolders(sides, paths);
  checkSubjects(sides);
  return { paths, archive: checkArchive(given.archive, manifests.prepared) };
}

/** Writes every file or none, and returns the line that names each. */
function writeOut(out, files) {
  const written = [];
  try {
    for (const [name, bytes] of files) {
      const target = join(out, name);
      const file = openSync(target, "wx", 0o644);
      written.push(target);
      try {
        writeFileSync(file, bytes);
      } finally {
        closeSync(file);
      }
    }
  } catch (e) {
    for (const target of written) rmSync(target, { force: true });
    throw e;
  }
  return files.map(([name, bytes]) => `${name} sha256: ${sha256(bytes)}`);
}

/** The canonical bytes of a result, which must keep its own schema. */
function resultBytes(schema, value) {
  if (problems(schema, value).length > 0) throw new Error("the result's own schema");
  return serialise(value);
}

function runPrepared(options, { repo, out }, tool) {
  const facts = askPython(tool, { from: options.from, tag: options.tag, files: [] });
  if (!facts.release_line.from) refuse("usage", "--from");
  const given = readGiven("prepared", options);
  const manifests = checkStart(repo, tool, options, facts, given);
  const { paths, archive } = compare(repo, tool, options, facts, given, manifests);

  const describe = (which) => {
    const { commit, tree } = manifests[which].subject.repository;
    return { commit, tree, manifest_sha256: options[`${which}-manifest-sha256`] };
  };
  const preparation = {
    version: 1,
    tool: { commit: tool.commit },
    from: options.from,
    tag: options.tag,
    candidate: describe("candidate"),
    prepared: describe("prepared"),
    explained_sha256: options["explained-sha256"] ?? "none",
    archive,
    paths,
  };
  const written = writeOut(out, [
    [PREPARATION_FILE, resultBytes(schemaOf(PREPARATION), preparation)],
  ]);
  const lines = [
    `${MAIN}: ${preparation.prepared.commit}`,
    `refs/tags/${options.tag}: none`,
    ...CLASSES.map((name) => `${name}: ${paths.filter((path) => path.class === name).length}`),
    ...written,
  ];
  if (`v${manifests.candidate.subject.product.version}` === options.tag) {
    lines.push(`--from not checked: the candidate's version is already ${options.tag}`);
  }
  return lines;
}

function checkPreparation(tool, given) {
  const check = schemaProblem(schemaOf(PREPARATION));
  const preparation = parseOwn("preparation-invalid", "preparation", given, check);
  for (const which of ["candidate", "prepared"]) {
    if (preparation[which].commit === tool.commit) {
      refuse("self-verification", `--preparation: ${which}.commit`);
    }
  }
  return preparation;
}

function checkPrepared(repo, preparation, given) {
  const invalid = (detail) => refuse("preparation-invalid", detail);
  const { prepared, archive, tag } = preparation;
  const file = given["prepared-manifest"];
  if (file.problem !== null) invalid(file.problem);
  if (sha256(file.bytes) !== prepared.manifest_sha256) {
    invalid("--preparation: prepared.manifest_sha256");
  }
  const manifest = parseOwn("preparation-invalid", "prepared-manifest", file, manifestProblem);
  const { subject } = manifest;
  for (const key of ["commit", "tree"]) {
    if (subject.repository[key] !== prepared[key]) invalid(`--preparation: prepared.${key}`);
  }
  checkInGit("preparation-invalid", repo, "prepared-manifest", manifest);
  if (`v${subject.product.version}` !== tag) {
    invalid("--prepared-manifest: manifest.subject.product.version");
  }

  const { bytes, problem } = given["prepared-archive"];
  if (problem !== null) invalid(problem);
  if (sha256(bytes) !== archive.sha256) invalid("--preparation: archive.sha256");
  if (sha512(bytes) !== archive.sha512) invalid("--preparation: archive.sha512");
  try {
    compareArchive(bytes, subject.archive_expected, subject.archive_transformations);
  } catch (e) {
    if (!(e instanceof BuilderRefusal)) throw e;
    invalid(`--prepared-archive: ${e.detail}`);
  }
  return manifest;
}

/** The object id of the annotated tag, which must name `commit` and itself. */
function checkTag(repo, tag, commit) {
  const ref = `refs/tags/${tag}`;
  const differs = (detail) => refuse("tag-mismatch", detail);
  const id = readRef(repo, ref);
  if (id === null || id === "unreadable") differs(ref);
  // Asked for a tag, git never follows one to what it points at.
  const read = git(repo, ["cat-file", "tag", id]);
  const held = /^object ([0-9a-f]+)\ntype (\w+)\ntag ([^\n]+)\n/.exec(read.stdout.toString("utf8"));
  if (read.status !== 0 || held === null) differs(`${ref}: no annotated tag`);
  const [, object, type, name] = held;
  if (type !== "commit") differs(`${ref}: type`);
  if (object !== commit) differs(`${ref}: object`);
  if (name !== tag) differs(`${ref}: tag`);
  return id;
}

/** JSON text that somebody else wrote, in any form but with each key once. */
function parseText(invalid, bytes) {
  let value;
  let repeated;
  try {
    const text = utf8.decode(bytes);
    value = JSON.parse(text);
    repeated = hasRepeatedKey(text);
  } catch {
    invalid("JSON");
  }
  if (repeated) invalid("a repeated key");
  return value;
}

function parseFetched(reason, name, given) {
  if (given.problem !== null) refuse(reason, given.problem);
  const invalid = (what) => refuse(reason, `--${name}: ${what}`);
  const value = parseText(invalid, given.bytes);
  if (!isObject(value)) invalid("JSON");
  return value;
}

function checkRegistry({ product }, given) {
  const differs = (detail) => refuse("registry-mismatch", detail);
  const answer = parseFetched("registry-mismatch", "registry", given.registry);
  for (const key of ["name", "version"]) {
    if (answer[key] !== product[key]) differs(`--registry: ${key}`);
  }
  const { bytes, problem } = given["published-archive"];
  if (problem !== null) differs(problem);
  if (!isObject(answer.dist) || answer.dist.integrity !== sha512(bytes)) {
    differs("--registry: dist.integrity");
  }
}

const unverified = (detail) => refuse("provenance-unverified", detail);

// The label beside a bundle proves nothing: gh checks the type that is signed.
function chooseBundle(given) {
  const { attestations } = parseFetched("provenance-unverified", "attestations", given);
  if (!Array.isArray(attestations)) unverified("--attestations: attestations");
  const chosen = attestations.filter((e) => isObject(e) && e.predicateType === PROVENANCE);
  if (chosen.length !== 1) unverified("--attestations: predicateType");
  if (!isObject(chosen[0].bundle)) unverified("--attestations: bundle");
  return Buffer.from(JSON.stringify(chosen[0].bundle), "utf8");
}

/** What gh prints when it exits 0 within its limits, else null. */
function startGh(program, folder, args) {
  const run = spawnSync(program, args, {
    cwd: folder,
    env: ghEnvironment(folder),
    timeout: GH_TIMEOUT,
    killSignal: "SIGKILL",
    maxBuffer: MAX_JSON,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return run.status === 0 && !run.error ? run.stdout : null;
}

function readGhVersion(program, folder) {
  const said = startGh(program, folder, ["--version"])?.toString("utf8") ?? "";
  const match = /^gh version (\d{1,9})\.(\d{1,9})\.(\d{1,9})(?=[ \n])/.exec(said);
  if (match === null) unverified("--gh: version");
  const found = match.slice(1).map(Number);
  const at = found.findIndex((part, i) => part !== GH_FLOOR[i]);
  if (at >= 0 && found[at] < GH_FLOOR[at]) unverified("--gh: version");
  return found.join(".");
}

const valueAt = (value, path) =>
  path
    .split(".")
    .reduce((v, key) => (isObject(v) && Object.hasOwn(v, key) ? v[key] : undefined), value);

/** The run's URL from what gh verified; `attestation` beside it is never read. */
function checkAnswer(stdout, tag, commit, archive) {
  const answer = parseText((what) => unverified(`--gh: ${what}`), stdout);
  if (!Array.isArray(answer) || answer.length !== 1) unverified("--gh: one entry");
  const differs = (key) => unverified(`--gh: verificationResult.${key}`);
  const read = (key) => valueAt(answer[0], `verificationResult.${key}`);
  const ref = `refs/tags/${tag}`;
  for (const [key, want] of Object.entries({
    "signature.certificate.subjectAlternativeName": `https://github.com/${WORKFLOW}@${ref}`,
    "signature.certificate.issuer": "https://token.actions.githubusercontent.com",
    "signature.certificate.sourceRepositoryURI": `https://github.com/${REPOSITORY}`,
    "signature.certificate.sourceRepositoryRef": ref,
    "signature.certificate.sourceRepositoryDigest": commit,
    "signature.certificate.runnerEnvironment": "github-hosted",
    "statement.predicateType": PROVENANCE,
  })) {
    if (read(key) !== want) differs(key);
  }
  const subject = read("statement.subject");
  if (!Array.isArray(subject) || subject.length !== 1) differs("statement.subject");
  const digest = createHash("sha512").update(archive).digest("hex");
  if (valueAt(subject[0], "digest.sha512") !== digest) {
    differs("statement.subject[0].digest.sha512");
  }
  const url = read("signature.certificate.runInvocationURI");
  if (typeof url !== "string" || !RUN_URL.test(url)) {
    differs("signature.certificate.runInvocationURI");
  }
  return url;
}

function checkProvenance(program, { tag, prepared }, given) {
  const bundle = chooseBundle(given.attestations);
  const root = given["trusted-root"];
  if (root.problem !== null) unverified(root.problem);
  // gh skips a last line that has no line break.
  if (root.bytes.at(-1) !== 0x0a) unverified("--trusted-root: the last line break");
  let own = null;
  try {
    own = readBounded(program, MAX_GH);
  } catch {
    // Reported as the option below.
  }
  if (own === null) unverified("--gh");
  const archive = given["published-archive"].bytes;
  return inTemporaryFolder((temp) => {
    for (const [name, bytes] of [
      ["package.tgz", archive],
      ["bundle.json", bundle],
      ["trusted_root.jsonl", root.bytes],
    ]) {
      writeFileSync(join(temp, name), bytes, { flag: "wx", mode: 0o600 });
    }
    for (const name of ["home", "config"]) mkdirSync(join(temp, name), { mode: 0o700 });
    const version = readGhVersion(program, temp);
    const stdout = startGh(program, temp, ghArguments(tag, prepared.commit));
    if (stdout === null) unverified("--gh: attestation verify");
    const url = checkAnswer(stdout, tag, prepared.commit, archive);
    return { url, gh: { version, sha256: sha256(own) } };
  });
}

function checkContents({ archive_expected: files, archive_transformations: allowed }, given) {
  try {
    return compareArchive(given["published-archive"].bytes, files, allowed);
  } catch (e) {
    if (!(e instanceof BuilderRefusal)) throw e;
    return refuse("contents-differ", `--published-archive: ${e.detail}`);
  }
}

function checkDigest(prepared, published, reason) {
  const equal = prepared.sha256 === published.sha256 && prepared.sha512 === published.sha512;
  if (equal && reason !== undefined) {
    refuse("digest-unexplained", "--digest-reason: same digest");
  }
  if (!equal && reason === undefined) refuse("digest-unexplained", "--digest-reason");
  return equal ? "same" : "differs";
}

function runPublished(options, { repo, out, gh }, tool) {
  const given = readGiven("published", options);
  const preparation = checkPreparation(tool, given.preparation);
  const { subject } = checkPrepared(repo, preparation, given);
  const { tag, candidate, prepared } = preparation;
  const object = checkTag(repo, tag, prepared.commit);
  checkRegistry(subject, given);
  const provenance = checkProvenance(gh, preparation, given);
  const modes = checkContents(subject, given);
  const { bytes } = given["published-archive"];
  const archive = { sha256: sha256(bytes), sha512: sha512(bytes) };
  const reason = options["digest-reason"];
  const digest = checkDigest(preparation.archive, archive, reason);

  const { name, version, engines } = subject.product;
  const expected = resultBytes(schemaOf(EXPECTED), {
    version: 1,
    kind: "release",
    product: { name, version, engines },
    tag,
    repository: subject.repository,
    archive,
    archive_expected: subject.archive_expected,
    archive_transformations: subject.archive_transformations,
  });
  const publication = resultBytes(schemaOf(PUBLICATION), {
    version: 1,
    tool: { commit: tool.commit },
    tag: { name: tag, object },
    candidate: { commit: candidate.commit, tree: candidate.tree },
    prepared: { commit: prepared.commit, tree: prepared.tree },
    prepared_archive: preparation.archive,
    published_archive: { ...archive, modes },
    digest,
    reason: reason ?? "none",
    run_url: provenance.url,
    gh: provenance.gh,
    registry_sha256: sha256(given.registry.bytes),
    attestations_sha256: sha256(given.attestations.bytes),
    trusted_root_sha256: sha256(given["trusted-root"].bytes),
    preparation_sha256: sha256(given.preparation.bytes),
    prepared_manifest_sha256: prepared.manifest_sha256,
    expected_sha256: sha256(expected),
  });
  return [
    `refs/tags/${tag}: ${object}`,
    `commit: ${prepared.commit}`,
    `digest: ${digest}`,
    `run: ${provenance.url}`,
    ...writeOut(out, [
      [EXPECTED_FILE, expected],
      [PUBLICATION_FILE, publication],
    ]),
  ];
}

function checkPublication(tool, given) {
  const invalid = (detail) => refuse("publication-invalid", detail);
  const parse = (name, schema) =>
    parseOwn("publication-invalid", name, given[name], schemaProblem(schemaOf(schema)));
  const publication = parse("publication", PUBLICATION);
  for (const which of ["candidate", "prepared"]) {
    if (publication[which].commit === tool.commit) {
      refuse("self-verification", `--publication: ${which}.commit`);
    }
  }
  const { prepared_archive: packed, published_archive: fetched, digest, reason } = publication;
  const equal = packed.sha256 === fetched.sha256 && packed.sha512 === fetched.sha512;
  if (digest !== (equal ? "same" : "differs")) invalid("--publication: digest");
  if ((reason === "none") !== equal) invalid("--publication: reason");
  const { problem, bytes } = given.expected;
  if (problem !== null) invalid(problem);
  if (sha256(bytes) !== publication.expected_sha256) invalid("--publication: expected_sha256");
  const expected = parse("expected", EXPECTED);
  const { tag, prepared, published_archive: archive } = publication;
  for (const [key, want] of Object.entries({
    tag: tag.name,
    "repository.commit": prepared.commit,
    "repository.tree": prepared.tree,
    "archive.sha256": archive.sha256,
    "archive.sha512": archive.sha512,
  })) {
    if (valueAt(expected, key) !== want) invalid(`--expected: ${key}`);
  }
  return { publication, expected };
}

/** Both verifier lines, each a pass for exactly this `expected.json`. */
function checkInstalls({ publication, expected }, given) {
  const differs = (detail) => refuse("install-unverified", detail);
  const names = ["install-line", "check-line"];
  for (const name of names) if (given[name].problem !== null) differs(given[name].problem);
  const form = schemaProblem(schemaOf(RECORD).properties.archive_install);
  const lines = names.map((name) => {
    const { bytes } = given[name];
    if (bytes.at(-1) !== 0x0a) differs(`--${name}: the last line break`);
    const line = { bytes: bytes.subarray(0, -1), problem: null };
    return parseOwn("install-unverified", name, line, form);
  });
  for (const [i, line] of lines.entries()) {
    for (const [key, want] of Object.entries({
      kind: "release",
      expected_sha256: publication.expected_sha256,
      "product.name": expected.product.name,
      "product.version": expected.product.version,
      "archive.sha256": expected.archive.sha256,
    })) {
      if (valueAt(line, key) !== want) differs(`--${names[i]}: ${key}`);
    }
  }
  const { candidate, prepared } = publication;
  for (const [i, { verifier }] of lines.entries()) {
    if ([null, candidate.commit, prepared.commit].includes(verifier.commit)) {
      differs(`--${names[i]}: verifier.commit`);
    }
    if (verifier.from_expected) differs(`--${names[i]}: verifier.from_expected`);
  }
  for (const [i, { prefix, package_root: root }] of lines.entries()) {
    if (prefix !== resolve(prefix)) differs(`--${names[i]}: prefix`);
    if (root !== join(prefix, "lib/node_modules", expected.product.name)) {
      differs(`--${names[i]}: package_root`);
    }
  }
  const [first, second] = lines;
  if (inside(first.prefix, second.prefix) || inside(second.prefix, first.prefix)) {
    differs("--check-line: prefix");
  }
  for (const key of ["installed", "commands"]) {
    if (!same(first[key], second[key])) differs(`--check-line: ${key}`);
  }
  return lines;
}

function runRecord(options, { out }, tool) {
  const given = readGiven("record", options);
  const checked = checkPublication(tool, given);
  const [archiveInstall, registryInstall] = checkInstalls(checked, given);
  const bytes = resultBytes(schemaOf(RECORD), {
    version: 1,
    tool: { commit: tool.commit },
    publication: checked.publication,
    publication_sha256: sha256(given.publication.bytes),
    archive_install: archiveInstall,
    registry_install: registryInstall,
    qualification_sha256: options["qualification-sha256"],
  });
  return writeOut(out, [[RECORD_FILE, bytes]]);
}

const RUN = { prepared: runPrepared, published: runPublished, record: runRecord };

function execute(argv) {
  const { command, options } = parseArgs(argv);
  const start = checkUsage(command, options);
  return RUN[command](options, start, toolRevision(start.own));
}

try {
  for (const line of execute(process.argv.slice(2))) console.log(line);
} catch (e) {
  // Any other error's message can hold what a file held, so it is not printed.
  console.error(e instanceof Refusal ? e.message : "failed: unexpected error");
  process.exitCode = e instanceof Refusal && e.reason === "usage" ? 2 : 1;
}
