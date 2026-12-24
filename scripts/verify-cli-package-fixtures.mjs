// Fixtures for the verify-cli-package suites, built at test time in temporary
// folders. Every value is made up, every credential is a dummy, and nothing
// reaches the network: npm runs offline on archives packed here.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { readArchive, serialise } from "./candidate-manifest.mjs";
import {
  SKIP as BUILDER_SKIP,
  PACKAGE,
  baseFiles,
  expectBuild,
  makeRepo,
  scratch,
} from "./candidate-manifest-fixtures.mjs";

export { PACKAGE, baseFiles, scratch };

export const VERIFIER = fileURLToPath(new URL("./verify-cli-package.mjs", import.meta.url));

/** Why the suites that start npm cannot run here, or false. */
export const SKIP =
  process.platform !== "linux" ? "the verifier runs on Linux alone" : BUILDER_SKIP;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const sha512 = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

/** A dummy credential, unique to one run, that must appear nowhere. */
export const dummyCredential = () => `dummy-credential-${randomBytes(12).toString("hex")}`;

let counter = 0;
const fresh = (root, name) => {
  const path = join(root, `${name}-${++counter}`);
  mkdirSync(path, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
};

/** An empty prefix folder of mode 0755 under `root`. */
export const prefixFolder = (root) => fresh(root, "prefix");

/**
 * Builds a fixture repository with the Candidate manifest builder and moves the
 * manifest and the archive into folders of their own, as a caller must.
 * `pkg` is merged into the fixture package.json; `files` into its files.
 */
export function buildCandidate(root, { pkg = {}, files = {} } = {}) {
  const all = { ...baseFiles(), ...files };
  all["cli/package.json"] = `${JSON.stringify({ ...PACKAGE, ...pkg }, null, 2)}\n`;
  const repo = makeRepo(root, all, `repo-${++counter}`);
  const { out } = expectBuild(root, repo);
  const archiveName = readdirSync(out).find((n) => n.endsWith(".tgz"));
  const archiveDir = fresh(root, "archive");
  const expectedDir = fresh(root, "expected");
  const archive = join(archiveDir, archiveName);
  const expected = join(expectedDir, "candidate-manifest.json");
  renameSync(join(out, archiveName), archive);
  renameSync(join(out, "candidate-manifest.json"), expected);
  const bytes = readFileSync(expected);
  return { archive, expected, digest: sha256(bytes), manifest: JSON.parse(bytes), repo };
}

/** Writes `value` in canonical bytes to a new folder and returns its path and digest. */
export function writeExpected(root, value, name = "expected.json") {
  const path = join(fresh(root, "expected"), name);
  const bytes = serialise(value);
  writeFileSync(path, bytes);
  return { expected: path, digest: sha256(bytes) };
}

/** A `release` file with a manifest's digests and contents. */
export function releaseOf(manifest, change = (r) => r) {
  const { subject, build } = manifest;
  return change({
    version: 1,
    kind: "release",
    product: {
      name: subject.product.name,
      version: subject.product.version,
      engines: subject.product.engines,
    },
    tag: `v${subject.product.version}`,
    repository: subject.repository,
    archive: { sha256: build.archive.sha256, sha512: build.archive.sha512 },
    archive_expected: subject.archive_expected,
    archive_transformations: subject.archive_transformations,
  });
}

function tarHeader(name, size, mode, type) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, "latin1");
  h.write("0000000\0", 108, "latin1");
  h.write("0000000\0", 116, "latin1");
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "latin1");
  h.write("00000000000\0", 136, "latin1");
  h.write(type, 156, "latin1");
  h.write("ustar\0", 257, "latin1");
  h.write("00", 263, "latin1");
  h.fill(0x20, 148, 156);
  const sum = h.reduce((a, b) => a + b, 0);
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return h;
}

/**
 * A gzipped tar archive of `files` (`path -> { text, mode }`), for packages
 * the builder refuses to pack, such as one with a dependency or a hook.
 */
