// A made-up protected place for the host-package suites: a real clone at a
// verifier commit, installs made by the verifier, and both kinds of approval.
// The package's commit descends from the clone's, as a release does.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { closure } from "./bind-cli-package-fixtures.mjs";
import {
  PACKAGE,
  baseFiles,
  expectBuild,
  git,
  head,
  makeRepo,
  writeFiles,
} from "./candidate-manifest-fixtures.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { APPROVER, NAME, TOOL_FILES, VERIFIER_PATHS } from "./release-approval-fixtures.mjs";
import {
  SKIP,
  buildCandidate,
  installArgs,
  releaseOf,
  runVerifier,
  sha256,
  writeExpected,
} from "./verify-cli-package-fixtures.mjs";

export { SKIP, git, head, sha256 };

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const CHILD = fileURLToPath(new URL("./host-package-child.mjs", import.meta.url));
const PROGRAM = fileURLToPath(new URL("./host-package-program.mjs", import.meta.url));
// The installed program runs the module a test names, or nothing without one.
const BIN = `#!/usr/bin/env node
if (process.env.HOST_TEST_PROGRAM) await import(process.env.HOST_TEST_PROGRAM);
`;
export const TOOL = "scripts/host-package.mjs";
export const VERSION = "7.1.0-beta.1";
export const TAG = `v${VERSION}`;
export const NOW = Date.parse("2026-03-10T12:00:00Z");

/** The Kit-owned files of the fixture package, as a Consumer holds them. */
export const KIT = {
  ".agents/skills/demo/SKILL.md": "# Demo\n",
  ".github/agent-runtime/run.mjs": "export {};\n",
};

const mode = (path, bits = 0o755) => {
  mkdirSync(path, { recursive: true });
  chmodSync(path, bits);
  return path;
};

/**
 * Builds the place once for a suite: `agent-kit/` detached at the verifier
 * commit, one install for a candidate and one for a release, and `approval/`,
 * which `candidate` and `release` fill.
 */
