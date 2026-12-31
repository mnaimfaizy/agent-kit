#!/usr/bin/env node
// Maintainer tooling: checks one CLI archive against one approved expected
// identity, installs it into an empty isolated prefix with scripts off, and
// checks the installed files against the same identity. Its exit status is the
// gate before any secret. Commands, the order and the refusals are in
// docs/design/package-verification.md.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { compareArchive, manifestProblem, readArchive, serialise } from "./candidate-manifest.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const CHECKOUT = dirname(dirname(SCRIPT));
const SCHEMA = JSON.parse(
  readFileSync(new URL("./cli-package-expected.schema.json", import.meta.url), "utf8"),
);
// Every file of the repository that a run loads, this one first.
const LOADED = [
  "scripts/verify-cli-package.mjs",
  "scripts/cli-package-expected.schema.json",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "cli/src/harness/custom/schema.mjs",
];
// Their bytes as the run starts: the checkout can move before it ends.
const STARTED = LOADED.map((path, i) => readFileSync(i === 0 ? SCRIPT : join(CHECKOUT, path)));

const MAX_EXPECTED = 32 * 1024 * 1024;
const MAX_ARCHIVE = 64 * 1024 * 1024;
const INSTALL_TIMEOUT = 10 * 60 * 1000;
// Never `os.tmpdir()`: it reads TMPDIR, and the verifier reads no environment
// variable but PATH.
const TEMP_ROOT = "/tmp";

// The same lists as `DEP_FIELDS` and `HOOKS` in scripts/candidate-manifest.mjs,
// which does not export them; scripts/verify-cli-package.static.test.mjs keeps
// them equal.
const DEP_FIELDS = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
];
const HOOKS = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "prepublish",
  "prepack",
  "postpack",
];

const NPM_INSTALL_OPTIONS = [
  "--ignore-scripts",
  "--offline",
  "--no-audit",
  "--no-fund",
  "--no-update-notifier",
];

const COMMANDS = {
  install: ["expected", "expected-sha256", "archive", "prefix"],
  check: ["expected", "expected-sha256", "prefix"],
};

export class Refusal extends Error {
  constructor(reason, detail) {
    super(`refused: ${reason}: ${detail}`);
    this.reason = reason;
    this.detail = detail;
  }
}

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha512 = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const plainParts = (path) => path.split("/").every((p) => p !== "" && p !== "." && p !== "..");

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

// `--owner root` leaves the arguments before they are read, so the loops below
// stay those of the callers that copy them.
function takeOwner(command, args) {
  const rest = [];
  let owner;
  for (let i = 0; i < args.length; i++) {
    const match = command === "check" ? /^--owner(?:=(.*))?$/s.exec(args[i]) : null;
    if (match === null) {
      rest.push(args[i]);
      // What follows an option without `=` is its value, whatever it says.
      if (/^--[a-z0-9-]+$/.test(args[i]) && i + 1 < args.length) rest.push(args[++i]);
      continue;
    }
    if (owner !== undefined) refuse("usage", "--owner");
    owner = match[1] ?? args[++i];
    if (owner !== "root") refuse("usage", "--owner");
  }
  return { owner, rest };
}

function parseArgs(argv) {
  const [command, ...args] = argv;
  if (!Object.hasOwn(COMMANDS, command ?? "")) refuse("usage", "command");
  const { owner, rest } = takeOwner(command, args);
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
  return { command, options, owner };
}

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
};