export function craftArchive(files) {
  const parts = [];
  for (const [path, { text, mode = 0o644 }] of Object.entries(files)) {
    const bytes = Buffer.from(text);
    const padded = Buffer.alloc(Math.ceil(bytes.length / 512) * 512);
    bytes.copy(padded);
    parts.push(tarHeader(path, bytes.length, mode, "0"), padded);
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

/** A crafted archive in a folder of its own, and a `release` file derived from its entries. */
export function craftedRelease(root, files, { product, bins = [] } = {}) {
  const bytes = craftArchive(files);
  const archive = join(fresh(root, "archive"), "crafted.tgz");
  writeFileSync(archive, bytes);
  const pkg = product === undefined ? JSON.parse(files["package/package.json"].text) : null;
  const release = {
    version: 1,
    kind: "release",
    product: product ?? {
      name: pkg.name,
      version: pkg.version,
      engines: Object.entries(pkg.engines ?? {}).map(([name, range]) => ({ name, range })),
    },
    tag: "v0.0.1",
    repository: { object_format: "sha1", commit: "c".repeat(40), tree: "d".repeat(40) },
    archive: { sha256: sha256(bytes), sha512: sha512(bytes) },
    archive_expected: readArchive(bytes)
      .filter((e) => e.kind === "file")
      .map((e) => ({
        path: e.path,
        type: "file",
        mode: (e.mode & 0o111) !== 0 ? "0755" : "0644",
        sha256: sha256(e.bytes),
        size: e.bytes.length,
      }))
      .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))),
    archive_transformations: bins.map((path) => ({
      path,
      transformation: "bin-may-be-executable",
    })),
  };
  return { archive, bytes, release, ...writeExpected(root, release) };
}

/**
 * Runs the verifier as a caller would, with a dummy credential, `env` and PATH
 * in its environment, `bin` first on PATH and `umask` set by the shell before
 * node starts.
 */
export const CREDENTIAL = dummyCredential();

export function runVerifier(
  args,
  { env = {}, bin, path, umask, nodeArgs = [], cwd, script = VERIFIER } = {},
) {
  const PATH = path ?? (bin ? `${bin}:${process.env.PATH}` : (process.env.PATH ?? ""));
  const command = umask
    ? [
        "sh",
        ["-c", `umask ${umask} && exec "$0" "$@"`, process.execPath, ...nodeArgs, script, ...args],
      ]
    : [process.execPath, [...nodeArgs, script, ...args]];
  const run = spawnSync(command[0], command[1], {
    env: { FIXTURE_DUMMY_TOKEN: CREDENTIAL, ...env, PATH },
    cwd: cwd ?? tmpdir(),
    encoding: "utf8",
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, pid: run.pid };
}

export const installArgs = ({ expected, digest, archive }, prefix) => [
  "install",
  "--expected",
  expected,
  "--expected-sha256",
  digest,
  "--archive",
  archive,
  "--prefix",
  prefix,
];

export const checkArgs = ({ expected, digest }, prefix) => [
  "check",
  "--expected",
  expected,
  "--expected-sha256",
  digest,
  "--prefix",
  prefix,
];

/** The verifier's temporary folders a run with `pid` left in /tmp. */
export const leftovers = (pid) =>
  readdirSync("/tmp").filter((n) => n.startsWith(`verify-cli-package-${pid}-`));

/** Checks a refusal: the exit, the reason, no output and no temporary folder left. */
export function expectRefused(run, reason) {
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, new RegExp(`^refused: ${reason}: `), run.stderr);
  assert.equal(run.stdout, "");
  assert.ok(!run.stderr.includes(CREDENTIAL));
  assert.deepEqual(leftovers(run.pid), []);
}

/** Checks a success and returns the parsed result line. */
export function expectVerified(run) {
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.ok(!run.stdout.includes(CREDENTIAL));
  const lines = run.stdout.split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[1], "");
  const result = JSON.parse(lines[0]);
  assert.equal(serialise(result).toString("utf8"), lines[0]);
  assert.deepEqual(leftovers(run.pid), []);
  return result;
}

