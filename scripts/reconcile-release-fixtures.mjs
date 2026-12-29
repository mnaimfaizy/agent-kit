// Made-up releases for the reconcile-release suites. The real `prepare` of
// scripts/release.py writes each one in a temporary clone of a temporary
// origin, and the tool and the builder run from a clean checkout of their own.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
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
import { gunzipSync, gzipSync } from "node:zlib";

import { readArchive, serialise } from "./candidate-manifest.mjs";
import {
  SKIP as BUILDER_SKIP,
  PACKAGE,
  baseFiles,
  git as fixtureGit,
  writeFiles,
} from "./candidate-manifest-fixtures.mjs";
import { craftArchive } from "./verify-cli-package-fixtures.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

export const SKIP =
  process.platform === "linux" ? BUILDER_SKIP : "the tool runs on Linux and refuses elsewhere";

/** Every file the tool imports, reads or runs, itself first. */
export const TOOL_FILES = [
  "scripts/reconcile-release.mjs",
  "scripts/prepare_result.py",
  "scripts/release.py",
  "scripts/verify_release_snapshot.py",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "scripts/release-explanation.schema.json",
  "scripts/release-preparation.schema.json",
  "scripts/release-publication.schema.json",
  "scripts/release-publication-record.schema.json",
  "scripts/cli-package-expected.schema.json",
  "cli/src/harness/custom/schema.mjs",
  "cli/src/security/repeated-key.mjs",
];

// Beside the tool in its checkout, so that both are of one revision.
const VERIFIER = "scripts/verify-cli-package.mjs";

// What `prepare` itself reads beside the files above.
const PREPARE_FILES = [
  "scripts/release.py",
  "scripts/verify_release_snapshot.py",
  "scripts/release-notes-template.md",
];

export const FROM = "v7.1.0-alpha.4";
export const TAG = "v7.1.0-beta.1";
const DATE = "2001-02-03";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const integrityOf = (bytes) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const source = (path) => readFileSync(join(REPO, path), "utf8");

/** A release tree at `from`, one file for each case `prepare` tells apart. */
export function releaseFiles(from) {
  const version = from.slice(1);
  const stable = !version.includes("-");
  const status = stable
    ? ""
    : `**Status:** pre-release (\`${version.replace(/\.\d+$/, "")}\`), for this fixture.\n\n`;
  const files = {
    ...baseFiles(),
    "cli/package.json": `${JSON.stringify({ ...PACKAGE, version }, null, 2)}\n`,
    "README.md": `# Fixture\n\n${status}Pin \`fixture@${from}\`.\n`,
    "CHANGELOG.md":
      "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A made-up change.\n\n" +
      `## [${version}] - 2001-01-01\n\n- An older made-up change.\n`,
    [`release-notes/${from}.md`]: `# ${from}\n\nOlder notes.\n`,
    "docs/guide.md":
      `# Guide\n\nUse \`fixture@${from}\`, e.g. \`${from}\`.\n` +
      `The \`${version}\` line is prose.\n` +
      `Upgrade from \`${from}\` or earlier by hand.\n` +
      `The tag fixture@${from} is broken.\n` +
      `First shipped in fixture@${from}. <!-- release:history -->\n\n` +
      `## Broken releases\n\n- fixture@${from}\n\n## Next\n\nAgain fixture@${from}.\n`,
    "docs/windows.md": Buffer.from(`\ufeffPin fixture@${from}\r\nand no more.\r\n`),
    "docs/adr/0001-made-up.md": `Decided at fixture@${from}.\n`,
    "tools/pin.test.mjs": `export const pin = "fixture@${from}";\n`,
    "package-lock.json": `{ "version": "${version}" }\n`,
    "assets/pin.bin": Buffer.from(`\0\x01fixture@${from}\xff`, "latin1"),
    "docs/latest.md": { link: `guide-${from}.md` },
    "scripts/release-snapshot-manifest.txt": "README.md\ncli/\ndocs/guide.md\n",
  };
  for (const path of PREPARE_FILES) files[path] = source(path);
  return files;
}

/** Files that `prepare` rewrites pins in, for any `from`. */
export const PINNED = ["README.md", "cli/package.json", "docs/guide.md", "docs/windows.md"];

