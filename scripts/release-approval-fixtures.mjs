// Made-up approval sets for the release-approval suites. The clone is a
// temporary repository whose first commit holds the tool and the verifier, so
// that the verifier's commit can come before a made-up release in it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SKIP as BUILDER_SKIP, git as fixtureGit } from "./candidate-manifest-fixtures.mjs";
import { serialise } from "./candidate-manifest.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

export const SKIP =
  process.platform === "linux" ? BUILDER_SKIP : "the tool runs on Linux and refuses elsewhere";

/** Every file the tool imports or reads, itself first. */
export const TOOL_FILES = [
  "scripts/release-approval.mjs",
  "scripts/release-approval.schema.json",
  "scripts/release-publication-record.schema.json",
  "scripts/verify-cli-package.mjs",
  "scripts/cli-package-expected.schema.json",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "cli/src/harness/custom/schema.mjs",
];

export const VERIFIER_PATHS = [
  "cli/src/harness/custom/schema.mjs",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "scripts/cli-package-expected.schema.json",
  "scripts/verify-cli-package.mjs",
];
export const SET_FILES = [
  "approval.json",
  "expected.json",
  ...VERIFIER_PATHS.map((path) => `verifier/${path}`),
];

export const NAME = "@mnaimfaizy/agent-kit";
export const VERSION = "7.1.0-beta.1";
export const TAG = `v${VERSION}`;
export const APPROVER = "made-up-login";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digestOf = (text) => sha256(Buffer.from(text));
const integrityOf = (text) => `sha512-${createHash("sha512").update(text).digest("base64")}`;

process.setMaxListeners(0);

export function scratchFolder() {
  const root = mkdtempSync(join(tmpdir(), "ra-"));
  // Not a test hook: a failing test would leave its folder behind.
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  return root;
}

const homeOf = (root) => join(root, "home");
export const git = ({ root, repo }, ...args) =>
  fixtureGit(repo, args, { home: homeOf(root) }).trim();

/** The tool's clone: the verifier's commit, a candidate, a release and a later commit. */
export function makeClone() {
  const root = scratchFolder();
  const repo = join(root, "repo");
  for (const path of TOOL_FILES) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(repo, path));
  }
  const clone = { root, repo };
  git(clone, "init", "-q");
  const commit = (name) => {
    writeFileSync(join(repo, "README.md"), `${name}\n`);
    git(clone, "add", "-A");
    git(clone, "commit", "-q", "-m", name);
    return git(clone, "rev-parse", "HEAD");
  };
  const commits = {};
  for (const name of ["verifier", "candidate", "release", "later"]) commits[name] = commit(name);
  const tree = git(clone, "rev-parse", `${commits.release}^{tree}`);
  // The same files as the verifier's commit, but with no history in common.
  commits.other = git(clone, "commit-tree", `${commits.verifier}^{tree}`, "-m", "other");
  return { ...clone, commits, tree };
}

/** `clone` with a repository of its own, for a test that changes it. */
export function copyOf(clone) {
  const root = scratchFolder();
  const repo = join(root, "repo");
  cpSync(clone.repo, repo, { recursive: true, verbatimSymlinks: true });
  return { ...clone, root, repo };
}

/** The expected identity of the made-up release. */
export const identityOf = ({ commits, tree }) => ({
  version: 1,
  kind: "release",
  product: { name: NAME, version: VERSION, engines: [{ name: "node", range: ">=22" }] },
  tag: TAG,
  repository: { object_format: "sha1", commit: commits.release, tree },
  archive: { sha256: digestOf("archive"), sha512: integrityOf("archive") },
  archive_expected: [
    {
      path: "package/package.json",
      type: "file",
      mode: "0644",
      sha256: digestOf("a file"),
      size: 6,
    },
  ],
  archive_transformations: [],
});

/**
 * The files of a set by path. `identity` and `approval` change a value, and
 * the approval's digests follow the first; `files` replaces bytes, and `null`
 * leaves a file out.
 */
export function setOf(clone, { identity, approval, files = {} } = {}) {
  const expected = identityOf(clone);
  identity?.(expected);
  const held = { "expected.json": serialise(expected) };
  for (const path of VERIFIER_PATHS) held[`verifier/${path}`] = readFileSync(join(REPO, path));
  const value = {
    version: 1,
    kind: "release-approval",
    product: { name: NAME, version: VERSION },
    release_commit: clone.commits.release,
    expected_sha256: sha256(held["expected.json"]),
    publication_record_sha256: digestOf("record"),
    verifier: {
      commit: clone.commits.verifier,
      files: VERIFIER_PATHS.map((path) => ({ path, sha256: sha256(held[`verifier/${path}`]) })),
    },
    approver: APPROVER,
    state: "approved",
    signature: null,
    expires: null,
    use: null,
  };
  approval?.(value);
  held["approval.json"] = serialise(value);
  return Object.fromEntries(Object.entries({ ...held, ...files }).filter(([, bytes]) => bytes));
}

/** Writes a set into `folder`, or into a new one under `root`. */
export function writeSet(root, files, folder = join(mkdtempSync(join(root, "set-")), "set")) {
  mkdirSync(folder, { recursive: true });
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), bytes);
  }
  return folder;
}

export const DARWIN = [
  "--import",
  "data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})",
];

