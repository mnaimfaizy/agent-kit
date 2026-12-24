// Fixture repositories for the candidate-manifest suites, built at test time
// in temporary folders. Every value is made up; nothing reaches the network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPT = fileURLToPath(new URL("./candidate-manifest.mjs", import.meta.url));
export const SCHEMA_FILE = fileURLToPath(
  new URL("./candidate-manifest.schema.json", import.meta.url),
);

const gitVersion = /(\d+)\.(\d+)/.exec(
  spawnSync("git", ["--version"], { encoding: "utf8" }).stdout ?? "",
);

/** Why the suites that start git and npm cannot run here, or false. */
export const SKIP =
  process.platform === "win32"
    ? "the fixtures use POSIX shells, file modes and links"
    : !gitVersion || +gitVersion[1] < 2 || (+gitVersion[1] === 2 && +gitVersion[2] < 41)
      ? "the builder needs git 2.41 or later"
      : false;

export const DIGEST = `sha256:${"1".repeat(64)}`;
export const INPUTS = `inputs-${"2".repeat(32)}`;
const BASE_A = `sha256:${"a".repeat(64)}`;
const BASE_B = `sha256:${"b".repeat(64)}`;

export const PACKAGE = {
  name: "fixture-cli",
  version: "0.0.1",
  description: "A made-up package for the candidate-manifest suites.",
  bin: { fixture: "bin/x.mjs" },
  files: ["bin/x.mjs", "src/"],
  engines: { node: ">=22" },
  repository: { type: "git", url: "git+https://example.invalid/fixture.git" },
};

export const WORKFLOW = `on:
  workflow_call:
jobs:
  plain:
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/a.mjs
  before:
    runs-on: ubuntu-latest
    steps:
      - run: |
          if ! node --version; then exit 1; fi
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
  inside:
    runs-on: ubuntu-latest
    steps:
      - run: echo "$(node -p 1)"
      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc
  after:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: node x.mjs
  none:
    runs-on: ubuntu-latest
    steps:
      - run: echo hello # node stays unrun here
      # - run: node commented.mjs
`;

/** The files of a fixture holding every component, by path. */
export function baseFiles() {
  return {
    "cli/package.json": `${JSON.stringify(PACKAGE, null, 2)}\n`,
    "cli/README.md": "# Fixture\n",
    "cli/bin/x.mjs": "#!/usr/bin/env node\nconsole.log('fixture');\n",
    "cli/src/a.mjs": "export const a = 1;\n",
    "cli/src/harness/demo.mjs": `const IMAGE_DIGEST = "${DIGEST}"; // ${INPUTS}\nexport default IMAGE_DIGEST;\n`,
    "cli/notes.txt": "not packed\n",
    "kit-owned-paths.txt":
      "# fixture\nformat-3: update first\n\nskills/demo/ -> .agents/skills/demo/\n.github/agent-runtime/\n",
    "skills/demo/SKILL.md": "# Demo\n",
    ".github/agent-runtime/run.mjs": "export {};\n",
    ".github/workflows/demo-reusable.yml": WORKFLOW,
    ".github/workflows/publish-cli.yml":
      "jobs:\n  publish:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version-file: .nvmrc\n",
    ".github/workflows/harness-images.yml":
      "jobs:\n  build:\n    steps:\n      - run: echo built\n",
    ".github/workflows/ci.yml": "jobs:\n  test:\n    steps:\n      - run: node t.mjs\n",
    "examples/demo-caller.yml": "jobs: {}\n",
    "examples/factory/factory-demo.yml": "jobs: {}\n",
    "docker/harness-images/demo.Dockerfile": `# FROM a comment, not an instruction\nFROM node:24@${BASE_A} AS harness\nfrom debian@${BASE_B}\n`,
    "docker/harness-images/image.mjs": "export const inputs = 1;\n",
    ".nvmrc": "24\n",
    ".gitignore": "ignored.txt\n",
  };
}