/** Where the caller's PATH finds a program. */
export const realTool = (name) =>
  spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();

export function program(path, text, first = "#!/bin/sh\n") {
  writeFileSync(path, `${first}${text}\n`, { mode: 0o755 });
  return path;
}

process.setMaxListeners(0);

function scratchFolder() {
  const root = mkdtempSync(join(tmpdir(), "rr-"));
  // Not a test hook: a failing test would leave its folder behind.
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  return root;
}

const homeOf = (root) => join(root, "home");

function sandbox(root) {
  const home = homeOf(root);
  mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

/** Runs fixture git in `cwd` with the HOME of `root`; returns its trimmed output. */
export const git = (root, cwd, ...args) => fixtureGit(cwd, args, { home: homeOf(root) }).trim();

function ok(run) {
  assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
  return run.stdout;
}

/** A clean checkout holding `files` of this repository, committed once. */
export function toolCheckout(root, files = [...TOOL_FILES, VERIFIER], name = "tool") {
  const top = join(root, name);
  for (const path of files) {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(top, path));
  }
  writeFileSync(join(top, ".gitignore"), "__pycache__/\n");
  git(root, top, "init", "-q");
  git(root, top, "add", "-A");
  git(root, top, "commit", "-q", "-m", "tool");
  return top;
}

function buildManifest(root, tool, repo, commit) {
  const checkout = join(root, `at-${commit}`);
  git(root, root, "clone", "-q", "--no-checkout", repo, checkout);
  git(root, checkout, "checkout", "-q", "--detach", commit);
  const out = mkdtempSync(join(root, "built-"));
  const script = join(tool, "scripts/candidate-manifest.mjs");
  ok(
    spawnSync(
      process.execPath,
      [script, "build", "--repo", checkout, "--revision", commit, "--out", out],
      { env: sandbox(root), encoding: "utf8" },
    ),
  );
  rmSync(checkout, { recursive: true, force: true });
  const archive = readdirSync(out).find((entry) => entry.endsWith(".tgz"));
  return {
    manifest: JSON.parse(readFileSync(join(out, "candidate-manifest.json"), "utf8")),
    archive: join(out, archive),
  };
}

/**
 * One release: the candidate on `main`, what the real `prepare` made of it,
 * merged as GitHub merges, and both manifests.
 */
export function makeRelease({ from = FROM, tag = TAG, files = releaseFiles(from) } = {}) {
  const root = scratchFolder();
  const tool = toolCheckout(root);
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, root, "init", "-q", "--bare", origin);
  git(root, root, "clone", "-q", origin, repo);
  writeFiles(repo, files);
  git(root, repo, "add", "-A");
  git(root, repo, "commit", "-q", "-m", "fixture");
  git(root, repo, "tag", "-a", from, "-m", from);
  git(root, repo, "commit", "-q", "--allow-empty", "-m", "the candidate");
  git(root, repo, "push", "-q", "origin", "main", from);
  const candidate = git(root, repo, "rev-parse", "HEAD");

  const prepare = (...more) =>
    ok(
      spawnSync(
        "python3",
        ["scripts/release.py", "prepare", "--tag", tag, "--from", from, "--date", DATE, ...more],
        { cwd: repo, env: sandbox(root), encoding: "utf8" },
      ),
    );
  prepare();
  const notes = join(repo, `release-notes/${tag}.md`);
  if (!tag.includes("-alpha.")) {
    const text = readFileSync(notes, "utf8");
    assert.match(text, /TODO\(release-notes\)/);
    writeFileSync(notes, text.replaceAll("TODO(release-notes)", "Written"));
  }
  prepare("--commit", "--allow-private-email");
  assert.equal(git(root, repo, "status", "--porcelain"), "");
  git(root, repo, "switch", "-q", "main");
  git(root, repo, "merge", "-q", "--no-ff", "-m", "Merge pull request", `chore/release-${tag}`);
  git(root, repo, "push", "-q", "origin", "main");
  const prepared = git(root, repo, "rev-parse", "HEAD");
  assert.equal(git(root, repo, "rev-parse", "refs/remotes/origin/main"), prepared);

  const first = buildManifest(root, tool, repo, candidate);
  const second = buildManifest(root, tool, repo, prepared);
  return {
    root,
    tool,
    repo,
    from,
    tag,
    commits: { candidate, prepared },
    manifests: { candidate: first.manifest, prepared: second.manifest },
    archive: second.archive,
  };
}

