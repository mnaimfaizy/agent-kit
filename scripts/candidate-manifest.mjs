#!/usr/bin/env node
// Maintainer tooling: builds one Candidate manifest and its packed archive from
// one commit's Git objects, or builds a manifest's commit again and compares.
// It reads the candidate only as data and publishes nothing. Commands, the
// inventory and the refusals are in docs/design/candidate-manifest.md.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const SCRIPT = fileURLToPath(import.meta.url);
const SCHEMA = JSON.parse(
  readFileSync(new URL("./candidate-manifest.schema.json", import.meta.url), "utf8"),
);
// Every file of the repository that a run loads, this one first.
const LOADED = ["scripts/candidate-manifest.mjs", "scripts/candidate-manifest.schema.json"];
// Their bytes as the run starts: the checkout can move before it ends.
const STARTED = LOADED.map((path, i) =>
  readFileSync(i === 0 ? SCRIPT : join(dirname(dirname(SCRIPT)), path)),
);
const MANIFEST_FILE = "candidate-manifest.json";

// Untrusted sizes: the archive is packed from candidate files, and a manifest
// given to `reproduce` is anyone's file.
const MAX_MANIFEST = 32 * 1024 * 1024;
const MAX_ARCHIVE = 64 * 1024 * 1024;
const MAX_TAR = 256 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
const MAX_HEADER_DATA = 1024 * 1024;
const PACK_TIMEOUT = 10 * 60 * 1000;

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
const ENTRY_POINTS = ["main", "browser", "workspaces"];
const ALWAYS_PACKED = /^(?:README|COPYING|LICENSE|LICENCE)(?:\..*)?$/i;
const DROPPED_NAME =
  /^(?:\.npmignore|\.gitignore|\.npmrc|.*\.orig|\..*\.swp|\._.*|\.DS_Store|npm-debug\.log|node_modules|\.git|\.svn|\.hg|CVS)$/;
const DROPPED_AT_TOP = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]);
// With such a file beside package.json npm runs `node-gyp rebuild` at install,
// though no script is declared.
const BUILT_AT_INSTALL = /^cli\/[^/]*\.gyp$/i;
const IMAGE_LINE = /^const IMAGE_DIGEST = "(sha256:[0-9a-f]{64})"; \/\/ (inputs-[0-9a-f]{32})$/;
const FROM_DIGEST = /@sha256:[0-9a-f]{64}(?:\s|$)/;

// The same shapes cli/src/kit-owned-paths.mjs accepts for deletion, kept here
// because the builder never imports the candidate's code.
const OWNED_SHAPE =
  /^(?:\.(?:claude|agents)\/skills\/[A-Za-z0-9._-]+\/|\.github\/(?:agent-runtime|agent-pipeline|security-audit|agent-review-response|agent-factory)\/)$/;
const MAPPED_SHAPE = /^skills\/([A-Za-z0-9._-]+)\/ -> \.agents\/skills\/([A-Za-z0-9._-]+)\/$/;
const AGENT_RUNTIME = ".github/agent-runtime/";

const NPM_PACK_OPTIONS = [
  "--ignore-scripts",
  "--offline",
  "--no-update-notifier",
  "--workspaces=false",
];

const COMMANDS = {
  build: ["repo", "revision", "out"],
  reproduce: ["repo", "manifest", "out"],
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
const utf8 = new TextDecoder("utf-8", { fatal: true });
// Without ignoreBOM a leading U+FEFF is dropped, and two names could become one.
const nameText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const lenient = new TextDecoder("utf-8");

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort(byCodePoint);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  throw new TypeError("a manifest holds only JSON values");
}

/**
 * The canonical bytes of `serialise` in cli/src/security/audit-payload.mjs.
 * @param {unknown} value
 * @returns {Buffer}
 */
export function serialise(value) {
  return Buffer.from(canonical(value), "utf8");
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

// The keywords of cli/src/harness/custom/schema.mjs, checked here by the
// builder's own code; the first problem's place is all a refusal names.
function schemaProblem(schema, value, path) {
  if (schema.not !== undefined && schemaProblem(schema.not, value, path) === null) return path;
  if (schema.type !== undefined && typeOf(value) !== schema.type) return path;
  if (schema.enum !== undefined && !schema.enum.includes(value)) return path;
  if (
    schema.anyOf !== undefined &&
    !schema.anyOf.some((s) => schemaProblem(s, value, path) === null)
  ) {
    return path;
  }
  if (typeof value === "string") {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return path;
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) return path;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return path;
    if (schema.items !== undefined) {
      for (const [i, item] of value.entries()) {
        const found = schemaProblem(schema.items, item, `${path}[${i}]`);
        if (found !== null) return found;
      }
    }
  }
  if (isObject(value)) {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) return `${path}.${name}`;
    }
    for (const [key, item] of Object.entries(value)) {
      const at = `${path}.${key}`;
      if (
        schema.propertyNames !== undefined &&
        schemaProblem(schema.propertyNames, key, at) !== null
      ) {
        return at;
      }
      let found = null;
      if (Object.hasOwn(schema.properties ?? {}, key))
        found = schemaProblem(schema.properties[key], item, at);
      else if (schema.additionalProperties === false) found = at;
      else if (schema.additionalProperties !== undefined) {
        found = schemaProblem(schema.additionalProperties, item, at);
      }
      if (found !== null) return found;
    }
  }
  return null;
}

// What the schema subset cannot say: every number is a size or the version.
function numberProblem(value, path) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? null : path;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = numberProblem(item, `${path}[${i}]`);
      if (found !== null) return found;
    }
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const found = numberProblem(item, `${path}.${key}`);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * Where `manifest` first breaks the schema, as a key path, or null.
 * @param {unknown} manifest
 * @returns {string | null}
 */
export function manifestProblem(manifest) {
  return schemaProblem(SCHEMA, manifest, "manifest") ?? numberProblem(manifest, "manifest");
}