/** Every path under `folder`, links not followed, with its type. */
export function listing(folder) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(folder, rel)).sort()) {
      const child = rel === "" ? name : `${rel}/${name}`;
      const info = lstatSync(join(folder, child));
      out.push(`${info.isDirectory() ? "d" : info.isSymbolicLink() ? "l" : "f"} ${child}`);
      if (info.isDirectory()) walk(child);
    }
  };
  walk("");
  return out;
}

/** Every regular file's bytes under `folder`, joined, to search for a credential. */
export function allBytes(folder) {
  const parts = [];
  for (const line of listing(folder)) {
    if (line.startsWith("f ")) parts.push(readFileSync(join(folder, line.slice(2))));
  }
  return Buffer.concat(parts).toString("latin1");
}

/**
 * A fake tool on its own PATH folder, a Node script that records its
 * environment, arguments, working folder, umask and HOME's entries into
 * `record`, with the digest of each argument that names a file, then runs
 * `then` (a real tool's path) or exits `exit` after `sleep` seconds, saying a
 * line on stdout and stderr first when `say` is set. A fake
 * `npm` sits in a folder whose package.json names npm, so the verifier reads a
 * version for it.
 */
export function fakeTool(root, name, { record, then, exit = 0, sleep = 0, say = false } = {}) {
  const top = fresh(root, `fake-${name}`);
  const bin = join(top, "bin");
  mkdirSync(bin);
  if (name === "npm") {
    writeFileSync(join(top, "package.json"), '{"name":"npm","version":"0.0.0-fake"}');
  }
  if (record) mkdirSync(record, { recursive: true });
  const body = `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const record = ${JSON.stringify(record ?? null)};
if (record !== null) {
  const files = {};
  for (const a of process.argv.slice(2)) {
    try {
      if (fs.statSync(a).isFile()) files[a] = createHash("sha256").update(fs.readFileSync(a)).digest("hex");
    } catch {}
  }
  let home = null;
  try { home = fs.readdirSync(process.env.HOME); } catch {}
  fs.writeFileSync(
    \`\${record}/${name}.\${process.hrtime.bigint()}.json\`,
    JSON.stringify({ env: process.env, args: process.argv.slice(2), cwd: process.cwd(), umask: process.umask(), home, files }),
  );
}
const then = ${JSON.stringify(then ?? null)};
const until = Date.now() + ${sleep * 1000};
while (Date.now() < until);
if (${say}) {
  process.stdout.write("fake ${name} says this on stdout\\n");
  process.stderr.write("fake ${name} says this on stderr\\n");
}
if (then === null) process.exit(${exit});
const run = spawnSync(then, process.argv.slice(2), { stdio: "inherit" });
process.exit(run.status ?? 1);
`;
  writeFileSync(join(bin, name), body, { mode: 0o755 });
  return bin;
}

/** What a fake tool recorded, one object per run, in run order. */
export const recorded = (record, name) =>
  readdirSync(record)
    .filter((n) => n.startsWith(`${name}.`))
    .sort((a, b) => (BigInt(a.split(".")[1]) < BigInt(b.split(".")[1]) ? -1 : 1))
    .map((n) => JSON.parse(readFileSync(join(record, n), "utf8")));

/** The real tool's path on this PATH. */
export function realTool(name) {
  for (const folder of (process.env.PATH ?? "").split(":")) {
    try {
      const path = join(folder, name);
      if (lstatSync(path) && (lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) {
        return path;
      }
    } catch {
      // Not here.
    }
  }
  throw new Error(`${name} is not on PATH`);
}

/** A PATH holding only `folders`, the running node's folder and the real npm's folder. */
export const toolPath = (...folders) =>
  [...folders, dirname(process.execPath), dirname(realTool("npm"))].join(":");