/** `release` with a repository of its own, for a test that changes it. */
export function copyOf(release) {
  const root = scratchFolder();
  const repo = join(root, "repo");
  cpSync(release.repo, repo, { recursive: true, verbatimSymlinks: true });
  const own = ["manifests", "preparation", "registry", "attestations"].map((key) => [
    key,
    structuredClone(release[key]),
  ]);
  const gh = release.gh && standIn(root);
  return { ...release, root, repo, gh, ...Object.fromEntries(own) };
}

/**
 * A new commit in `release.repo` with the tree of `from` after `files` are
 * written; `null` removes a path.
 */
export function commitOn(release, from, files, parents = [from]) {
  const { root, repo } = release;
  const work = mkdtempSync(join(root, "work-"));
  const at = join(work, "tree");
  git(root, repo, "worktree", "add", "-q", "--detach", at, from);
  for (const path of Object.keys(files)) rmSync(join(at, path), { recursive: true, force: true });
  writeFiles(at, files);
  git(root, at, "add", "-A");
  const tree = git(root, at, "write-tree");
  git(root, repo, "worktree", "remove", "--force", at);
  const commit = git(
    root,
    repo,
    "commit-tree",
    tree,
    ...parents.flatMap((parent) => ["-p", parent]),
    "-m",
    "made up",
  );
  return { commit, tree };
}

/**
 * A new commit on `from` with one more line of `git ls-tree` in `folder`, for a
 * tree that no working tree can give.
 */
export function commitWithEntry(release, from, folder, line, parents = [from]) {
  const { root, repo } = release;
  const write = (lines) =>
    fixtureGit(repo, ["mktree"], { home: homeOf(root), input: `${lines.join("\n")}\n` }).trim();
  const build = (tree, names) => {
    const lines = git(root, repo, "ls-tree", tree).split("\n").filter(Boolean);
    if (names.length === 0) return write([...lines, line]);
    const [name, ...rest] = names;
    const own = lines.find((entry) => entry.endsWith(`\t${name}`));
    const inner = build(own.split(/\s/)[2], rest);
    return write([...lines.filter((entry) => entry !== own), `040000 tree ${inner}\t${name}`]);
  };
  const tree = build(`${from}^{tree}`, folder.split("/").filter(Boolean));
  const more = parents.flatMap((parent) => ["-p", parent]);
  return { commit: git(root, repo, "commit-tree", tree, ...more, "-m", "made up"), tree };
}

/** The line of an empty folder, which only a tree made by hand can hold. */
export function emptyFolder({ root, repo }, name) {
  const empty = git(root, repo, "hash-object", "-t", "tree", "-w", "/dev/null");
  return `040000 tree ${empty}\t${name}`;
}

/** Points one manifest of `release` at another commit, by hand. */
export function renamed(release, which, { commit, tree }) {
  Object.assign(release.manifests[which].subject.repository, { commit, tree });
  if (which === "prepared") {
    git(release.root, release.repo, "update-ref", "refs/remotes/origin/main", commit);
  }
}

/**
 * Puts `files` on top of the prepared commit. Only the commit and tree of the
 * manifest follow, so a file that its subject covers needs `rebuilt`.
 */
export function changePrepared(release, files) {
  const from = release.manifests.prepared.subject.repository.commit;
  renamed(release, "prepared", commitOn(release, from, files));
}

/** Builds one manifest again at the commit it names now, the second with its archive. */
export function rebuilt(release, which = "prepared") {
  const { commit } = release.manifests[which].subject.repository;
  const { manifest, archive } = buildManifest(release.root, release.tool, release.repo, commit);
  release.manifests[which] = manifest;
  if (which === "prepared") release.archive = archive;
}

