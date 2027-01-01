// A made-up clone of the maintainer's tool for signed files, whose constant
// holds a key made for the run: the tool has no switch for another one. Its
// history has a verifier's commit, a release-prepared commit and a test copy
// that the resolver wrote, and the candidate's folder lies in it untracked.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { sampleManifest } from "./candidate-manifest-fixtures.mjs";
import { serialise } from "./candidate-manifest.mjs";
import {
  CANDIDATE,
  CONFIDENTIAL,
  ROOT,
  VERIFIER_FILES,
  commit,
  copyTree,
  git as fixtureGit,
  read,
  runResolver,
  snapshotArgs,
  write,
  writeAdmission,
} from "./cli-resolver-fixtures.mjs";
import { setOf, writeSet } from "./release-approval-fixtures.mjs";
import { signer } from "./ssh-signature-fixtures.mjs";

export { CANDIDATE };

/** Puts `publicKey`, or `null`, in the place of whatever the copy's constant holds. */
export function setKey(repo, publicKey) {
  const constant = /^const PUBLIC_KEY = (?:null|"[A-Za-z0-9+/=]*");$/gm;
  const source = read(repo, CHECK);
  assert.equal(source.match(constant)?.length, 1, "the copy holds one key constant");
  write(repo, CHECK, source.replace(constant, `const PUBLIC_KEY = ${JSON.stringify(publicKey)};`));
}

const TOOL_FILES = [
  "scripts/signed-files.mjs",
  "scripts/release-approval.mjs",
  "scripts/release-approval.schema.json",
  "scripts/release-publication-record.schema.json",
  "cli/src/security/signed-files.mjs",
  "cli/src/security/ssh-signature.mjs",
  "cli/src/security/delivery-identity.mjs",
  "cli/qualification-session.schema.json",
];
const CHECK = "cli/src/security/ssh-signature.mjs";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const git = (world, ...args) =>
  fixtureGit(world.repo, args, { home: join(world.root, "home") }).trim();

/** Writes the candidate's folder, untracked, for `commitId`. */
export function writeCandidate(world, commitId, { archive = "a made-up archive\n" } = {}) {
  const manifest = sampleManifest();
  manifest.subject.repository.commit = commitId;
  manifest.build.archive.sha256 = sha256(archive);
  const bytes = serialise(manifest);
  write(world.repo, `${CANDIDATE}/manifest.json`, bytes);
  write(world.repo, `${CANDIDATE}/cli.tgz`, archive);
  for (const path of VERIFIER_FILES) {
    write(world.repo, `${CANDIDATE}/verifier/${path}`, read(world.repo, path));
  }
  return bytes;
}

export const admissionFor = (world, manifest, fields = {}, name = "admission.json") =>
  writeAdmission(
    world.root,
    {
      manifest_sha256: sha256(manifest),
      verifier_commit: world.at.verifier,
      regions: ["plan-cli", ...CONFIDENTIAL].sort(),
      ...fields,
    },
    { name },
  );

/** Commits on a branch of its own from `base` what `change` does, and returns to main. */
export function variant(world, base, change) {
  git(world, "checkout", "-q", "--detach", base);
  change(world.repo);
  git(world, "add", "-A", "--", ".", ":(exclude)candidates");
  git(world, "commit", "-q", "--allow-empty", "-m", "variant");
  const id = git(world, "rev-parse", "HEAD");
  git(world, "checkout", "-q", "main");
  return id;
}

/** What the resolver writes for the candidate that lies in the clone, as a commit on `base`. */
export function copyOfCandidate(world, base, admission) {
  return variant(world, base, (repo) => {
    const run = runResolver(repo, snapshotArgs("generate", admission));
    assert.equal(run.status, 0, run.stderr);
  });
}

/** `prepare` changes the tree before the verifier's commit. */
function build(prepare = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "signed-tool-"));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  const keys = signer();
  process.on("exit", keys.close);
  const key = keys.key();
  const repo = copyTree(root);
  for (const path of TOOL_FILES) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(repo, path));
  }
  setKey(repo, key.publicKey);
  write(repo, "notes/plain.txt", "a tracked file\n");
  write(repo, "notes/tool.sh", "#!/bin/sh\n");
  chmodSync(join(repo, "notes/tool.sh"), 0o755);
  symlinkSync("plain.txt", join(repo, "notes/link"));
  prepare(repo);
  const at = { verifier: commit(root, repo, "verifier") };
  write(repo, "history/release.txt", "prepared\n");
  at.prepared = commit(root, repo, "prepared");

  const world = { root, repo, keys, key, at };
  const manifest = writeCandidate(world, at.prepared);
  const admission = admissionFor(world, manifest);
  at.copy = copyOfCandidate(world, at.prepared, admission);
  world.admission = admission;
  world.manifest = manifest;
  return world;
}

let template;

/** A clone of another tree, which no other test shares. */
export const worldOf = (prepare) => build(prepare);

/** A clone of its own for one test, with the keys and commits of all. */
export function world() {
  template ??= build();
  const root = mkdtempSync(join(template.root, "w-"));
  const repo = join(root, "repo");
  cpSync(template.repo, repo, { recursive: true, verbatimSymlinks: true });
  mkdirSync(join(root, "home"));
  const admission = { ...template.admission };
  return { ...template, root, repo, admission };
}

/** Runs the clone's own tool. */
export function runTool(world, args, how = {}) {
  const { cwd = world.root, repo = world.repo, path = process.env.PATH } = how;
  const home = join(world.root, "home");
  mkdirSync(home, { recursive: true });
  const run = spawnSync(process.execPath, [join(repo, "scripts/signed-files.mjs"), ...args], {
    cwd,
    env: { PATH: path, HOME: home },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

export const flags = (options) =>
  Object.entries(options).flatMap(([name, value]) =>
    value === undefined ? [] : [`--${name}`, String(value)],
  );

/** `session make` for the test copy, each option changed by `over`. */
export const makeArgs = (world, over = {}) => [
  "session",
  "make",
  ...flags({
    path: "workflow",
    source: 7340001,
    destination: 7340002,
    subject: "model",
    shown: "publisher-isolation,encrypted-transfer,notification-containment",
    "under-test": "",
    start: "2027-03-01T00:00:00Z",
    end: "2027-03-08T00:00:00Z",
    runs: 3,
    approver: "made-up-login",
    // The local path takes any folder; a test copy takes one of the clone, by the resolver's rule.
    candidate: over.path === "local" ? join(world.repo, CANDIDATE) : CANDIDATE,
    admission: world.admission.path,
    "admission-sha256": world.admission.digest,
    "copy-commit": world.at.copy,
    out: join(world.root, "session.json"),
    ...over,
  }),
];

export const stamp = (at) => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
export const DAY = 24 * 60 * 60 * 1000;

/**
 * A made-up release's approval set for the clone's commits. With `sign`, the
 * three keys are set and signed by the clone's key, over the other values.
 */
export function releaseSet(world, { sign, approval, files } = {}) {
  const clone = {
    commits: { release: world.at.prepared, verifier: world.at.verifier },
    tree: git(world, "rev-parse", `${world.at.prepared}^{tree}`),
  };
  const set = setOf(clone, {
    approval: (value) => {
      if (sign) {
        Object.assign(value, { use: "test", expires: stamp(Date.now() + 30 * DAY), ...sign });
        value.signature = world.keys.sign(
          world.key,
          "agent-kit-release-approval-v1",
          serialise({ ...value, signature: null }),
        );
      }
      approval?.(value);
    },
    files,
  });
  return writeSet(world.root, set);
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