// The resolved folder a file option names, or null when it does not exist yet;
// an absent file is refused later, in its own row.
function folderOf(path) {
  try {
    return dirname(realpathSync(resolve(path)));
  } catch {
    try {
      return realpathSync(dirname(resolve(path)));
    } catch {
      return null;
    }
  }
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

function checkUsage(command, options) {
  if (process.platform !== "linux") refuse("usage", "platform");
  if (!isAbsolute(options.prefix)) refuse("usage", "--prefix");
  let prefix;
  try {
    prefix = realpathSync(options.prefix);
    if (!statSync(prefix).isDirectory()) throw new Error();
  } catch {
    refuse("usage", "--prefix");
  }
  let entries;
  try {
    entries = readdirSync(prefix);
  } catch {
    refuse("usage", "--prefix");
  }
  if (command === "install" && entries.length !== 0) refuse("usage", "--prefix");
  if (inWorkingTree(prefix)) refuse("usage", "--prefix");
  for (const name of ["archive", "expected"]) {
    if (options[name] === undefined) continue;
    const folder = folderOf(options[name]);
    if (folder !== null && inside(prefix, folder)) refuse("usage", "--prefix");
  }
  return prefix;
}

/**
 * Refuses `prefix-permissions` unless the running user owns the prefix and
 * nobody else can write it or replace a folder above it. `stat` exists for
 * the suites alone, to stand in for folders owned by another user.
 * @param {string} prefix the resolved prefix
 * @param {(path: string) => { uid: number, mode: number }} [stat]
 */
export function checkPrefixPermissions(prefix, stat = statSync) {
  const me = process.getuid();
  const own = stat(prefix);
  if (own.uid !== me || (own.mode & 0o022) !== 0) refuse("prefix-permissions", prefix);
  for (let at = dirname(prefix); ; at = dirname(at)) {
    const info = stat(at);
    if (info.uid !== me && info.uid !== 0) refuse("prefix-permissions", at);
    if ((info.mode & 0o002) !== 0 && (info.mode & 0o1000) === 0) {
      refuse("prefix-permissions", at);
    }
    if (dirname(at) === at) break;
  }
}

// An access control list, a read-only mount and a capability are what the mode
// does not say, so the system is asked too.
const CANNOT_WRITE = ["EACCES", "EPERM", "EROFS"];
const MAX_LINKS = 40;

// `access` answers for the real user, so its answer counts only when the four
// numbers are one. `CapBnd` limits and grants nothing.
function accountProblem(status) {
  const fields = (name) => {
    const found = [...status.matchAll(new RegExp(`^${name}:[ \\t]*(.*)$`, "gm"))];
    return found.length === 1 ? found[0][1].trim().split(/\s+/) : [];
  };
  for (const name of ["Uid", "Gid"]) {
    const ids = fields(name);
    if (ids.length !== 4 || ids.some((id) => !/^\d+$/.test(id) || id !== ids[0])) return name;
    if (name === "Uid" && Number(ids[0]) === 0) return name;
  }
  for (const name of ["CapInh", "CapPrm", "CapEff", "CapAmb"]) {
    const set = fields(name);
    if (set.length !== 1 || !/^0+$/.test(set[0])) return name;
  }
  return null;
}

/**
 * Refuses `prefix-permissions` unless the running account is an ordinary one
 * and, for each of `paths`, everything belongs to root and this account can
 * read it and cannot write it: each folder above it, each link on the way, and
 * all that a folder holds, also a folder that a link in it leads to. The detail
 * is a line of the status or a path.
 * `lstat`, `access` and `status` exist for the suites alone.
 * @param {string[]} paths absolute paths
 * @param {{ lstat?: typeof lstatSync, access?: typeof accessSync, status?: string }} [hooks]
 */
export function checkRootOwned(paths, hooks = {}) {
  const lstat = hooks.lstat ?? lstatSync;
  const access = hooks.access ?? accessSync;
  let status = hooks.status;
  try {
    status ??= readFileSync("/proc/self/status", "utf8");
  } catch {
    refuse("prefix-permissions", "status");
  }
  const line = accountProblem(status);
  if (line !== null) refuse("prefix-permissions", line);

  const judged = new Map();
  const judge = (path) => {
    const held = judged.get(path);
    if (held !== undefined) return held;
    const bad = () => refuse("prefix-permissions", path);
    let info;
    try {
      info = lstat(path);
    } catch {
      bad();
    }
    if (info.uid !== 0) bad();
    // A link's own mode says nothing; what it leads to is judged by itself.
    if (!info.isSymbolicLink()) {
      if ((info.mode & 0o022) !== 0) bad();
      try {
        access(path, info.isDirectory() ? constants.R_OK | constants.X_OK : constants.R_OK);
      } catch {
        bad();
      }
      try {
        access(path, constants.W_OK);
        bad();
      } catch (e) {
        if (e instanceof Refusal || !CANNOT_WRITE.includes(e?.code)) bad();
      }
    }
    judged.set(path, info);
    return info;
  };

  // Follows `path` one name at a time, so every folder and link on the way is
  // judged, and returns where it ends.
  const follow = (path) => {
    let at = "/";
    judge(at);
    const left = path.split("/");
    for (let links = 0; left.length > 0;) {
      const name = left.shift();
      if (name === "" || name === ".") continue;
      if (name === "..") {
        at = dirname(at);
        continue;
      }
      const next = join(at, name);
      if (!judge(next).isSymbolicLink()) {
        at = next;
        continue;
      }
      let target;
      try {
        target = readlinkSync(next);
      } catch {
        refuse("prefix-permissions", next);
      }
      if (++links > MAX_LINKS) refuse("prefix-permissions", next);
      if (isAbsolute(target)) at = "/";
      left.unshift(...target.split("/"));
    }
    return at;
  };

  // By resolved path, so links that lead back into a walked folder end.
  const walked = new Set();
  const walk = (folder) => {
    if (walked.has(folder)) return;
    walked.add(folder);
    let held;
    try {
      held = entries(folder);
    } catch {
      refuse("prefix-permissions", folder);
    }
    for (const { name, ok } of held) {
      // Under another spelling it would be another entry that was judged.
      if (!ok) refuse("prefix-permissions", folder);
      const path = join(folder, name);
      const info = judge(path);
      if (info.isDirectory()) walk(path);
      else if (info.isSymbolicLink()) walkFrom(path);
    }
  };
  // What a path or a link leads to, and all that a folder there holds.
  const walkFrom = (path) => {
    const end = follow(path);
    if (judge(end).isDirectory()) walk(end);
  };

  for (const path of paths) {
    if (!isAbsolute(path)) refuse("prefix-permissions", path);
    walkFrom(path);
  }
}

// `check --owner root`: the prefix, this checkout and the three programs.
function checkRootPlace(prefix, hooks) {
  checkRootOwned([prefix, CHECKOUT], hooks);
  for (const name of ["node", "npm", "git"]) {
    const found = onPath(name);
    if (found === null) refuse("prefix-permissions", name);
    checkRootOwned([found], hooks);
  }
}

// A release file's code checks: what the schema keywords cannot say.
function releaseProblem(value) {
  const found = problems(SCHEMA, value);
  if (found.length > 0) return found[0];
  if (value.version !== 1) return "version";
  for (const [i, e] of value.archive_expected.entries()) {
    if (!Number.isSafeInteger(e.size) || e.size < 0) return `archive_expected[${i}].size`;
  }
  return null;
}

/**
 * Reads the expected identity from the exact bytes that matched `digest`.
 * @param {string} path
 * @param {string} digest
 * @param {string | undefined} archive the --archive option, for `install`
 */
export function readExpected(path, digest, archive) {
  if (!/^[0-9a-f]{64}$/.test(digest)) refuse("expected-identity", "--expected-sha256");
  let bytes;
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_EXPECTED) throw new Error();
    bytes = readFileSync(path);
  } catch {
    refuse("expected-identity", "--expected");
  }
  if (bytes.length > MAX_EXPECTED) refuse("expected-identity", "--expected");
  if (sha256(bytes) !== digest) refuse("expected-identity", "--expected-sha256");
  if (archive !== undefined) {
    const folder = folderOf(archive);
    // Both the path as given and its target: a link beside the archive is
    // still a file in the archive's folder.
    if (
      folder !== null &&
      (inside(dirname(resolve(path)), folder) || inside(realpathSync(path), folder))
    ) {
      refuse("expected-identity", "--expected");
    }
  }
  let value;
  try {
    value = JSON.parse(utf8.decode(bytes));
    if (!isObject(value) || !serialise(value).equals(bytes)) throw new Error();
  } catch {
    refuse("expected-identity", "canonical bytes");
  }
  let expected;
  if (Object.hasOwn(value, "kind")) {
    const problem = releaseProblem(value);
    if (problem !== null) refuse("expected-identity", problem);
    expected = {
      kind: "release",
      product: value.product,
      commit: value.repository.commit,
      archive: value.archive,
      files: value.archive_expected,
      transformations: value.archive_transformations,
    };
  } else {
    const problem = manifestProblem(value);
    if (problem !== null || value.version !== 1) {
      refuse("expected-identity", problem ?? "version");
    }
    expected = {
      kind: "candidate",
      product: value.subject.product,
      commit: value.subject.repository.commit,
      archive: { sha256: value.build.archive.sha256, sha512: value.build.archive.sha512 },
      files: value.subject.archive_expected,
      transformations: value.subject.archive_transformations,
    };
  }
  // A path is mapped under the package root, so one with an empty, `.` or `..`
  // part would point outside it, and a repeated one would be compared twice.
  const seen = new Set();
  for (const { path: p } of expected.files) {
    if (!plainParts(p) || seen.has(p)) refuse("expected-identity", p);
    seen.add(p);
  }
  return { ...expected, digest };
}