/** The mode and blob of a path in a commit, or null. */
export function sideOf({ root, repo }, commit, path) {
  const text = git(root, repo, "ls-tree", commit, "--", path);
  if (!/^\d+ (?:blob|commit) /.test(text)) return null;
  const [mode, , blob] = text.split(/\s/);
  return { mode, blob };
}

/** An entry of --explained that is right for `path` as `release` is now. */
export function entryFor(release, path, change = {}) {
  const [old, next] = ["candidate", "prepared"].map((which) =>
    sideOf(release, release.manifests[which].subject.repository.commit, path),
  );
  return { path, old, new: next, reason: "Made up.", evidence: ["A made-up run."], ...change };
}

export const explain = (...entries) => ({ version: 1, entries });

/** The options of a run, each file written new and given with its own digest. */
export function optionsOf(release, change = {}) {
  const files = mkdtempSync(join(release.root, "given-"));
  const given = {};
  for (const which of ["candidate", "prepared"]) {
    const bytes = change[`${which}Bytes`] ?? serialise(release.manifests[which]);
    const path = join(files, `${which}.json`);
    writeFileSync(path, bytes);
    given[`${which}-manifest`] = path;
    given[`${which}-manifest-sha256`] = sha256(bytes);
  }
  if (change.explained !== undefined) {
    const { explained } = change;
    const isText = typeof explained === "string" || Buffer.isBuffer(explained);
    const bytes = isText ? explained : JSON.stringify(explained, null, 2);
    given.explained = join(files, "explained.json");
    writeFileSync(given.explained, bytes);
    given["explained-sha256"] = sha256(bytes);
  }
  const out = join(files, "out");
  mkdirSync(out);
  const options = {
    repo: release.repo,
    tag: release.tag,
    from: release.from,
    ...given,
    archive: release.archive,
    "archive-sha256": sha256(readFileSync(release.archive)),
    out,
    ...change.options,
  };
  for (const name of Object.keys(options)) if (options[name] === null) delete options[name];
  return options;
}

export const argsOf = (options, command = "prepared") => [
  command,
  ...Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]),
];