// Absolute entries alone: a relative or empty one would find a `git` or a
// `node` in the checkout or the packed copy of `cli/`, which is candidate code.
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

function gitEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_")) env[key] = value;
  }
  env.PATH = SEARCH_PATH;
  env.GIT_NO_REPLACE_OBJECTS = "1";
  return env;
}

function git(cwd, args, input) {
  if (GIT === null) return { ok: false, stdout: Buffer.alloc(0) };
  const run = spawnSync(GIT, ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    env: gitEnv(),
    input,
    maxBuffer: 1024 * 1024 * 1024,
  });
  return { ok: run.status === 0 && !run.error, stdout: run.stdout ?? Buffer.alloc(0) };
}

const gitText = (cwd, args) => {
  const run = git(cwd, args);
  return run.ok ? run.stdout.toString("utf8").trim() : null;
};

// Without `trim`: a folder's name can end in a space.
function topFolder(folder) {
  const run = git(folder, ["rev-parse", "--show-toplevel"]);
  if (!run.ok) return null;
  try {
    return realpathSync(run.stdout.toString("utf8").replace(/\n$/, ""));
  } catch {
    return null;
  }
}

function gitVersion() {
  const text = gitText(process.cwd(), ["--version"]);
  const match = /^git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(text ?? "");
  if (!match) return null;
  return { text: text.slice("git version ".length), major: +match[1], minor: +match[2] };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(COMMANDS, command ?? "")) refuse("usage", "command");
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const match = /^--([a-z]+)(?:=(.*))?$/s.exec(rest[i]);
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
  return { command, options };
}

const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
};

// A --repo that is no working tree at all is refused later, as not-a-repository.
function checkUsage(options) {
  const version = gitVersion();
  if (version === null || version.major < 2 || (version.major === 2 && version.minor < 41)) {
    refuse("usage", "git");
  }
  let checkout = null;
  if (isDirectory(options.repo)) {
    checkout = realpathSync(options.repo);
    if (gitText(checkout, ["rev-parse", "--is-inside-work-tree"]) === "true") {
      if (topFolder(checkout) !== checkout) refuse("usage", "--repo");
    }
  }
  if (!isDirectory(options.out)) refuse("usage", "--out");
  const out = realpathSync(options.out);
  if (readdirSync(out).length !== 0) refuse("usage", "--out");
  if (checkout !== null && inside(out, checkout)) refuse("usage", "--out");
  return { gitVersion: version.text, checkout, out };
}

function readManifest(path) {
  let bytes;
  try {
    if (!statSync(path).isFile() || statSync(path).size > MAX_MANIFEST) throw new Error();
    bytes = readFileSync(path);
  } catch {
    refuse("unsupported-schema", "manifest");
  }
  let manifest;
  try {
    manifest = JSON.parse(utf8.decode(bytes));
    if (!isObject(manifest) || !serialise(manifest).equals(bytes)) throw new Error();
  } catch {
    refuse("unsupported-schema", "manifest");
  }
  if (manifest.version !== 1) refuse("unsupported-schema", "version");
  const problem = manifestProblem(manifest);
  if (problem !== null) refuse("unsupported-schema", problem);
  return manifest;
}