const ENGINE_RANGE = /^>=(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;

function findNpm() {
  const path = onPath("npm");
  if (path === null) return null;
  let at = dirname(realpathSync(path));
  for (let up = 0; up < 6; up++, at = dirname(at)) {
    try {
      const own = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
      if (own.name === "npm" && typeof own.version === "string") {
        return { path, version: own.version };
      }
    } catch {
      // Not npm's own folder yet: keep walking up.
    }
  }
  return null;
}

/**
 * Finds `node` and `npm` once in the absolute entries of PATH. The `node`
 * found must be the one running: npm and every command link start it from
 * PATH.
 * @param {{ name: string, range: string }[]} engines
 */
export function toolIdentity(engines) {
  const node = onPath("node");
  if (node === null) refuse("tool-identity", "node");
  let running;
  let found;
  try {
    running = realpathSync(process.execPath);
    found = realpathSync(node);
  } catch {
    refuse("tool-identity", "node");
  }
  if (found !== running) refuse("tool-identity", "node");
  const version = /^v(\d+)\.(\d+)\.(\d+)$/.exec(process.version);
  if (!version) refuse("tool-identity", "node version");
  const range = engines.find((e) => e.name === "node")?.range;
  const wants = ENGINE_RANGE.exec(range ?? "");
  if (!wants) refuse("tool-identity", "engines.node");
  const have = version.slice(1, 4).map(Number);
  const need = wants.slice(1, 4).map((x) => Number(x ?? 0));
  const cmp = have[0] - need[0] || have[1] - need[1] || have[2] - need[2];
  if (cmp < 0) refuse("tool-identity", "engines.node");
  const npm = findNpm();
  if (npm === null) refuse("tool-identity", "npm");
  return {
    node: { path: node, version: process.version, sha256: sha256(readFileSync(found)) },
    npm,
  };
}

/**
 * Reads the archive once and compares its SHA-256 and SHA-512 with the
 * expected ones.
 * @param {string} path
 * @param {{ sha256: string, sha512: string }} want
 * @returns {Buffer} the bytes every later step uses
 */
export function readArchiveFile(path, want) {
  let bytes;
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_ARCHIVE) throw new Error();
    bytes = readFileSync(path);
  } catch {
    refuse("archive-digest", "--archive");
  }
  if (bytes.length > MAX_ARCHIVE) refuse("archive-digest", "--archive");
  if (sha256(bytes) !== want.sha256) refuse("archive-digest", "sha256");
  if (sha512(bytes) !== want.sha512) refuse("archive-digest", "sha512");
  return bytes;
}