/** A temporary folder, removed when the suite ends. */
export function scratch(t, name = "cm-") {
  const root = mkdtempSync(join(tmpdir(), name));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const isolated = (home) => ({
  PATH: process.env.PATH ?? "",
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
});

/** Runs fixture git with an empty HOME and no system configuration. */
export function git(cwd, args, { home = join(cwd, "..", "home"), input } = {}) {
  mkdirSync(home, { recursive: true });
  const run = spawnSync(
    "git",
    [
      "-c",
      "init.defaultBranch=main",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, env: isolated(home), input, encoding: "utf8" },
  );
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout;
}

/**
 * Writes `files` into a new repository at `<root>/<name>` and commits them.
 * A value is text, `{ text, mode }` or `{ link }`; `null` leaves the path out.
 */
export function makeRepo(root, files = baseFiles(), name = "repo") {
  const repo = join(root, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q"], { home: join(root, "home") });
  writeFiles(repo, files);
  git(repo, ["add", "-A"], { home: join(root, "home") });
  git(repo, ["commit", "-q", "-m", "fixture"], { home: join(root, "home") });
  return repo;
}

export function writeFiles(repo, files) {
  for (const [path, value] of Object.entries(files)) {
    if (value === null) continue;
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    if (Buffer.isBuffer(value)) {
      writeFileSync(target, value);
      chmodSync(target, 0o644);
      continue;
    }
    if (typeof value === "object" && "link" in value) {
      symlinkSync(value.link, target);
      continue;
    }
    const text = typeof value === "string" ? value : value.text;
    writeFileSync(target, text);
    chmodSync(target, typeof value === "object" && value.mode ? value.mode : 0o644);
  }
}

/** Commits whatever is in the working tree now. */
export function commitAll(root, repo, message = "change") {
  git(repo, ["add", "-A"], { home: join(root, "home") });
  git(repo, ["commit", "-q", "--allow-empty", "-m", message], { home: join(root, "home") });
}

export const head = (root, repo) =>
  git(repo, ["rev-parse", "HEAD"], { home: join(root, "home") }).trim();

/**
 * What the builder must leave as it found it: the status and every ref, with
 * git's exit and errors, so a repository missing an object compares too.
 */
export function observe(root, repo, extra = []) {
  const env = isolated(join(root, "home"));
  return [["status", "--porcelain", "--untracked-files=all"], ["for-each-ref"]]
    .map((args) => {
      const run = spawnSync("git", [...extra, ...args], { cwd: repo, env, encoding: "utf8" });
      return `${run.status}\n${run.stdout}\n${run.stderr}`;
    })
    .join("\n");
}

/**
 * Runs the builder as a maintainer would, with an empty HOME. `bin` goes
 * first on PATH; `umask` is set by the shell before node starts; `temp` is
 * its TMPDIR.
 */
export function runBuilder(root, args, { bin, umask, temp, cwd } = {}) {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const env = { PATH: bin ? `${bin}:${process.env.PATH}` : (process.env.PATH ?? ""), HOME: home };
  if (temp) env.TMPDIR = temp;
  const command = umask
    ? ["sh", ["-c", `umask ${umask} && exec "$0" "$@"`, process.execPath, SCRIPT, ...args]]
    : [process.execPath, [SCRIPT, ...args]];
  const run = spawnSync(command[0], command[1], { env, cwd, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** An empty output folder outside every fixture repository. */
export function outFolder(root, name = "out") {
  const out = join(root, name);
  mkdirSync(out);
  return out;
}

/**
 * Builds `--revision HEAD` of `repo` (or runs `args`) and checks the refusal:
 * the reason, `--out` as it was and the repository unchanged.
 */
export function expectRefusal(root, repo, reason, { args, bin, out, observeWith = [], cwd } = {}) {
  out ??= outFolder(root, `out-${readdirSync(root).length}`);
  const listing = () => (isFolder(out) ? readdirSync(out).sort() : null);
  const had = listing();
  const before = repo ? observe(root, repo, observeWith) : null;
  const run = runBuilder(
    root,
    args ?? ["build", "--repo", repo, "--revision", "HEAD", "--out", out],
    { bin, cwd },
  );
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stderr, new RegExp(`^refused: ${reason}: `), run.stderr);
  assert.equal(run.stdout, "");
  assert.deepEqual(listing(), had);
  if (repo) assert.equal(observe(root, repo, observeWith), before);
  return run;
}

const isFolder = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Builds `repo` at HEAD and returns the manifest, the archive and the output. */
export function expectBuild(root, repo, { out, umask, bin, temp } = {}) {
  out ??= outFolder(root, `out-${readdirSync(root).length}`);
  const before = observe(root, repo);
  const run = runBuilder(root, ["build", "--repo", repo, "--revision", "HEAD", "--out", out], {
    umask,
    bin,
    temp,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(observe(root, repo), before);
  return { run, out };
}

/** A made-up manifest that holds every key the schema defines. */
export function sampleManifest() {
  const blob = "a".repeat(40);
  const sha256 = "b".repeat(64);
  const file = (path) => ({ path, type: "file", mode: "100644", blob, sha256, size: 1 });
  const ref = (path) => ({ path, blob });
  return {
    version: 1,
    subject: {
      repository: { object_format: "sha1", commit: blob, tree: blob },
      product: {
        name: "fixture-cli",
        version: "0.0.1",
        repository: { url: "git+https://example.invalid/fixture.git" },
        engines: [{ name: "node", range: ">=22" }],
      },
      cli: { tree: blob, files: [file("cli/package.json")] },
      archive_expected: [
        { path: "package/package.json", type: "file", mode: "0644", sha256, size: 1 },
      ],
      archive_transformations: [
        { path: "package/bin/x.mjs", transformation: "bin-may-be-executable" },
      ],
      kit_owned_paths: {
        blob,
        format_line: "format-3: x",
        entries: [
          {
            source: "skills/demo/",
            destination: ".agents/skills/demo/",
            tree: blob,
            agent_runtime: false,
            files: [file("skills/demo/SKILL.md")],
          },
        ],
      },
      workflows: [
        {
          ...ref(".github/workflows/x-reusable.yml"),
          node: [{ job: "a", node: ["runner-default"] }],
        },
      ],
      callers: [ref("examples/x-caller.yml")],
      runtime: { blob, value: "24" },
      images: [
        {
          harness: "demo",
          digest: DIGEST,
          inputs: INPUTS,
          adapter: ref("cli/src/harness/demo.mjs"),
          dockerfile: ref("docker/harness-images/demo.Dockerfile"),
          from: [`FROM node@sha256:${"c".repeat(64)}`],
          image_script: ref("docker/harness-images/image.mjs"),
          registry: "not-checked",
        },
      ],
    },
    build: {
      builder: { commit: null, from_candidate: false },
      tools: { node: "22.0.0", npm: "10.9.0", git: "2.43.0" },
      archive: {
        file: "fixture-cli-0.0.1.tgz",
        size: 1,
        sha256,
        sha512: `sha512-${"A".repeat(86)}==`,
        modes: [{ path: "package/bin/x.mjs", mode: "0755" }],
      },
    },
  };
}