/** Runs the tool from its clean checkout, with a temporary folder of its own. */
export function runTool(release, args, { path, cwd, tool = release.tool, env = {}, blocks } = {}) {
  const temp = mkdtempSync(join(release.root, "temp-"));
  const command = [process.execPath, join(tool, TOOL_FILES[0]), ...args];
  // `blocks` limits every file the run writes, in units of 512 bytes.
  if (blocks) command.unshift("sh", "-c", `ulimit -f ${blocks}; exec "$@"`, "sh");
  const run = spawnSync(command[0], command.slice(1), {
    cwd: cwd ?? release.root,
    env: {
      PATH: path ?? process.env.PATH,
      HOME: homeOf(release.root),
      GIT_CONFIG_NOSYSTEM: "1",
      TMPDIR: temp,
      ...env,
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.deepEqual(readdirSync(temp), [], "a temporary folder is left");
  return run;
}

/** Runs `prepared` and checks the whole refusal, and that it leaves nothing. */
export function expectRefusal(release, line, { options, ...change } = {}, run = {}) {
  const given = optionsOf(release, { ...change, options });
  const done = checkRefusal(runTool(release, argsOf(given), run), line);
  if (options?.out === undefined) assert.deepEqual(readdirSync(given.out), []);
  return done;
}

/** Checks that `done` is this refusal and nothing else. */
export function checkRefusal(done, line) {
  assert.equal(done.stderr, `refused: ${line}\n`);
  assert.equal(done.stdout, "");
  assert.equal(done.status, line.startsWith("usage: ") ? 2 : 1);
  return done;
}

/** Runs `prepared`, which must pass; returns what it wrote and printed. */
export function expectPass(release, { options, ...change } = {}, run = {}) {
  const given = optionsOf(release, { ...change, options });
  const done = runTool(release, argsOf(given), run);
  assert.equal(done.stderr, "");
  assert.equal(done.status, 0);
  assert.deepEqual(readdirSync(given.out), ["preparation.json"]);
  const bytes = readFileSync(join(given.out, "preparation.json"));
  const preparation = JSON.parse(bytes.toString("utf8"));
  assert.ok(serialise(preparation).equals(bytes), "canonical bytes");
  const lines = done.stdout.split("\n").slice(0, -1);
  assert.ok(lines.includes(`preparation.json sha256: ${sha256(bytes)}`));
  const classes = Object.fromEntries(preparation.paths.map((item) => [item.path, item.class]));
  return { preparation, lines, classes, options: given };
}

/**
 * `release` prepared, cut and published: the real `prepared` writes
 * preparation.json, the tag is fetched from origin, and every answer is made up.
 */
export function publish(release) {
  const { root, repo, tag, commits } = release;
  const { preparation } = expectPass(release);
  git(root, repo, "tag", "-a", "-m", tag, tag, commits.prepared);
  git(root, repo, "push", "-q", "origin", `refs/tags/${tag}`);
  git(root, repo, "tag", "-d", tag);
  git(root, repo, "fetch", "-q", "origin", `refs/tags/${tag}:refs/tags/${tag}`);

  const archive = readFileSync(release.archive);
  const publishedArchive = join(root, "published.tgz");
  writeFileSync(publishedArchive, archive);
  const { name, version } = release.manifests.prepared.subject.product;
  return {
    ...release,
    preparation,
    publishedArchive,
    gh: standIn(root),
    registry: {
      name,
      version,
      description: "Made up.",
      dist: {
        integrity: integrityOf(archive),
        shasum: createHash("sha1").update(archive).digest("hex"),
        tarball: "https://registry.example.invalid/fixture.tgz",
        fileCount: release.manifests.prepared.subject.archive_expected.length,
        unpackedSize: 1,
      },
    },
    attestations: {
      attestations: [
        { predicateType: "https://example.invalid/publish/v0.1", bundle: { mediaType: "made up" } },
        { predicateType: PROVENANCE, bundle: { mediaType: "made up", dsseEnvelope: {} } },
      ],
    },
  };
}

const PROVENANCE = "https://slsa.dev/provenance/v1";

// Told what to do by a file beside itself, because the tool hands on no
// variable; what each call was given goes into a file of its own there.
const STAND_IN = `#!${process.execPath}
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const holds = {};
for (const name of fs.readdirSync(".").sort()) {
  const info = fs.lstatSync(name);
  const mode = (info.mode & 0o7777).toString(8);
  holds[name] = info.isDirectory()
    ? { mode, entries: fs.readdirSync(name) }
    : { mode, sha256: createHash("sha256").update(fs.readFileSync(name)).digest("hex") };
}
const which = args[0] === "--version" ? "version" : "verify";
const call = { args, env: process.env, cwd: process.cwd(), started: process.argv[1], holds };
fs.writeFileSync(join(__dirname, which + ".json"), JSON.stringify(call), { flag: "wx" });
const step = JSON.parse(fs.readFileSync(join(__dirname, "plan.json"), "utf8"))[which];
if (step.write) fs.writeFileSync(step.write, "another's");
if (step.remove) fs.rmSync(step.remove);
if (step.link) fs.symlinkSync(...step.link);
if (step.hang) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
} else {
  const text = Buffer.from(step.stdout, "latin1");
  do fs.writeSync(1, text); while (step.endless);
  fs.writeSync(2, "SECRET of gh\\n");
  process.exitCode = step.status;
  if (step.later) {
    const write = "while (process.ppid === " + process.pid + ") {}" +
      "for (;;) require('node:fs').writeSync(1, ' '.repeat(65536));";
    spawn(process.execPath, ["-e", write], { stdio: ["ignore", "inherit", "ignore"] }).unref();
  }
}
`;

/** A stand-in for gh in a folder of its own under `root`. */
export function standIn(root) {
  const folder = mkdtempSync(join(root, "gh-"));
  return program(join(folder, "gh"), STAND_IN, "");
}

const HEX = "c".repeat(40);

/** What gh prints for a release that verifies, with every key of a real answer. */
export function answerOf({ tag, commits }, archive) {
  const repository = "https://github.com/mnaimfaizy/agent-kit";
  const ref = `refs/tags/${tag}`;
  const workflow = `${repository}/.github/workflows/publish-cli.yml@${ref}`;
  const commit = commits.prepared;
  return [
    {
      attestation: { bundle: { mediaType: "made up" }, bundle_url: "", initiator: "" },
      verificationResult: {
        mediaType: "made up",
        signature: {
          certificate: {
            certificateIssuer: "CN=made-up",
            subjectAlternativeName: workflow,
            issuer: "https://token.actions.githubusercontent.com",
            githubWorkflowTrigger: "push",
            githubWorkflowSHA: commit,
            githubWorkflowName: "Made up",
            githubWorkflowRepository: "mnaimfaizy/agent-kit",
            githubWorkflowRef: ref,
            buildSignerURI: workflow,
            buildSignerDigest: commit,
            runnerEnvironment: "github-hosted",
            sourceRepositoryURI: repository,
            sourceRepositoryDigest: commit,
            sourceRepositoryRef: ref,
            sourceRepositoryIdentifier: "1",
            sourceRepositoryOwnerURI: "https://github.com/mnaimfaizy",
            sourceRepositoryOwnerIdentifier: "1",
            buildConfigURI: workflow,
            buildConfigDigest: commit,
            buildTrigger: "push",
            runInvocationURI: RUN_URL,
            sourceRepositoryVisibilityAtSigning: "public",
          },
        },
        verifiedTimestamps: [{ type: "made up", uri: "made up", timestamp: "2001-01-01" }],
        verifiedIdentity: { issuer: {}, subjectAlternativeName: {} },
        statement: {
          _type: "https://in-toto.io/Statement/v1",
          subject: [
            {
              name: "pkg:npm/fixture-cli",
              digest: { sha512: createHash("sha512").update(archive).digest("hex") },
            },
          ],
          predicateType: PROVENANCE,
          predicate: { made: HEX },
        },
      },
    },
  ];
}

export const RUN_URL = "https://github.com/mnaimfaizy/agent-kit/actions/runs/1234567/attempts/2";
export const VERSION_TEXT = "gh version 2.102.0 (2001-01-01)\nhttps://example.invalid/gh\n";

/** Tells the stand-in what to answer: yes for `archive`, unless `change` says otherwise. */
function planGh(release, archive, { answer = () => {}, version, verify } = {}) {
  const folder = dirname(release.gh);
  for (const name of ["version", "verify"]) rmSync(join(folder, `${name}.json`), { force: true });
  const said = answerOf(release, archive);
  const stdout = `${JSON.stringify(answer(said) ?? said, null, 2)}\n`;
  const plan = {
    version: { stdout: VERSION_TEXT, status: 0, ...version },
    verify: { stdout, status: 0, ...verify },
  };
  writeFileSync(join(folder, "plan.json"), JSON.stringify(plan));
}

/** What the stand-in was given in the last run, or null for a call that was not made. */
export function ghCalls(release) {
  const read = (name) => {
    const path = join(dirname(release.gh), `${name}.json`);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  };
  return { version: read("version"), verify: read("verify") };
}

/** Packs an archive again after `change` was made to its files, by path. */
export function repacked(archive, change = () => {}) {
  const files = Object.fromEntries(
    readArchive(archive)
      .filter((entry) => entry.kind === "file")
      .map(({ path, bytes, mode }) => [path, { text: bytes, mode }]),
  );
  change(files);
  return craftArchive(files);
}

/** The archive with one of its files turned into a link to another one. */
export function withLink(archive, path, target) {
  const tar = gunzipSync(repacked(archive, (files) => (files[path].text = "")));
  let at = 0;
  while (tar.toString("latin1", at, at + 100).replace(/\0+$/, "") !== path) at += 512;
  const header = tar.subarray(at, at + 512);
  header.write("2", 156, "latin1");
  header.write(target, 157, "latin1");
  header.fill(0x20, 148, 156);
  const sum = header.reduce((a, b) => a + b, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return gzipSync(tar);
}

/** Publishes another archive, with the registry's answer that fits it. */
export function republished(release, archive) {
  release.publishedArchive = join(mkdtempSync(join(release.root, "other-")), "published.tgz");
  writeFileSync(release.publishedArchive, archive);
  release.registry.dist.integrity = integrityOf(archive);
  return release;
}

/** Makes preparation.json name the manifest and the archive as they are now. */
export function followed(release) {
  const archive = readFileSync(release.archive);
  release.preparation.prepared.manifest_sha256 = sha256(serialise(release.manifests.prepared));
  release.preparation.archive = { sha256: sha256(archive), sha512: integrityOf(archive) };
  return release;
}

/** The same tar in another compression: other bytes, equal contents. */
export const recompressed = (archive) => gzipSync(gunzipSync(archive), { level: 1 });

/**
 * The options of `published`; `bytes` replaces a file, and its digest follows.
 * `gh` changes what the stand-in answers.
 */
export function publishedOptions(release, { bytes = {}, options: change, gh } = {}) {
  const files = mkdtempSync(join(release.root, "given-"));
  const held = {
    preparation: serialise(release.preparation),
    "prepared-manifest": serialise(release.manifests.prepared),
    "prepared-archive": readFileSync(release.archive),
    "published-archive": readFileSync(release.publishedArchive),
    registry: Buffer.from(JSON.stringify(release.registry)),
    attestations: Buffer.from(JSON.stringify(release.attestations)),
    "trusted-root": TRUSTED_ROOT,
    ...bytes,
  };
  planGh(release, held["published-archive"], gh);
  const options = { repo: release.repo, gh: release.gh };
  for (const [name, value] of Object.entries(held)) {
    options[name] = join(files, name);
    writeFileSync(options[name], value);
    if (OWN_FILES.includes(name)) options[`${name}-sha256`] = sha256(value);
  }
  options.out = join(files, "out");
  mkdirSync(options.out);
  Object.assign(options, change);
  for (const name of Object.keys(options)) if (options[name] === null) delete options[name];
  return options;
}

export const TRUSTED_ROOT = Buffer.from('{"mediaType":"made up"}\n{"mediaType":"another"}\n');

// What `published` asks a digest for; the rest was fetched.
const OWN_FILES = ["preparation", "prepared-manifest", "prepared-archive"];

/** Runs `published` and checks the whole refusal, and that it leaves nothing. */
export function expectUnpublished(release, line, change = {}, run = {}) {
  const options = publishedOptions(release, change);
  const done = checkRefusal(runTool(release, argsOf(options, "published"), run), line);
  if (change.options?.out === undefined) assert.deepEqual(readdirSync(options.out), []);
  if (!/^(?:provenance-unverified|contents-differ|digest-unexplained): /.test(line)) {
    assert.equal(ghCalls(release).version, null, "gh ran");
  }
  return done;
}

/** Runs `published`, which must pass; returns what it wrote and printed. */
export function expectPublished(release, change = {}, run = {}) {
  const options = publishedOptions(release, change);
  const done = runTool(release, argsOf(options, "published"), run);
  assert.equal(done.stderr, "");
  assert.equal(done.status, 0);
  assert.deepEqual(readdirSync(options.out).sort(), ["expected.json", "publication.json"]);
  const [expected, publication] = ["expected.json", "publication.json"].map((name) => {
    const bytes = readFileSync(join(options.out, name));
    const value = JSON.parse(bytes.toString("utf8"));
    assert.ok(serialise(value).equals(bytes), "canonical bytes");
    return { path: join(options.out, name), bytes, value, sha256: sha256(bytes) };
  });
  const lines = done.stdout.split("\n").slice(0, -1);
  return { expected, publication, lines, options, calls: ghCalls(release) };
}

/** The options of `record`, whose files need not exist until they are read. */
export function recordOptions(release, change = {}) {
  const out = mkdtempSync(join(release.root, "record-"));
  const digest = "0".repeat(64);
  const options = {
    publication: join(release.root, "publication.json"),
    "publication-sha256": digest,
    expected: join(release.root, "expected.json"),
    "expected-sha256": digest,
    "install-line": join(release.root, "install.txt"),
    "check-line": join(release.root, "check.txt"),
    "qualification-sha256": digest,
    out,
    ...change,
  };
  for (const name of Object.keys(options)) if (options[name] === null) delete options[name];
  return options;
}