const enginePairs = (engines) =>
  Object.entries(engines)
    .map(([name, range]) => ({ name, range }))
    .sort((a, b) => byCodePoint(a.name, b.name));

/**
 * The archive check on the bytes already read: the builder's own comparison,
 * then the package rule.
 * @param {Buffer} bytes
 * @param {ReturnType<typeof readExpected>} expected
 */
export function checkArchive(bytes, expected) {
  let entries;
  try {
    compareArchive(bytes, expected.files, expected.transformations);
    entries = readArchive(bytes);
  } catch (e) {
    if (e?.reason === "archive-content-differs") refuse("archive-content-differs", e.detail);
    throw e;
  }
  const manifest = entries.find((e) => e.kind === "file" && e.path === "package/package.json");
  if (manifest === undefined) refuse("archive-dependency", "package/package.json");
  let pkg;
  try {
    pkg = JSON.parse(utf8.decode(manifest.bytes));
    if (!isObject(pkg)) throw new Error();
  } catch {
    refuse("archive-dependency", "package/package.json");
  }
  const { product } = expected;
  if (pkg.name !== product.name) refuse("archive-dependency", "name");
  if (pkg.version !== product.version) refuse("archive-dependency", "version");
  const engines = isObject(pkg.engines)
    ? enginePairs(pkg.engines)
    : pkg.engines === undefined
      ? []
      : null;
  if (engines === null || !serialise(engines).equals(serialise(product.engines))) {
    refuse("archive-dependency", "engines");
  }
  for (const field of [...DEP_FIELDS, "man", "directories"]) {
    if (Object.hasOwn(pkg, field)) refuse("archive-dependency", field);
  }
  for (const hook of HOOKS) {
    if (isObject(pkg.scripts) && Object.hasOwn(pkg.scripts, hook)) {
      refuse("archive-dependency", `scripts.${hook}`);
    }
  }
  for (const { path } of entries) {
    if (path.split("/").includes("node_modules")) refuse("archive-dependency", path);
  }
}

