// Fixtures for the bind-cli-package suites, built at test time in temporary
// folders. Every value is made up, every credential is a dummy, and nothing
// reaches the network: npm runs offline on archives packed here.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { git, head, makeRepo } from "./candidate-manifest-fixtures.mjs";
import {
  CREDENTIAL,
  SKIP,
  buildCandidate,
  releaseOf,
  writeExpected,
} from "./verify-cli-package-fixtures.mjs";

export { CREDENTIAL, SKIP, git, head };

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
export const BIND = "scripts/bind-cli-package.mjs";

/** A new temporary root for one suite, and the function that removes it. */
export function suiteRoot(name) {
  const root = mkdtempSync(join(tmpdir(), name));
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * The fixture CLI, installed as the `agent-kit` command. Its first argument
 * says what to do; each waiting form writes `ready` once its handlers are set.
 */
export const CLI = `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [action, ...args] = process.argv.slice(2);
const hold = () => setInterval(() => {}, 1 << 30);
if (action === "note") {
  writeFileSync(args[0], JSON.stringify({
    args: process.argv.slice(2),
    cwd: process.cwd(),
    credential: process.env.FIXTURE_DUMMY_TOKEN ?? null,
  }));
  process.stdout.write("fixture cli ran\\n");
  process.exitCode = Number(args[1] ?? 0);
} else if (action === "tamper") {
  appendFileSync(fileURLToPath(new URL("../README.md", import.meta.url)), "changed\\n");
} else if (action === "node") {
  process.exitCode = spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1;
} else if (action === "signal-self") {
  hold();
  process.kill(process.pid, args[0]);
} else if (action === "on-sigint") {
  process.on("SIGINT", () => {
    appendFileSync(args[1], "SIGINT\\n");
    process.exit(130);
  });
  hold();
  writeFileSync(args[0], "");
} else if (action === "until") {
  writeFileSync(args[0], "");
  const timer = setInterval(() => existsSync(args[1]) && clearInterval(timer), 10);
} else if (action === "hold") {
  hold();
  writeFileSync(args[0], "");
}
`;

const LOCAL_IMPORT = /(?:^|\n)\s*(?:import|export)[^;'"]*?from\s+"(\.[^"]+)"/g;
const READ_URL = /new URL\(\s*"(\.[^"]+)",\s*import\.meta\.url\s*\)/g;

/**
 * The files the script loads from this checkout: its static imports, followed
 * through, and the files each reads beside itself.
 */
export function closure(entry = BIND) {
  const seen = new Set();
  const stack = [resolve(REPO, entry)];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith(".mjs")) continue;
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\bimport\s*\(/, relative(REPO, file));
    for (const pattern of [LOCAL_IMPORT, READ_URL]) {
      for (const m of source.matchAll(pattern)) stack.push(resolve(dirname(file), m[1]));
    }
  }
  return [...seen].map((f) => relative(REPO, f)).sort();
}

/**
 * A clean checkout of the script and what it loads, committed, so the
 * verifier reads a commit for it. Release commits are fetched into it.
 */
export function checkout(root) {
  const at = join(root, "checkout");
  for (const path of closure()) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(at, path));
  }
  const home = join(root, "home");
  git(at, ["init", "-q"], { home });
  git(at, ["add", "-A"], { home });
  git(at, ["commit", "-q", "-m", "checkout"], { home });
  return { at, script: join(at, BIND), commit: git(at, ["rev-parse", "HEAD"], { home }).trim() };
}

let count = 0;

/**
 * A release of the fixture CLI whose commit is fetched into `into`, so rule 4
 * finds it there. `files` change the release repository's files.
 */
export function release(root, into, { version = "0.0.1", files = {}, bin = "agent-kit" } = {}) {
  const candidate = buildCandidate(root, {
    pkg: { version, bin: { [bin]: "bin/x.mjs" } },
    files: { "cli/bin/x.mjs": CLI, ...files },
  });
  git(into, ["fetch", "-q", candidate.repo, `HEAD:refs/releases/r${++count}`], {
    home: join(root, "home"),
  });
  const value = releaseOf(candidate.manifest);
  return { ...candidate, candidate, release: value, ...writeExpected(root, value) };
}

/** The Kit-owned files of the base fixture release, as a Consumer holds them. */
export const KIT_FILES = {
  ".agents/skills/demo/SKILL.md": "# Demo\n",
  ".github/agent-runtime/run.mjs": "export {};\n",
};

/** A Caller pinned at `tag`. */
export const caller = (tag) =>
  `on: push\njobs:\n  demo:\n    uses: mnaimfaizy/agent-kit/.github/workflows/demo-reusable.yml@${tag}\n`;

/** A Consumer clone holding `files`, committed, with its commit. */
export function consumer(root, files = KIT_FILES) {
  const repo = makeRepo(root, files, `consumer-${++count}`);
  return { path: repo, commit: head(root, repo) };
}

/** A store folder of mode 0700. */
export function store(root) {
  const path = join(root, `store-${++count}`);
  mkdirSync(path, { mode: 0o700 });
  return path;
}

/** A fresh path for a record or a note, in a folder of its own. */
export function freshPath(root, name) {
  const folder = join(root, `run-${++count}`);
  mkdirSync(folder, { mode: 0o700 });
  return join(folder, name);
}