function configEntries(repo) {
  const run = git(repo, ["config", "-z", "--list"]);
  if (!run.ok) return null;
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

// Read from the configuration and refs alone, so git never fetches an object.
function checkRepository(repo) {
  if (repo === null) refuse("not-a-repository", "--repo");
  if (
    gitText(repo, ["rev-parse", "--is-inside-work-tree"]) !== "true" ||
    gitText(repo, ["rev-parse", "--is-bare-repository"]) !== "false"
  ) {
    refuse("not-a-repository", "--repo");
  }
  const shallow = gitText(repo, ["rev-parse", "--is-shallow-repository"]);
  if (shallow !== "false") refuse("incomplete-clone", "shallow");
  const config = configEntries(repo);
  if (config === null) refuse("incomplete-clone", "configuration");
  for (const [key, value] of config) {
    const lower = key.toLowerCase();
    if (lower === "extensions.partialclone") refuse("incomplete-clone", key);
    if (/^remote\..*\.partialclonefilter$/.test(lower)) refuse("incomplete-clone", key);
    if (/^remote\..*\.promisor$/.test(lower) && !FALSE.has(value.toLowerCase())) {
      refuse("incomplete-clone", key);
    }
  }
  const replaced = replaceRefs(repo);
  if (replaced === null || replaced !== "") refuse("replaced-objects", "refs/replace/");
  return config;
}

const replaceRefs = (repo) =>
  gitText(repo, ["for-each-ref", "--format=%(refname)", "refs/replace/"]);

const headCommit = (repo) => gitText(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);

function checkRevision(repo, command, options, manifest) {
  const head = headCommit(repo);
  const format = gitText(repo, ["rev-parse", "--show-object-format"]);
  if (head === null || format === null) refuse("mixed-revision", "HEAD");
  if (command === "build") {
    const named = gitText(repo, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${options.revision}^{commit}`,
    ]);
    if (named === null) refuse("mixed-revision", "--revision");
    if (named !== head) refuse("mixed-revision", "HEAD");
  } else {
    if (manifest.subject.repository.object_format !== format) {
      refuse("mixed-revision", "subject.repository.object_format");
    }
    if (manifest.subject.repository.commit !== head)
      refuse("mixed-revision", "subject.repository.commit");
  }
  const tree = gitText(repo, ["rev-parse", "--verify", "--quiet", `${head}^{tree}`]);
  if (tree === null) refuse("missing-object", "tree");
  return { commit: head, tree, format };
}

function readTree(repo, tree) {
  const run = git(repo, ["ls-tree", "-r", "-t", "-z", "--full-tree", tree]);
  if (!run.ok) refuse("missing-object", "tree");
  const entries = new Map();
  const unreadable = [];
  let at = 0;
  while (at < run.stdout.length) {
    const end = run.stdout.indexOf(0, at);
    const record = run.stdout.subarray(at, end < 0 ? run.stdout.length : end);
    at = end < 0 ? run.stdout.length : end + 1;
    const tab = record.indexOf(0x09);
    const match = /^(\d{6}) (blob|tree|commit) ([0-9a-f]+)$/.exec(
      record.subarray(0, tab < 0 ? 0 : tab).toString("latin1"),
    );
    if (!match || tab < 0) refuse("missing-object", "tree");
    const entry = { mode: match[1], type: match[2], oid: match[3] };
    let path;
    try {
      path = nameText.decode(record.subarray(tab + 1));
    } catch {
      // Decoded with replacement, two names could become one key.
      unreadable.push(entry);
      continue;
    }
    entries.set(path, entry);
  }
  const blobs = [
    ...entries,
    ...unreadable.map((e, i) => [`(a path that is not UTF-8, ${i + 1})`, e]),
  ].filter(([, e]) => e.type === "blob");
  const ids = [...new Set(blobs.map(([, e]) => e.oid))];
  const check = git(
    repo,
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    ids.join("\n") + "\n",
  );
  if (!check.ok) refuse("missing-object", "tree");
  const found = new Set(
    check.stdout
      .toString("utf8")
      .split("\n")
      .filter((line) => / blob$/.test(line))
      .map((line) => line.split(" ")[0]),
  );
  for (const [path, entry] of blobs) {
    if (!found.has(entry.oid)) refuse("missing-object", path);
  }
  return { entries, unreadable: unreadable.length > 0 };
}

function readBlobs(repo, ids) {
  const unique = [...new Set(ids)];
  const blobs = new Map();
  if (unique.length === 0) return blobs;
  const run = git(repo, ["cat-file", "--batch"], unique.join("\n") + "\n");
  if (!run.ok) refuse("missing-object", "blob");
  const out = run.stdout;
  let at = 0;
  for (const id of unique) {
    const end = out.indexOf(0x0a, at);
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(out.subarray(at, end).toString("utf8"));
    if (end < 0 || !header || header[1] !== id) refuse("missing-object", "blob");
    const size = Number(header[2]);
    blobs.set(id, out.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return blobs;
}

/**
 * Each configured filter driver's name, from `git config --list` entries.
 * @param {[string, string][]} config
 * @returns {string[]}
 */
export function filterDrivers(config) {
  const drivers = new Set();
  for (const [key] of config) {
    const match = /^filter\.(.+)\.(clean|smudge|process)$/is.exec(key);
    if (match) drivers.add(match[1]);
  }
  return [...drivers];
}

// `git status` reads the working tree's attributes, not the commit's, so every
// configured driver is emptied for it whatever the attributes name.
const status = (repo, drivers) => {
  const off = drivers.flatMap((d) =>
    ["clean", "smudge", "process"].flatMap((kind) => ["-c", `filter.${d}.${kind}=`]),
  );
  const run = git(repo, [
    ...off,
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=dirty",
  ]);
  return run.ok ? run.stdout : null;
};

function checkClean(repo, commit, entries, drivers) {
  // A name `-c` cannot carry would leave its driver unemptied.
  if (drivers.some((d) => d.includes("="))) refuse("dirty", "filter");
  const paths = [...entries].filter(([, e]) => e.type !== "tree").map(([p]) => p);
  if (drivers.length > 0 && paths.length > 0) {
    const run = git(
      repo,
      [`--attr-source=${commit}`, "check-attr", "-z", "--stdin", "filter"],
      paths.join("\0") + "\0",
    );
    if (!run.ok) refuse("dirty", "filter");
    const fields = run.stdout.toString("utf8").split("\0");
    for (let i = 0; i + 2 < fields.length; i += 3) {
      if (drivers.includes(fields[i + 2])) refuse("dirty", fields[i]);
    }
  }
  const before = status(repo, drivers);
  if (before === null) refuse("dirty", "status");
  if (before.length > 0) {
    const first = before.toString("utf8").split("\0")[0].slice(3);
    refuse("dirty", first);
  }
  return before;
}

const isFile = (e) => e?.type === "blob" && (e.mode === "100644" || e.mode === "100755");
const under = (entries, prefix) => [...entries].filter(([p]) => p.startsWith(prefix));
const filesUnder = (entries, prefix) =>
  under(entries, prefix)
    .filter(([, e]) => isFile(e))
    .map(([p]) => p)
    .sort(byCodePoint);
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

// As the CLI reads the list for deletion, so an entry `upgrade` refuses is refused here.
function parseKitOwned(bytes) {
  let text;
  try {
    text = nameText.decode(bytes);
  } catch {
    refuse("unsupported-format", "kit-owned-paths.txt");
  }
  let formatLine = null;
  const entries = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line === "" || line.startsWith("#")) continue;
    if (formatLine === null) {
      if (!line.startsWith("format-3:")) refuse("unsupported-format", "kit-owned-paths.txt");
      formatLine = line;
      continue;
    }
    let entry;
    const mapped = MAPPED_SHAPE.exec(line);
    if (mapped) {
      if (mapped[1] !== mapped[2]) refuse("unsupported-format", "kit-owned-paths.txt");
      entry = { source: `skills/${mapped[1]}/`, destination: `.agents/skills/${mapped[2]}/` };
    } else {
      entry = { source: line, destination: null };
    }
    const destination = entry.destination ?? entry.source;
    for (const path of [entry.source, destination]) {
      const parts = path.slice(0, -1).split("/");
      if (parts.some((p) => p === "." || p === ".." || p.toLowerCase() === ".git")) {
        refuse("unsupported-format", "kit-owned-paths.txt");
      }
    }
    if (!mapped && !OWNED_SHAPE.test(line)) refuse("unsupported-format", "kit-owned-paths.txt");
    if (entries.some((e) => (e.destination ?? e.source) === destination)) {
      refuse("unsupported-format", "kit-owned-paths.txt");
    }
    entries.push(entry);
  }
  if (formatLine === null || entries.length === 0)
    refuse("unsupported-format", "kit-owned-paths.txt");
  return { formatLine, entries };
}

const RELATIVE = /^(?!\/)(?!.*[*?[\]{}!\\])[^\0]+$/;

function packagePath(value) {
  if (typeof value !== "string" || !RELATIVE.test(value)) return false;
  const parts = (value.endsWith("/") ? value.slice(0, -1) : value).split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..");
}

const stringsObject = (v) => isObject(v) && Object.values(v).every((x) => typeof x === "string");

function checkPackage(entries, blobs, unreadable) {
  if (unreadable) refuse("package-rule", "a path that is not UTF-8");
  const entry = entries.get("cli/package.json");
  let pkg = null;
  if (isFile(entry)) {
    try {
      pkg = JSON.parse(utf8.decode(blobs.get(entry.oid)));
    } catch {
      refuse("package-rule", "cli/package.json");
    }
    if (!isObject(pkg)) refuse("package-rule", "cli/package.json");
    for (const key of ["name", "version"]) {
      if (typeof pkg[key] !== "string" || pkg[key] === "") refuse("package-rule", key);
    }
    if (!stringsObject(pkg.engines)) refuse("package-rule", "engines");
    if (!stringsObject(pkg.repository) || typeof pkg.repository.url !== "string") {
      refuse("package-rule", "repository.url");
    }
    for (const key of [...DEP_FIELDS, ...ENTRY_POINTS]) {
      if (Object.hasOwn(pkg, key)) refuse("package-rule", key);
    }
    if (Object.hasOwn(pkg, "scripts")) {
      if (!isObject(pkg.scripts)) refuse("package-rule", "scripts");
      for (const hook of HOOKS) {
        if (Object.hasOwn(pkg.scripts, hook)) refuse("package-rule", `scripts.${hook}`);
      }
    }
    if (Object.hasOwn(pkg, "files")) {
      if (!Array.isArray(pkg.files) || !pkg.files.every(packagePath))
        refuse("package-rule", "files");
    }
    if (Object.hasOwn(pkg, "bin")) {
      const bins =
        typeof pkg.bin === "string" ? [pkg.bin] : isObject(pkg.bin) ? Object.values(pkg.bin) : null;
      if (bins === null || !bins.every((b) => packagePath(b) && !b.endsWith("/"))) {
        refuse("package-rule", "bin");
      }
    }
  }
  for (const [path] of under(entries, "cli/").sort(([a], [b]) => byCodePoint(a, b))) {
    const name = baseName(path);
    if (
      DROPPED_NAME.test(name) ||
      (path === `cli/${name}` && DROPPED_AT_TOP.has(name)) ||
      BUILT_AT_INSTALL.test(path)
    ) {
      refuse("package-rule", path);
    }
  }
  return pkg;
}

const direct = (entries, folder, pattern) =>
  [...entries.keys()]
    .filter((p) => p.startsWith(folder) && !p.slice(folder.length).includes("/"))
    .filter((p) => pattern.test(p.slice(folder.length)))
    .sort(byCodePoint);

const WORKFLOWS = ".github/workflows/";
const WORKFLOW_NAME = /^(?:.+-reusable\.yml|publish-cli\.yml|harness-images\.yml)$/;
const CALLER_NAME = /^.+-caller\.yml$/;
const FACTORY = "examples/factory/";
const IMAGES = "docker/harness-images/";
const DOCKERFILE = /^(.+)\.Dockerfile$/;
const ADAPTERS = "cli/src/harness/";
const IMAGE_SCRIPT = `${IMAGES}image.mjs`;

function readPaths(kitOwned) {
  return {
    trees: ["cli/", ...(kitOwned?.entries.map((e) => e.source) ?? [])],
    files: ["kit-owned-paths.txt", ".nvmrc", IMAGE_SCRIPT],
    globs: [
      [WORKFLOWS, WORKFLOW_NAME],
      ["examples/", CALLER_NAME],
      [FACTORY, /\.yml$/],
      [IMAGES, /\.Dockerfile$/],
    ],
  };
}

const reads = (paths, path) =>
  paths.trees.some((t) => path.startsWith(t)) ||
  paths.files.includes(path) ||
  paths.globs.some(
    ([folder, name]) => path.startsWith(folder) && name.test(path.slice(folder.length)),
  );

// Above a read path too: a linked folder hides what Git records under it.
function checkLinks(entries, paths) {
  const targets = [
    ...paths.trees.map((t) => t.slice(0, -1)),
    ...paths.files,
    ...paths.globs.map(([folder]) => folder.slice(0, -1)),
  ];
  const links = [...entries]
    .filter(([, e]) => e.mode === "120000" || e.mode === "160000")
    .map(([p]) => p)
    .sort(byCodePoint);
  for (const link of links) {
    const hit =
      targets.some((t) => link === t || link.startsWith(`${t}/`) || t.startsWith(`${link}/`)) ||
      paths.globs.some(
        ([folder, name]) => link.startsWith(folder) && name.test(link.slice(folder.length)),
      );
    if (hit) refuse("link-or-submodule", link);
  }
}

function needTree(entries, path) {
  const entry = entries.get(path.slice(0, -1));
  if (entry?.type !== "tree" || filesUnder(entries, path).length === 0)
    refuse("missing-component", path);
}

function needFile(entries, path) {
  if (!isFile(entries.get(path))) refuse("missing-component", path);
}

function checkComponents(entries, pkg, kitOwned) {
  needFile(entries, "cli/package.json");
  if (pkg === null) refuse("missing-component", "cli/package.json");
  for (const item of pkg.files ?? []) {
    if (item.endsWith("/")) needTree(entries, `cli/${item}`);
    else needFile(entries, `cli/${item}`);
  }
  for (const bin of binPaths(pkg)) needFile(entries, `cli/${bin}`);
  needFile(entries, "kit-owned-paths.txt");
  if (kitOwned === null) refuse("missing-component", "kit-owned-paths.txt");
  for (const entry of kitOwned.entries) needTree(entries, entry.source);
  if (!kitOwned.entries.some((e) => e.source === AGENT_RUNTIME))
    refuse("missing-component", AGENT_RUNTIME);
  needFile(entries, ".nvmrc");
  if (!direct(entries, WORKFLOWS, /-reusable\.yml$/).some((p) => isFile(entries.get(p)))) {
    refuse("missing-component", `${WORKFLOWS}*-reusable.yml`);
  }
  if (!direct(entries, IMAGES, DOCKERFILE).some((p) => isFile(entries.get(p)))) {
    refuse("missing-component", `${IMAGES}*.Dockerfile`);
  }
  needFile(entries, IMAGE_SCRIPT);
  for (const path of [
    ...direct(entries, WORKFLOWS, WORKFLOW_NAME),
    ...direct(entries, IMAGES, DOCKERFILE),
  ]) {
    needFile(entries, path);
  }
  for (const path of [
    ...direct(entries, "examples/", CALLER_NAME),
    ...direct(entries, FACTORY, /\.yml$/),
  ]) {
    needFile(entries, path);
  }
}

function binPaths(pkg) {
  if (typeof pkg.bin === "string") return [pkg.bin];
  if (isObject(pkg.bin)) return [...new Set(Object.values(pkg.bin))].sort(byCodePoint);
  return [];
}

const lines = (bytes) => lenient.decode(bytes).split("\n");

function readImages(entries, blobs) {
  const dockerfiles = direct(entries, IMAGES, DOCKERFILE);
  const adapters = direct(entries, ADAPTERS, /\.mjs$/).filter((p) => isFile(entries.get(p)));
  const images = [];
  for (const path of dockerfiles) {
    const harness = DOCKERFILE.exec(baseName(path))[1];
    const adapterPath = `${ADAPTERS}${harness}.mjs`;
    const adapter = entries.get(adapterPath);
    if (!isFile(adapter)) refuse("image-record", adapterPath);
    const found = lines(blobs.get(adapter.oid))
      .map((line) => IMAGE_LINE.exec(line))
      .filter(Boolean);
    if (found.length !== 1) refuse("image-record", adapterPath);
    const from = lines(blobs.get(entries.get(path).oid))
      .map((line) => line.replace(/\r$/, ""))
      .filter((line) => /^\s*from(?:\s|$)/i.test(line));
    if (from.some((line) => !FROM_DIGEST.test(line))) refuse("image-record", path);
    images.push({
      harness,
      digest: found[0][1],
      inputs: found[0][2],
      adapter: { path: adapterPath, blob: adapter.oid },
      dockerfile: { path, blob: entries.get(path).oid },
      from,
      image_script: { path: IMAGE_SCRIPT, blob: entries.get(IMAGE_SCRIPT).oid },
      registry: "not-checked",
    });
  }
  for (const path of adapters) {
    const harness = baseName(path).slice(0, -".mjs".length);
    const marked = lines(blobs.get(entries.get(path).oid)).some((line) => IMAGE_LINE.test(line));
    if (marked && !dockerfiles.includes(`${IMAGES}${harness}.Dockerfile`))
      refuse("image-record", path);
  }
  return images.sort((a, b) => byCodePoint(a.harness, b.harness));
}

const NODE_COMMAND = /(?:^\s*|run:\s*|\$\(\s*|!\s*|\|\s*|&&\s*|;\s*)node(?:\s|$)/;
const NODE_VALUE = /^\s*(?:-\s+)?(node-version(?:-file)?):\s*(.*?)(?:\s+#.*)?$/;

/**
 * For each job of a workflow, in file order, the Node it runs on as written,
 * with `runner-default` where a `node` command comes before any setup-node.
 * @param {string} text
 * @returns {{ job: string, node: string[] }[]}
 */
export function nodeUse(text) {
  const jobs = [];
  let inJobs = false;
  let job = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (/^jobs:\s*(?:#.*)?$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (/^[^\s#]/.test(line)) {
      inJobs = false;
      job = null;
      continue;
    }
    if (!inJobs) continue;
    const key = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(line);
    if (key) {
      job = { job: key[1], node: [], setup: false, runner: false };
      jobs.push(job);
      continue;
    }
    if (job === null || /^\s*#/.test(line)) continue;
    if (/uses:\s*["']?actions\/setup-node@/.test(line)) job.setup = true;
    const value = NODE_VALUE.exec(line);
    if (value) job.node.push(value[2]);
    if (!job.setup && !job.runner && NODE_COMMAND.test(line)) {
      job.runner = true;
      job.node.push("runner-default");
    }
  }
  return jobs.map(({ job: name, node }) => ({ job: name, node }));
}

function fileEntry(entries, blobs, path) {
  const entry = entries.get(path);
  const bytes = blobs.get(entry.oid);
  return {
    path,
    type: "file",
    mode: entry.mode,
    blob: entry.oid,
    sha256: sha256(bytes),
    size: bytes.length,
  };
}

const archiveMode = (gitMode) => (gitMode === "100755" ? "0755" : "0644");

function deriveSubject(repository, entries, blobs, pkg, kitOwned, images) {
  const cliFiles = filesUnder(entries, "cli/");
  const packed = new Set(["package.json", ...binPaths(pkg)]);
  for (const item of pkg.files ?? []) {
    if (item.endsWith("/"))
      filesUnder(entries, `cli/${item}`).forEach((p) => packed.add(p.slice(4)));
    else packed.add(item);
  }
  for (const path of cliFiles) {
    const rest = path.slice(4);
    if (!rest.includes("/") && ALWAYS_PACKED.test(rest)) packed.add(rest);
  }
  const archiveExpected = [...packed].map((rest) => {
    const file = fileEntry(entries, blobs, `cli/${rest}`);
    return {
      path: `package/${rest}`,
      type: "file",
      mode: archiveMode(file.mode),
      sha256: file.sha256,
      size: file.size,
    };
  });
  const text = (path) => lenient.decode(blobs.get(entries.get(path).oid));
  return {
    repository,
    product: {
      name: pkg.name,
      version: pkg.version,
      repository: { url: pkg.repository.url },
      engines: Object.entries(pkg.engines)
        .map(([name, range]) => ({ name, range }))
        .sort((x, y) => byCodePoint(x.name, y.name)),
    },
    cli: { tree: entries.get("cli").oid, files: cliFiles.map((p) => fileEntry(entries, blobs, p)) },
    archive_expected: archiveExpected.sort((a, b) => byCodePoint(a.path, b.path)),
    archive_transformations: binPaths(pkg).map((bin) => ({
      path: `package/${bin}`,
      transformation: "bin-may-be-executable",
    })),
    kit_owned_paths: {
      blob: entries.get("kit-owned-paths.txt").oid,
      format_line: kitOwned.formatLine,
      entries: kitOwned.entries
        .map((e) => ({
          source: e.source,
          ...(e.destination === null ? {} : { destination: e.destination }),
          tree: entries.get(e.source.slice(0, -1)).oid,
          agent_runtime: e.source === AGENT_RUNTIME,
          files: filesUnder(entries, e.source).map((p) => fileEntry(entries, blobs, p)),
        }))
        .sort((a, b) => byCodePoint(a.source, b.source)),
    },
    workflows: direct(entries, WORKFLOWS, WORKFLOW_NAME).map((path) => ({
      path,
      blob: entries.get(path).oid,
      node: nodeUse(text(path)),
    })),
    callers: [...direct(entries, "examples/", CALLER_NAME), ...direct(entries, FACTORY, /\.yml$/)]
      .sort(byCodePoint)
      .map((path) => ({ path, blob: entries.get(path).oid })),
    runtime: { blob: entries.get(".nvmrc").oid, value: text(".nvmrc").trim() },
    images,
  };
}

/**
 * What the inventory rules give for one commit, from Git objects alone, so the
 * commit need not be checked out.
 * @param {string} repo
 * @param {{ object_format: string, commit: string, tree: string }} repository
 * @param {ReturnType<typeof readTree>} [read] the commit's tree, when it is read already
 * @returns {{ subject: object, blobs: Map<string, Buffer> }} the blobs by object id
 */
export function inventory(repo, repository, read = readTree(repo, repository.tree)) {
  const { entries, unreadable } = read;
  const blobs = readBlobs(
    repo,
    [...entries]
      .filter(([p, e]) => isFile(e) && (p.startsWith("cli/") || p === "kit-owned-paths.txt"))
      .map(([, e]) => e.oid),
  );
  const listed = entries.get("kit-owned-paths.txt");
  const kitOwned = isFile(listed) ? parseKitOwned(blobs.get(listed.oid)) : null;
  const pkg = checkPackage(entries, blobs, unreadable);
  const paths = readPaths(kitOwned);
  checkLinks(entries, paths);
  checkComponents(entries, pkg, kitOwned);
  const others = [...entries]
    .filter(([p, e]) => isFile(e) && !blobs.has(e.oid) && reads(paths, p))
    .map(([, e]) => e.oid);
  for (const [oid, bytes] of readBlobs(repo, others)) blobs.set(oid, bytes);
  const images = readImages(entries, blobs);
  const subject = deriveSubject(repository, entries, blobs, pkg, kitOwned, images);
  return { subject, blobs };
}

function findNpm() {
  const path = onPath("npm");
  if (path === null) return null;
  let at = dirname(realpathSync(path));
  for (let up = 0; up < 6; up++, at = dirname(at)) {
    try {
      const own = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
      if (own.name === "npm" && typeof own.version === "string")
        return { path, version: own.version };
    } catch {
      // Not npm's own folder yet: keep walking up.
    }
  }
  return null;
}

function writeTree(root, files) {
  for (const { path, mode, bytes } of files) {
    const target = join(root, path);
    if (path.split("/").some((p) => p === "" || p === "." || p === "..")) {
      refuse("pack-failed", "cli/");
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { mode });
    chmodSync(target, mode);
  }
}

// Everything npm writes stays in the temporary folder: the package, its cache,
// its configuration and its HOME.
function pack(temp, cliFiles) {
  const npm = findNpm();
  if (npm === null) refuse("pack-failed", "npm");
  const root = join(temp, "package");
  const home = join(temp, "home");
  mkdirSync(root);
  mkdirSync(home);
  writeTree(root, cliFiles);
  writeFileSync(join(temp, "userconfig"), "");
  writeFileSync(join(temp, "globalconfig"), "");
  const before = new Set(readdirSync(root));
  const run = spawnSync(
    npm.path,
    [
      "pack",
      ...NPM_PACK_OPTIONS,
      `--userconfig=${join(temp, "userconfig")}`,
      `--globalconfig=${join(temp, "globalconfig")}`,
      `--cache=${join(temp, "cache")}`,
      "--logs-max=0",
    ],
    { cwd: root, env: { PATH: SEARCH_PATH, HOME: home }, timeout: PACK_TIMEOUT },
  );
  if (run.status !== 0 || run.error) refuse("pack-failed", "npm pack");
  const added = readdirSync(root).filter((name) => !before.has(name));
  if (added.length !== 1)
    refuse("pack-failed", added.length === 0 ? "no archive" : "more than one archive");
  const name = added[0];
  const path = join(root, name);
  if (
    !/^[A-Za-z0-9._-]+\.tgz$/.test(name) ||
    !statSync(path).isFile() ||
    statSync(path).size > MAX_ARCHIVE
  ) {
    refuse("pack-failed", "archive");
  }
  return { name, bytes: readFileSync(path), npm: npm.version };
}

const differs = (detail) => refuse("archive-content-differs", detail);

function octal(header, start, length, what) {
  const field = header.subarray(start, start + length);
  if (field[0] & 0x80) differs(what);
  const text = field
    .toString("latin1")
    .replace(/[\0 ]+$/, "")
    .replace(/^ +/, "");
  if (!/^[0-7]*$/.test(text)) differs(what);
  return text === "" ? 0 : parseInt(text, 8);
}

function cString(bytes, what) {
  const end = bytes.indexOf(0);
  try {
    return nameText.decode(end < 0 ? bytes : bytes.subarray(0, end));
  } catch {
    return differs(what);
  }
}

function paxRecords(data) {
  const records = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    const digits = data.subarray(at, space).toString("latin1");
    const length = Number(digits);
    // npm's reader takes only a decimal length, and splits records on newlines.
    if (space < 0 || !/^[1-9][0-9]*$/.test(digits) || at + length > data.length) {
      differs("pax header");
    }
    const record = data.subarray(space + 1, at + length);
    if (record.indexOf(0x0a) !== record.length - 1) differs("pax header");
    const text = cString(record.subarray(0, -1), "pax header");
    const eq = text.indexOf("=");
    if (eq < 0) differs("pax header");
    records[text.slice(0, eq)] = text.slice(eq + 1);
    at += length;
  }
  return records;
}

/**
 * The entries of a gzipped tar archive, read as data in memory. A pax or
 * long-name header belongs to the entry after it; any other kind refuses.
 * @param {Uint8Array} archive
 * @returns {{ path: string, kind: "file" | "directory", mode: number, bytes: Buffer }[]}
 */
export function readArchive(archive) {
  if (archive.length > MAX_ARCHIVE) differs("archive size");
  let tar;
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_TAR });
  } catch {
    differs("archive");
  }
  const entries = [];
  let at = 0;
  let pax = null;
  let longName = null;
  for (;;) {
    if (at + 512 > tar.length) differs("truncated");
    const header = tar.subarray(at, at + 512);
    // npm's tar reader ends only at two zero blocks, and reads on after one.
    if (header.every((b) => b === 0)) {
      if (tar.length - at < 1024 || tar.subarray(at).some((b) => b !== 0)) differs("end");
      break;
    }
    // Another magic or version makes npm's reader ignore the prefix field.
    if (header.subarray(257, 265).toString("latin1") !== "ustar\x0000") differs("header");
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (octal(header, 148, 8, "checksum") !== sum) differs("checksum");
    const type = String.fromCharCode(header[156]);
    let size = octal(header, 124, 12, "size");
    if (pax?.size !== undefined && type !== "x" && type !== "L") {
      if (!/^\d+$/.test(pax.size)) differs("pax header");
      size = Number(pax.size);
    }
    at += 512;
    if (!Number.isSafeInteger(size) || at + size > tar.length) differs("truncated");
    const bytes = Buffer.from(tar.subarray(at, at + size));
    at += Math.ceil(size / 512) * 512;
    if (at > tar.length) differs("truncated");
    if (type === "x" || type === "L") {
      if (size > MAX_HEADER_DATA || (type === "x" ? pax : longName) !== null)
        differs("extended header");
      if (type === "x") pax = paxRecords(bytes);
      else longName = cString(bytes, "long name");
      continue;
    }
    const name = cString(header.subarray(0, 100), "name");
    const prefix = cString(header.subarray(345, 500), "name");
    const path = pax?.path ?? longName ?? (prefix === "" ? name : `${prefix}/${name}`);
    pax = null;
    longName = null;
    if (type !== "0" && type !== "\0" && type !== "5") differs(path);
    entries.push({
      path,
      kind: type === "5" ? "directory" : "file",
      mode: octal(header, 100, 8, "mode") & 0o7777,
      bytes,
    });
    if (entries.length > MAX_ENTRIES) differs("entries");
  }
  if (pax !== null || longName !== null) differs("extended header");
  return entries;
}

const modeText = (mode) => mode.toString(8).padStart(4, "0");

/**
 * Compares a packed archive with `archive_expected`, allowing only the
 * transformations named. Throws a Refusal `archive-content-differs`.
 * @param {Uint8Array} archive
 * @param {{ path: string, mode: string, sha256: string, size: number }[]} expected
 * @param {{ path: string, transformation: string }[]} transformations
 * @returns {{ path: string, mode: string }[]} each file whose mode differs, with its mode
 */
export function compareArchive(archive, expected, transformations) {
  const want = new Map(expected.map((e) => [e.path, e]));
  const executable = new Set(
    transformations.filter((t) => t.transformation === "bin-may-be-executable").map((t) => t.path),
  );
  const folders = new Set();
  for (const { path } of expected) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  const seen = new Set();
  const modes = [];
  for (const entry of readArchive(archive)) {
    const path = entry.kind === "directory" ? entry.path.replace(/\/+$/, "") : entry.path;
    const parts = path.split("/");
    if (parts[0] !== "package" || parts.some((p) => p === "" || p === "." || p === ".."))
      differs(path);
    if (seen.has(path)) differs(path);
    seen.add(path);
    if (entry.kind === "directory") {
      if (!folders.has(path)) differs(path);
      continue;
    }
    const file = want.get(path);
    if (
      file === undefined ||
      entry.bytes.length !== file.size ||
      sha256(entry.bytes) !== file.sha256
    ) {
      differs(path);
    }
    const mode = parseInt(file.mode, 8);
    if (entry.mode === mode) continue;
    if (executable.has(path) && entry.mode === (mode | 0o111))
      modes.push({ path, mode: modeText(entry.mode) });
    else differs(path);
  }
  for (const { path } of expected) {
    if (!seen.has(path)) differs(path);
  }
  return modes.sort((a, b) => byCodePoint(a.path, b.path));
}

/**
 * What the end-of-run recheck compares, with `drivers` emptied for `status`.
 * @param {string} repo
 * @param {string[]} [drivers]
 */
export function snapshot(repo, drivers = []) {
  return {
    head: headCommit(repo),
    status: status(repo, drivers),
    replace: replaceRefs(repo),
    drivers,
  };
}

/**
 * Refuses `revision-moved` when `HEAD`, the status or `refs/replace/` differ
 * from `before`.
 * @param {string} repo
 * @param {{ head: string, status: Buffer, replace: string, drivers: string[] }} before
 */
export function recheck(repo, before) {
  const now = snapshot(repo, before.drivers);
  if (now.head === null || now.head !== before.head) refuse("revision-moved", "HEAD");
  if (now.status === null || !now.status.equals(before.status)) refuse("revision-moved", "status");
  if (now.replace === null || now.replace !== before.replace)
    refuse("revision-moved", "refs/replace/");
}

function builderCommit() {
  const folder = dirname(SCRIPT);
  const top = topFolder(folder);
  // A copy in an ignored folder leaves the checkout around it clean.
  if (top === null || SCRIPT !== join(top, LOADED[0])) return null;
  const drivers = filterDrivers(configEntries(top) ?? []);
  if (drivers.some((d) => d.includes("="))) return null;
  const clean = status(top, drivers);
  if (clean === null || clean.length > 0) return null;
  // `git status` takes a file marked assume-unchanged or skip-worktree as unchanged.
  const listed = git(top, ["ls-files", "-v", "-z"]);
  if (!listed.ok) return null;
  if (
    listed.stdout
      .toString("latin1")
      .split("\0")
      .some((record) => /^[a-zS] /.test(record))
  )
    return null;
  const commit = headCommit(top);
  // An ignored file, an attribute or a restored time can hide a difference
  // from status, so the loaded files are compared byte for byte.
  const own = LOADED.every((path, i) => {
    const held = git(top, ["cat-file", "blob", `${commit}:${path}`]);
    return held.ok && held.stdout.equals(STARTED[i]);
  });
  return own ? commit : null;
}

function firstDifference(a, b, path) {
  if (isObject(a) && isObject(b)) {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(byCodePoint)) {
      const found = firstDifference(a[key], b[key], `${path}.${key}`);
      if (found !== null) return found;
    }
    return null;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const found = firstDifference(a[i], b[i], `${path}[${i}]`);
      if (found !== null) return found;
    }
    return null;
  }
  return a === b ? null : path;
}

/**
 * Runs `build` or `reproduce`. `hooks.beforeRecheck` exists for the suites
 * alone; no command-line option reaches it.
 * @param {string[]} argv
 * @param {{ beforeRecheck?: () => void }} [hooks]
 * @returns {string[]} the lines to print
 */
export function execute(argv, hooks = {}) {
  const { command, options } = parseArgs(argv);
  const usage = checkUsage(options);
  const manifest = command === "reproduce" ? readManifest(options.manifest) : null;
  const repo = usage.checkout;
  const config = checkRepository(repo);
  const { commit, tree, format } = checkRevision(repo, command, options, manifest);
  const { entries, unreadable } = readTree(repo, tree);
  const drivers = filterDrivers(config);
  const cleanStatus = checkClean(repo, commit, entries, drivers);
  const before = { head: commit, status: cleanStatus, replace: "", drivers };

  const { subject, blobs } = inventory(
    repo,
    { object_format: format, commit, tree },
    {
      entries,
      unreadable,
    },
  );

  const temp = mkdtempSync(join(tmpdir(), "candidate-manifest-"));
  let packed;
  let modes;
  try {
    const cliFiles = filesUnder(entries, "cli/").map((p) => ({
      path: p.slice(4),
      mode: entries.get(p).mode === "100755" ? 0o755 : 0o644,
      bytes: blobs.get(entries.get(p).oid),
    }));
    packed = pack(temp, cliFiles);
    modes = compareArchive(packed.bytes, subject.archive_expected, subject.archive_transformations);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const builder = builderCommit();
  hooks.beforeRecheck?.();
  recheck(repo, before);

  const build = {
    builder: { commit: builder, from_candidate: builder === commit },
    tools: { node: process.versions.node, npm: packed.npm, git: usage.gitVersion },
    archive: {
      file: packed.name,
      size: packed.bytes.length,
      sha256: sha256(packed.bytes),
      sha512: `sha512-${createHash("sha512").update(packed.bytes).digest("base64")}`,
      modes,
    },
  };
  const result = { version: 1, subject, build };
  if (manifestProblem(result) !== null)
    throw new Error(`the built manifest breaks its schema at ${manifestProblem(result)}`);
  const subjectDigest = sha256(serialise(subject));
  const report = [`subject sha256: ${subjectDigest}`, `archive sha256: ${build.archive.sha256}`];

  if (command === "reproduce") {
    const key = firstDifference(manifest.subject, subject, "subject");
    // An equal subject means equal `archive_expected`, which the new archive
    // has already matched.
    if (key !== null) refuse("not-reproduced", key);
    const was = manifest.build;
    report.push(
      was.archive.sha256 === build.archive.sha256
        ? "archive digest: same"
        : `archive digest: differs: manifest ${was.archive.sha256} (${toolsText(was.tools)}), ` +
            `now ${build.archive.sha256} (${toolsText(build.tools)})`,
    );
    writeOut(usage.out, [[packed.name, packed.bytes]]);
    return report;
  }
  writeOut(usage.out, [
    [MANIFEST_FILE, serialise(result)],
    [packed.name, packed.bytes],
  ]);
  return report;
}

const toolsText = (tools) => `node ${tools.node}, npm ${tools.npm}, git ${tools.git}`;

function writeOut(out, files) {
  const written = [];
  try {
    for (const [name, bytes] of files) {
      const target = join(out, name);
      writeFileSync(target, bytes, { flag: "wx", mode: 0o644 });
      written.push(target);
    }
  } catch (e) {
    for (const target of written) rmSync(target, { force: true });
    throw e;
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === SCRIPT) {
  try {
    for (const line of execute(process.argv.slice(2))) console.log(line);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(e.message);
    process.exitCode = 1;
  }
}