/**
 * Installs `bytes` into `prefix` from a copy in a fresh temporary folder, with
 * scripts off and npm's configuration, cache, HOME and umask fixed. The folder
 * is removed afterwards, on success and on refusal. `tempRoot` and `timeout`
 * exist for the suites alone.
 * @param {{ npm: string, bytes: Uint8Array, prefix: string, tempRoot?: string, timeout?: number }} options
 */
export function installArchive({
  npm,
  bytes,
  prefix,
  tempRoot = TEMP_ROOT,
  timeout = INSTALL_TIMEOUT,
}) {
  let temp;
  try {
    temp = mkdtempSync(join(tempRoot, `verify-cli-package-${process.pid}-`));
  } catch {
    refuse("install-failed", "temporary folder");
  }
  const mask = process.umask(0o022);
  try {
    const archive = join(temp, "package.tgz");
    const home = join(temp, "home");
    try {
      mkdirSync(home);
      writeFileSync(join(temp, "userconfig"), "", { flag: "wx" });
      writeFileSync(join(temp, "globalconfig"), "", { flag: "wx" });
      writeFileSync(archive, bytes, { flag: "wx", mode: 0o600 });
    } catch {
      refuse("install-failed", "temporary file");
    }
    const run = spawnSync(
      npm,
      [
        "install",
        "--global",
        "--prefix",
        prefix,
        ...NPM_INSTALL_OPTIONS,
        `--userconfig=${join(temp, "userconfig")}`,
        `--globalconfig=${join(temp, "globalconfig")}`,
        `--cache=${join(temp, "cache")}`,
        "--logs-max=0",
        archive,
      ],
      {
        cwd: temp,
        env: childEnv(home),
        timeout,
        stdio: "ignore",
      },
    );
    if (run.status !== 0 || run.error) refuse("install-failed", "npm install");
  } finally {
    process.umask(mask);
    rmSync(temp, { recursive: true, force: true });
  }
}

const realFolder = (path) => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