export const prepareArgs = (r, at) => [
  "prepare",
  "--expected",
  r.expected,
  "--expected-sha256",
  r.digest,
  "--archive",
  r.archive,
  "--store",
  at,
];

export const discardArgs = (r, at) => ["discard", "--expected-sha256", r.digest, "--store", at];

/** `run`'s arguments, then `--` and `after`. */
export const runArgs = (o, after = []) => [
  "run",
  "--use",
  o.use ?? "qualification",
  "--expected",
  o.release.expected,
  "--expected-sha256",
  o.release.digest,
  "--verifier-commit",
  o.verifierCommit,
  "--store",
  o.store,
  "--consumer",
  o.consumer.path,
  "--consumer-commit",
  o.consumer.commit,
  "--record",
  o.record,
  "--",
  ...after,
];

const environment = ({ env = {}, path, bin }) => ({
  FIXTURE_DUMMY_TOKEN: CREDENTIAL,
  ...env,
  PATH: path ?? (bin ? `${bin}:${process.env.PATH}` : (process.env.PATH ?? "")),
});

/** Runs the script as a caller would, with a dummy credential in its environment. */
export function bind(script, args, { nodeArgs = [], cwd, ...rest } = {}) {
  const run = spawnSync(process.execPath, [...nodeArgs, script, ...args], {
    env: environment(rest),
    cwd: cwd ?? tmpdir(),
    encoding: "utf8",
  });
  return {
    status: run.status,
    signal: run.signal,
    stdout: run.stdout,
    stderr: run.stderr,
    pid: run.pid,
  };
}

/**
 * Starts the script in a process group of its own, so a test can signal the
 * group or the script alone. `exited` gives the same shape as `bind`.
 */
export function startBind(script, args, { cwd, ...rest } = {}) {
  const child = spawn(process.execPath, [script, ...args], {
    env: environment(rest),
    cwd: cwd ?? tmpdir(),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((done) =>
    child.on("close", (status, signal) => done({ status, signal, stdout, stderr })),
  );
  return { child, exited };
}

/** Waits until `path` exists: the moment, never a length of time, is what counts. */
export async function until(path, limit = 120_000) {
  const end = Date.now() + limit;
  while (!existsSync(path)) {
    if (Date.now() > end) throw new Error(`${path} never appeared`);
    await sleep(10);
  }
}

/** The record's bytes as a value, or "" when it is empty. */
export function readRecord(path) {
  const text = readFileSync(path, "utf8");
  return text === "" ? "" : JSON.parse(text);
}

/** Checks a refusal from step 2 on: the exit, the reason, the record, and that the CLI never ran. */
export function expectRefused(run, reason, { record, note }) {
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, new RegExp(`^refused: ${reason}: `), run.stderr);
  assert.equal(run.stdout, "");
  assert.ok(!run.stderr.includes(CREDENTIAL));
  const value = readRecord(record);
  assert.equal(value.outcome, "refused");
  assert.equal(value.reason, reason);
  assert.equal(value.status, null);
  assert.equal(value.after, null);
  assert.ok(!readFileSync(record, "utf8").includes(CREDENTIAL));
  if (note !== undefined) assert.ok(!existsSync(note), "the CLI started");
  assert.deepEqual(leftovers(run.pid), []);
  return value;
}

/** Checks a refusal of step 1: exit 1, the reason, and no record written. */
export function expectEarlyRefusal(run, reason, { record, note } = {}) {
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, new RegExp(`^refused: ${reason}: `), run.stderr);
  assert.equal(run.stdout, "");
  assert.ok(!run.stderr.includes(CREDENTIAL));
  if (record !== undefined) assert.ok(!existsSync(record), "a record was written");
  if (note !== undefined) assert.ok(!existsSync(note), "the CLI started");
  assert.deepEqual(leftovers(run.pid), []);
}

/**
 * A tool on its own PATH folder that runs `then` (a real tool's path) first
 * when it is given, then writes `ready` and waits until it is killed. A fake
 * `npm` sits under a package.json that names npm, so the verifier reads a
 * version for it.
 */
export function blockingTool(root, name, ready, { then } = {}) {
  const top = join(root, `block-${name}-${++count}`);
  const bin = join(top, "bin");
  mkdirSync(bin, { recursive: true });
  if (name === "npm") {
    writeFileSync(join(top, "package.json"), '{"name":"npm","version":"0.0.0-fake"}');
  }
  const first =
    then === undefined
      ? ""
      : `require("node:child_process").spawnSync(${JSON.stringify(then)}, process.argv.slice(2), { stdio: "inherit" });\n`;
  writeFileSync(
    join(bin, name),
    `#!${process.execPath}\n${first}require("node:fs").writeFileSync(${JSON.stringify(ready)}, "");\nsetInterval(() => {}, 1 << 30);\n`,
    { mode: 0o755 },
  );
  return bin;
}

/** The temporary folders this script or the verifier left in /tmp for `pid`. */
export const leftovers = (pid) =>
  readdirSync("/tmp").filter(
    (n) => n.startsWith(`bind-cli-package-${pid}-`) || n.startsWith(`verify-cli-package-${pid}-`),
  );