export function makePlace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "host-package-suite-")));
  const home = join(root, "home");
  const run = (cwd, ...args) => git(cwd, args, { home }).trim();

  const source = mode(join(root, "source"));
  for (const path of new Set([...closure(TOOL), ...TOOL_FILES])) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(source, path));
  }
  run(source, "init", "-q");
  run(source, "add", "-A");
  run(source, "commit", "-q", "-m", "verifier");
  const verifier = run(source, "rev-parse", "HEAD");

  const releases = join(root, "releases");
  run(root, "clone", "-q", "--no-local", source, releases);
  run(releases, "rm", "-rq", ".");
  const pkg = { ...PACKAGE, name: NAME, version: VERSION, bin: { "agent-kit": "bin/x.mjs" } };
  writeFiles(releases, {
    ...baseFiles(),
    "cli/package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    "cli/bin/x.mjs": BIN,
  });
  run(releases, "add", "-A");
  run(releases, "commit", "-q", "-m", "package");

  const out = expectBuild(root, releases).out;
  const archive = join(mode(join(root, "archive")), "package.tgz");
  renameSync(
    join(
      out,
      readdirSync(out).find((n) => n.endsWith(".tgz")),
    ),
    archive,
  );
  const manifestBytes = readFileSync(join(out, "candidate-manifest.json"));
  const manifest = JSON.parse(manifestBytes);
  const commit = manifest.subject.repository.commit;

  const place = mode(join(root, "place"));
  const clone = join(place, "agent-kit");
  run(root, "clone", "-q", "--no-local", source, clone);
  run(clone, "fetch", "-q", releases, "HEAD:refs/releases/package");
  run(clone, "checkout", "-q", "--detach", verifier);
  const approval = mode(join(place, "approval"));
  mode(join(place, "packages"));

  const install = (value) => {
    const file = writeExpected(root, value);
    const prefix = mode(join(place, "packages", file.digest));
    const done = runVerifier(installArgs({ ...file, archive }, prefix), {
      script: join(clone, "scripts/verify-cli-package.mjs"),
    });
    assert.equal(done.status, 0, done.stderr);
    return { ...file, prefix };
  };
  const releaseValue = releaseOf(manifest);
  const installs = { candidate: install(manifest), release: install(releaseValue) };
  assert.equal(installs.candidate.digest, sha256(manifestBytes));

  const empty = () => {
    rmSync(approval, { recursive: true, force: true });
    mode(approval);
  };

  /** Writes the candidate's approval; `change` and `manifest` make it wrong. */
  function candidate({ change = {}, bytes, manifest: held = manifestBytes } = {}) {
    empty();
    const value = {
      version: 1,
      kind: "host-candidate-approval",
      manifest_sha256: sha256(held),
      verifier_commit: verifier,
      approver: APPROVER,
      approved: "2026-03-01T00:00:00Z",
      expires: "2026-03-15T00:00:00Z",
      state: "approved",
      ...change,
    };
    const written = bytes ?? serialise(value);
    writeFileSync(join(approval, "host-candidate.json"), written);
    writeFileSync(join(approval, "manifest.json"), held);
    return sha256(written);
  }

  /** Writes the release approval's set; `change`, `identity` and `files` make it wrong. */
  function release({ change, identity, files = {} } = {}) {
    empty();
    const expected = structuredClone(releaseValue);
    identity?.(expected);
    const held = { "expected.json": serialise(expected) };
    for (const path of VERIFIER_PATHS) {
      held[`verifier/${path}`] = Buffer.from(files[path] ?? readFileSync(join(source, path)));
    }
    const value = {
      version: 1,
      kind: "release-approval",
      product: { name: NAME, version: VERSION },
      release_commit: commit,
      expected_sha256: sha256(held["expected.json"]),
      publication_record_sha256: "d".repeat(64),
      verifier: {
        commit: verifier,
        files: VERIFIER_PATHS.map((path) => ({ path, sha256: sha256(held[`verifier/${path}`]) })),
      },
      approver: APPROVER,
      state: "approved",
      signature: null,
      expires: null,
      use: null,
    };
    change?.(value);
    held["approval.json"] = serialise(value);
    for (const [path, content] of Object.entries(held)) {
      mkdirSync(dirname(join(approval, path)), { recursive: true });
      writeFileSync(join(approval, path), content);
    }
    return sha256(held["approval.json"]);
  }

  let second;
  const other = () =>
    (second ??= buildCandidate(root, {
      pkg: { name: NAME, version: "7.1.0-beta.2", bin: { "agent-kit": "bin/x.mjs" } },
      files: { "cli/bin/x.mjs": "#!/usr/bin/env node\n" },
    }));

  let count = 0;
  return {
    root,
    home,
    place,
    clone,
    approval,
    source,
    releases,
    verifier,
    commit,
    manifest,
    manifestBytes,
    installs,
    candidate,
    release,
    run,
    /** The Candidate manifest's bytes of another version. */
    otherManifest: () => readFileSync(other().expected),
    /** Puts the other version's commit into the clone, as a fetch would. */
    fetchOther() {
      git(clone, ["fetch", "-q", other().repo, "HEAD:refs/releases/other"], { home });
    },
    /** Replaces the install at `prefix` with one of another version. */
    installOther(prefix) {
      rmSync(prefix, { recursive: true, force: true });
      mode(prefix);
      const done = runVerifier(installArgs(other(), prefix), {
        script: join(clone, "scripts/verify-cli-package.mjs"),
      });
      assert.equal(done.status, 0, done.stderr);
    },
    /** A Consumer's clone holding `files`, with its commit. */
    consumer(files = KIT) {
      const repo = makeRepo(root, files, `consumer-${++count}`);
      return { path: repo, commit: head(root, repo) };
    },
    /** Puts the place back as it is now, after a test has changed it. */
    keep() {
      const saved = join(root, "saved");
      rmSync(saved, { recursive: true, force: true });
      cpSync(place, saved, { recursive: true, verbatimSymlinks: true });
      return () => {
        rmSync(place, { recursive: true, force: true });
        cpSync(saved, place, { recursive: true, verbatimSymlinks: true });
      };
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

const specOf = (world, argv, { rules = {}, now = NOW, script, watch, pad } = {}) =>
  JSON.stringify({
    script: script ?? join(world.clone, TOOL),
    place: world.place,
    argv,
    rules,
    now,
    watch,
    pad,
  });

const environment = (world, { path, env = {} }) => ({
  ...process.env,
  PATH: path ?? process.env.PATH,
  HOME: world.home,
  ...env,
});

// The harness's answer is its last line; a started program's lines come first.
function answer(stdout, stderr) {
  const lines = stdout.trimEnd().split("\n");
  const last = lines.pop();
  assert.ok(last?.startsWith("{"), `no answer: ${stderr.slice(-2000)}`);
  return { ...JSON.parse(last), stdout: lines.join("\n"), stderr };
}

/**
 * Runs the tool in a process of its own, over `world.place` with made-up
 * owners, and gives `{ line }`, `{ status }` or `{ reason, detail }`, with the
 * paths asked of `lstat` and, with `watch`, each opening of that file. `rules`
 * is what `madeUp` makes wrong.
 */
export function tool(world, argv, options = {}) {
  const done = spawnSync(process.execPath, [CHILD, specOf(world, argv, options)], {
    encoding: "utf8",
    env: environment(world, options),
    cwd: options.cwd ?? world.root,
    timeout: 90_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(done.status, 0, done.stderr);
  return answer(done.stdout, done.stderr);
}

/** What the started program wrote of itself, one object for each entry. */
export function entries(log) {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map(JSON.parse);
}

/** The environment that makes the installed program record into `log`. */
export const recording = (log, more = {}) => ({
  HOST_TEST_PROGRAM: PROGRAM,
  HOST_TEST_LOG: log,
  ...more,
});

/**
 * The tool as a process that stays up, in a group of its own as a shell starts
 * one. `ended` gives its answer, or null when a signal ended it.
 */
export function running(world, argv, options = {}) {
  const child = spawn(process.execPath, [CHILD, specOf(world, argv, options)], {
    env: environment(world, options),
    cwd: world.root,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  return {
    child,
    ended,
    text: () => stdout,
    answer: () => answer(stdout, stderr),
  };
}