// Raw names, so one that is not valid UTF-8 is never read under another name.
const entries = (path) =>
  readdirSync(path, { encoding: "buffer" })
    .map((raw) => ({
      name: raw.toString("utf8"),
      ok: Buffer.from(raw.toString("utf8")).equals(raw),
    }))
    .sort((a, b) => byCodePoint(a.name, b.name));

const names = (path, bad) =>
  realFolder(path)
    ? entries(path).map(({ name, ok }) => {
        if (!ok) bad();
        return name;
      })
    : [];

function rootParts(name) {
  const parts = name.split("/");
  const scoped = parts.length === 2 && parts[0].startsWith("@");
  if (!(parts.length === 1 || scoped) || !plainParts(name)) {
    refuse("installed-content-differs", "product.name");
  }
  return parts;
}

// Row 9, before any rule of row 10: what else the prefix holds.
function checkInstalledShape(prefix, name) {
  const dependency = (path) => refuse("installed-dependency", path);
  const only = (folder, allowed) => {
    for (const entry of names(join(prefix, folder), () =>
      dependency(folder === "" ? "." : folder),
    )) {
      if (!allowed.includes(entry)) dependency(folder === "" ? entry : `${folder}/${entry}`);
    }
  };
  const parts = rootParts(name);
  only("", ["bin", "lib"]);
  only("lib", ["node_modules"]);
  only("lib/node_modules", [parts[0]]);
  if (parts.length === 2) only(`lib/node_modules/${parts[0]}`, [parts[1]]);
  // A name that is not UTF-8 is left to row 10, which refuses it.
  const walk = (folder) => {
    for (const entry of names(join(prefix, folder), () => {})) {
      const path = `${folder}/${entry}`;
      if (entry === "node_modules") dependency(path);
      walk(path);
    }
  };
  walk(`lib/node_modules/${name}`);
}

const fileMode = (expectedMode, isBin) =>
  (parseInt(expectedMode, 8) & 0o111) !== 0 || isBin ? 0o755 : 0o644;

function commandsOf(pkg, name) {
  const bin = typeof pkg.bin === "string" ? { [name.split("/").pop()]: pkg.bin } : (pkg.bin ?? {});
  if (!isObject(bin)) refuse("installed-content-differs", "bin");
  return Object.entries(bin)
    .map(([command, path]) => {
      if (typeof path !== "string" || !plainParts(command) || command.includes("/")) {
        refuse("installed-content-differs", `bin/${command}`);
      }
      return { command, path };
    })
    .sort((a, b) => byCodePoint(a.command, b.command));
}

/**
 * Compares the prefix itself with the expected identity, never with the
 * archive. Throws a Refusal `installed-dependency` or
 * `installed-content-differs`.
 * @param {string} prefix the resolved prefix
 * @param {ReturnType<typeof readExpected>} expected
 */