/** Runs the tool of `clone`, and checks that no temporary folder is left. */
export function runTool(clone, args, { path, cwd, env = {}, nodeArgs = [], blocks } = {}) {
  const command = [process.execPath, ...nodeArgs, join(clone.repo, TOOL_FILES[0]), ...args];
  // `blocks` limits every file the run writes, in units of 512 bytes.
  if (blocks) command.unshift("sh", "-c", `ulimit -f ${blocks}; exec "$@"`, "sh");
  const run = spawnSync(command[0], command.slice(1), {
    cwd: cwd ?? clone.root,
    env: { PATH: path ?? process.env.PATH, HOME: homeOf(clone.root), ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  const left = readdirSync("/tmp").filter((name) =>
    name.startsWith(`release-approval-${run.pid}-`),
  );
  assert.deepEqual(left, [], "a temporary folder is left");
  return run;
}

/** Checks that `run` is this refusal and nothing else. */
export function checkRefusal(run, line) {
  assert.equal(run.stderr, `refused: ${line}\n`);
  assert.equal(run.stdout, "");
  assert.equal(run.status, line.startsWith("usage: ") ? 2 : 1);
}

/** Runs the tool, which must pass, and returns its lines. */
export function expectPass(clone, args, how) {
  const run = runTool(clone, args, how);
  assert.equal(run.stderr, "");
  assert.equal(run.status, 0);
  return run.stdout.split("\n").slice(0, -1);
}

export const expectRefusal = (clone, line, args, how) =>
  checkRefusal(runTool(clone, args, how), line);

/** `check` of one set, as `setOf` changes it. */
export const passes = (clone, change, ...more) =>
  expectPass(clone, ["check", writeSet(clone.root, setOf(clone, change)), ...more]);
export const refused = (clone, line, change, ...more) =>
  expectRefusal(clone, line, ["check", writeSet(clone.root, setOf(clone, change)), ...more]);

/** Where the caller's PATH finds a program. */
export const realTool = (name) =>
  spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();

/** Every path in `folder`, with the digest of each file. */
export function contentsOf(folder) {
  const found = {};
  const walk = (rel) => {
    for (const entry of readdirSync(join(folder, rel), { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else found[path] = sha256(readFileSync(join(folder, path)));
    }
  };
  walk("");
  return found;
}

const line = (identity, commit) => ({
  version: 1,
  expected_sha256: sha256(serialise(identity)),
  kind: "release",
  product: { name: NAME, version: VERSION },
  archive: { sha256: identity.archive.sha256 },
  prefix: "/made/up",
  package_root: `/made/up/lib/node_modules/${NAME}`,
  commands: [],
  installed: digestOf("installed"),
  tools: {
    node: { path: "/made/up/node", version: "v22.0.0", sha256: digestOf("node") },
    npm: { path: "/made/up/npm", version: "10.0.0" },
  },
  verifier: { commit, from_expected: false },
});

/** A Publication record of the made-up release, whose values agree. */
export function recordOf(clone, identity = identityOf(clone)) {
  const { commits } = clone;
  const archive = identity.archive;
  const publication = {
    version: 1,
    tool: { commit: commits.verifier },
    tag: { name: TAG, object: "a".repeat(40) },
    candidate: { commit: commits.candidate, tree: "b".repeat(40) },
    prepared: { commit: commits.release, tree: clone.tree },
    prepared_archive: archive,
    published_archive: { ...archive, modes: [] },
    digest: "same",
    reason: "none",
    run_url: "https://github.com/mnaimfaizy/agent-kit/actions/runs/1234567/attempts/2",
    gh: { version: "2.102.0", sha256: digestOf("gh") },
    registry_sha256: digestOf("registry"),
    attestations_sha256: digestOf("attestations"),
    trusted_root_sha256: digestOf("trusted root"),
    preparation_sha256: digestOf("preparation"),
    prepared_manifest_sha256: digestOf("manifest"),
    expected_sha256: sha256(serialise(identity)),
  };
  return {
    version: 1,
    tool: { commit: commits.verifier },
    publication,
    publication_sha256: sha256(serialise(publication)),
    archive_install: line(identity, commits.verifier),
    registry_install: line(identity, null),
    qualification_sha256: digestOf("qualification"),
  };
}

/**
 * The options of `make`. `identity` and `record` change a value before the
 * digests that name it are made; `late` changes the record after that.
 */
export function makeOptions(clone, { identity, record, late, bytes = {}, options } = {}) {
  const files = mkdtempSync(join(clone.root, "given-"));
  const expected = identityOf(clone);
  identity?.(expected);
  const value = recordOf(clone, expected);
  record?.(value);
  value.publication_sha256 = sha256(serialise(value.publication));
  late?.(value);
  const held = { record: serialise(value), expected: serialise(expected), ...bytes };
  const given = {};
  for (const [name, content] of Object.entries(held)) {
    given[name] = join(files, `${name}.json`);
    writeFileSync(given[name], content);
  }
  const out = join(files, "out");
  mkdirSync(out);
  const all = {
    ...given,
    "record-sha256": sha256(held.record),
    "verifier-commit": clone.commits.verifier,
    approver: APPROVER,
    out,
    ...options,
  };
  for (const name of Object.keys(all)) if (all[name] === null) delete all[name];
  return all;
}

export const makeArgs = (options) => [
  "make",
  ...Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]),
];

/** Runs `make`, checks the whole refusal, and that it leaves nothing. */
export function expectUnmade(clone, line, change, how) {
  const options = makeOptions(clone, change);
  expectRefusal(clone, line, makeArgs(options), how);
  if (change?.options?.out === undefined) assert.deepEqual(readdirSync(options.out), []);
}