export function checkInstalled(prefix, expected) {
  const { name } = expected.product;
  checkInstalledShape(prefix, name);
  const differs = (path) => refuse("installed-content-differs", path);
  const rootRel = `lib/node_modules/${name}`;
  const root = join(prefix, rootRel);
  const chain = [
    "lib",
    "lib/node_modules",
    ...(name.includes("/") ? [`lib/node_modules/${name.split("/")[0]}`] : []),
    rootRel,
  ];
  for (const folder of chain) {
    if (!realFolder(join(prefix, folder))) differs(folder);
    if ((lstatSync(join(prefix, folder)).mode & 0o7777) !== 0o755) differs(folder);
  }

  const want = new Map(expected.files.map((e) => [e.path.slice("package/".length), e]));
  const read = (rel) => {
    const path = join(root, rel);
    const info = lstatSync(path);
    const file = want.get(rel);
    if (!info.isFile() || info.nlink !== 1 || file === undefined) differs(`${rootRel}/${rel}`);
    if (info.size !== file.size) differs(`${rootRel}/${rel}`);
    const bytes = readFileSync(path);
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256) differs(`${rootRel}/${rel}`);
    return { info, bytes, file };
  };

  // The command names come from the installed package.json, read only once its
  // bytes match the expected digest.
  if (!want.has("package.json")) differs(`${rootRel}/package.json`);
  let pkgFile;
  try {
    pkgFile = read("package.json");
  } catch (e) {
    if (e instanceof Refusal) throw e;
    differs(`${rootRel}/package.json`);
  }
  // `check` runs no archive check, so this is the first time these bytes parse.
  let pkg;
  try {
    pkg = JSON.parse(utf8.decode(pkgFile.bytes));
  } catch {
    differs(`${rootRel}/package.json`);
  }
  if (!isObject(pkg)) differs(`${rootRel}/package.json`);
  const commands = commandsOf(pkg, name);
  const bins = new Set();
  for (const { command, path } of commands) {
    if (!plainParts(path) || !want.has(path)) differs(`bin/${command}`);
    bins.add(path);
  }

  const inventory = [];
  const seen = new Set();
  const walk = (rel) => {
    for (const { name: entry, ok } of entries(join(root, rel))) {
      if (!ok) differs(rel === "" ? rootRel : `${rootRel}/${rel}`);
      const child = rel === "" ? entry : `${rel}/${entry}`;
      const info = lstatSync(join(root, child));
      if (info.isDirectory()) {
        if ((info.mode & 0o7777) !== 0o755) differs(`${rootRel}/${child}`);
        // An empty folder is an entry the archive could not hold.
        const before = seen.size;
        walk(child);
        if (seen.size === before) differs(`${rootRel}/${child}`);
        continue;
      }
      const { info: fileInfo, file } = read(child);
      const mode = fileMode(file.mode, bins.has(child));
      if ((fileInfo.mode & 0o7777) !== mode) differs(`${rootRel}/${child}`);
      seen.add(child);
      inventory.push({
        path: `${rootRel}/${child}`,
        mode: mode.toString(8).padStart(4, "0"),
        sha256: file.sha256,
        size: file.size,
      });
    }
  };
  walk("");
  for (const rel of want.keys()) {
    if (!seen.has(rel)) differs(`${rootRel}/${rel}`);
  }

  if (!realFolder(join(prefix, "bin"))) differs("bin");
  if ((lstatSync(join(prefix, "bin")).mode & 0o7777) !== 0o755) differs("bin");
  const linked = names(join(prefix, "bin"), () => differs("bin"));
  const wanted = commands.map((c) => c.command);
  for (const entry of linked) if (!wanted.includes(entry)) differs(`bin/${entry}`);
  for (const entry of wanted) if (!linked.includes(entry)) differs(`bin/${entry}`);
  const links = commands.map(({ command, path }) => {
    const at = join(prefix, "bin", command);
    const target = `../lib/node_modules/${name}/${path}`;
    if (!lstatSync(at).isSymbolicLink() || readlinkSync(at) !== target) differs(`bin/${command}`);
    inventory.push({ path: `bin/${command}`, target });
    return { name: command, link: `bin/${command}`, target };
  });
  inventory.sort((a, b) => byCodePoint(a.path, b.path));
  return { root, commands: links, installed: sha256(serialise(inventory)) };
}

// The verifier's own commit, read with every configured filter driver emptied
// so that `git status` runs none, as the builder reads its own.
function verifierCommit(home, safeDirectory) {
  const gitPath = onPath("git");
  if (gitPath === null) return null;
  // Git refuses a checkout of another owner unless it is named here.
  const trusted = safeDirectory === undefined ? [] : ["-c", `safe.directory=${safeDirectory}`];
  const read = (args) => {
    const run = spawnSync(
      gitPath,
      ["-c", "core.fsmonitor=false", ...trusted, "--no-replace-objects", ...args],
      {
        cwd: dirname(SCRIPT),
        env: childEnv(home),
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return run.status === 0 && !run.error ? run.stdout : null;
  };
  const git = (args) => read(args)?.toString("utf8") ?? null;
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top === null) return null;
  // A copy in an ignored folder leaves the checkout around it clean.
  try {
    if (SCRIPT !== join(realpathSync(top.replace(/\n$/, "")), LOADED[0])) return null;
  } catch {
    return null;
  }
  const config = git(["config", "-z", "--list"]);
  if (config === null) return null;
  const drivers = new Set();
  for (const item of config.split("\0").filter(Boolean)) {
    const key = item.split("\n", 1)[0];
    const match = /^filter\.(.+)\.(clean|smudge|process)$/is.exec(key);
    if (match) drivers.add(match[1]);
  }
  if ([...drivers].some((d) => d.includes("="))) return null;
  const off = [...drivers].flatMap((d) =>
    ["clean", "smudge", "process"].flatMap((kind) => ["-c", `filter.${d}.${kind}=`]),
  );
  const status = git([
    ...off,
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=dirty",
  ]);
  if (status === null || status.length > 0) return null;
  // `git status` takes a file marked assume-unchanged or skip-worktree as
  // unchanged. --full-name and the top's pathspec list the whole checkout.
  const listed = git(["ls-files", "-v", "-z", "--full-name", ":/"]);
  if (listed === null || listed.split("\0").some((record) => /^[a-zS] /.test(record))) return null;
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  const commit = head?.trim();
  if (commit === undefined || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return null;
  // An ignored file, an attribute or a restored time can hide a difference
  // from status, so the loaded files are compared byte for byte.
  const own = LOADED.every((path, i) => {
    const held = read(["cat-file", "blob", `${commit}:${path}`]);
    return held !== null && held.equals(STARTED[i]);
  });
  return own ? commit : null;
}

/**
 * The commit of this checkout, or `null` when it cannot be read safely, for
 * example when the checkout is not clean. `safeDirectory` is for a caller that
 * has shown that nobody but root can write the checkout: its resolved path.
 * @param {{ safeDirectory?: string, tempRoot?: string }} [options]
 * @returns {string | null}
 */
export function readOwnCommit({ safeDirectory, tempRoot = TEMP_ROOT } = {}) {
  let temp;
  try {
    temp = mkdtempSync(join(tempRoot, `verify-cli-package-${process.pid}-`));
  } catch {
    return null;
  }
  try {
    const home = join(temp, "home");
    mkdirSync(home);
    return verifierCommit(home, safeDirectory);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * Runs `install` or `check`. `hooks` exists for the suites and for a caller in
 * this process; no command-line option reaches it.
 * @param {string[]} argv
 * @param {{ tempRoot?: string, lstat?: typeof lstatSync, access?: typeof accessSync,
 *   status?: string }} [hooks]
 * @returns {string} the result line
 */
export function execute(argv, hooks = {}) {
  const tempRoot = hooks.tempRoot ?? TEMP_ROOT;
  const { command, options, owner } = parseArgs(argv);
  const prefix = checkUsage(command, options);
  if (owner === undefined) checkPrefixPermissions(prefix);
  else checkRootPlace(options.prefix, hooks);
  const expected = readExpected(options.expected, options["expected-sha256"], options.archive);
  const tools = toolIdentity(expected.product.engines);
  if (command === "install") {
    const bytes = readArchiveFile(options.archive, expected.archive);
    checkArchive(bytes, expected);
    installArchive({ npm: tools.npm.path, bytes, prefix, tempRoot });
  }
  const installed = checkInstalled(prefix, expected);
  // Only a checkout that met the rule is named to git.
  const safeDirectory = owner === undefined ? undefined : CHECKOUT;
  const commit = readOwnCommit({ safeDirectory, tempRoot });
  return serialise({
    version: 1,
    expected_sha256: expected.digest,
    kind: expected.kind,
    product: { name: expected.product.name, version: expected.product.version },
    archive: { sha256: expected.archive.sha256 },
    prefix,
    package_root: installed.root,
    commands: installed.commands,
    installed: installed.installed,
    tools,
    verifier: { commit, from_expected: commit === expected.commit },
  }).toString("utf8");
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === SCRIPT) {
  try {
    console.log(execute(process.argv.slice(2)));
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(e.message);
    process.exitCode = 1;
  }
}
