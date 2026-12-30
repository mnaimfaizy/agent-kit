// `make`: what it writes and prints, each reason with exactly its detail, and
// that a refusal or a failed write leaves nothing in --out.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import {
  DARWIN,
  SET_FILES,
  SKIP,
  TAG,
  VERIFIER_PATHS,
  VERSION,
  contentsOf,
  copyOf,
  expectPass,
  expectRefusal,
  expectUnmade,
  git,
  identityOf,
  makeArgs,
  makeClone,
  makeOptions,
  recordOf,
  runTool,
  setOf,
  sha256,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const unmade = (line, change, how) => expectUnmade(clone, line, change, how);
const OTHER = "1".repeat(64);

test("make writes the whole set from Git's objects, and check passes on it", () => {
  const own = copyOf(clone);
  // None of these may reach a set: they are the working tree's.
  for (const path of VERIFIER_PATHS.filter((name) => name.endsWith(".mjs"))) {
    const target = join(own.repo, path);
    writeFileSync(target, `${readFileSync(target, "utf8")}\n// changed\n`);
  }
  const options = makeOptions(own);
  const lines = expectPass(own, makeArgs(options));
  const record = readFileSync(options.record);
  const want = setOf(own, { approval: (a) => (a.publication_record_sha256 = sha256(record)) });
  const digests = Object.fromEntries(
    Object.entries(want).map(([path, bytes]) => [path, sha256(bytes)]),
  );
  assert.deepEqual(contentsOf(options.out), digests);
  assert.deepEqual(Object.keys(digests).sort(), [...SET_FILES].sort());
  assert.deepEqual(lines, [
    `version: ${VERSION}`,
    `release commit: ${own.commits.release}`,
    `verifier commit: ${own.commits.verifier}`,
    `approval.json sha256: ${digests["approval.json"]}`,
    `expected.json sha256: ${digests["expected.json"]}`,
    `the record's archive_install used verifier commit: ${own.commits.verifier}`,
    "the record's registry_install used verifier commit: none",
    "not known: whether the Publication record is accepted; whoever runs this says so",
    "not compared with a published set",
    "not proven: the archive's digests, the record's digest and approver",
  ]);
  expectPass(own, ["check", options.out]);
});

test("a set may be written into the clone itself, where check-all finds it", () => {
  const own = copyOf(clone);
  const out = join(own.repo, "release-approvals", VERSION);
  mkdirSync(out, { recursive: true });
  expectPass(own, makeArgs(makeOptions(own, { options: { out } })));
  const lines = expectPass(own, ["check-all"]);
  assert.equal(lines[0], `release-approvals/${VERSION}: approved`);
});

test("usage: each option once and with its value, and nothing else", () => {
  const options = makeOptions(clone);
  const usage = (detail, args) => expectRefusal(clone, `usage: ${detail}`, args);
  usage("option", [...makeArgs(options), "--repo", clone.repo]);
  usage("option", [...makeArgs(options), "--without-history"]);
  usage("folder", [...makeArgs(options), options.out]);
  for (const name of Object.keys(options)) {
    usage(`--${name}`, [...makeArgs(options), `--${name}`, "x"]);
    usage(`--${name}`, makeArgs({ ...options, [name]: "" }));
    const { [name]: _, ...rest } = options;
    usage(`--${name}`, makeArgs(rest));
    usage(`--${name}`, [...makeArgs(rest), `--${name}`]);
  }
  assert.deepEqual(readdirSync(options.out), []);
  expectPass(clone, [
    "make",
    ...Object.entries(options).map(([name, value]) => `--${name}=${value}`),
  ]);
});

test("usage: the approver, a commit in full, an empty folder, the platform and git", () => {
  for (const approver of ["-a", "a b", "@a", "a".repeat(40), "a\nb"]) {
    unmade("usage: --approver", { options: { approver } });
  }
  const { verifier } = clone.commits;
  for (const commit of [verifier.slice(0, 12), "main", verifier.toUpperCase(), `${verifier}\n`]) {
    unmade("usage: --verifier-commit", { options: { "verifier-commit": commit } });
  }
  const full = mkdtempSync(join(clone.root, "full-"));
  writeFileSync(join(full, "own"), "own");
  for (const out of [full, join(full, "own"), join(full, "absent")]) {
    unmade("usage: --out", { options: { out } });
  }
  // Not a mode without the right to read: a run as root could still list it.
  const closed = mkdtempSync(join(clone.root, "closed-"));
  const code = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const list = fs.readdirSync;
    fs.readdirSync = (path, ...rest) => {
      if (path === ${JSON.stringify(closed)}) throw new Error("made up");
      return list(path, ...rest);
    };
    syncBuiltinESMExports();`;
  const nodeArgs = ["--import", `data:text/javascript,${encodeURIComponent(code)}`];
  unmade("usage: --out", { options: { out: closed } }, { nodeArgs });
  assert.deepEqual(readdirSync(full), ["own"]);
  unmade("usage: platform", {}, { nodeArgs: DARWIN });
  unmade("usage: git", {}, { path: full });
});

test("history: an unfit clone, before any given file is judged", () => {
  const own = copyOf(clone);
  writeFileSync(join(own.repo, ".git/shallow"), `${own.commits.verifier}\n`);
  expectUnmade(own, "history: shallow", { bytes: { record: "{}", expected: "{}" } });
});

test("record-invalid: the file, its digest, its form and its bytes", () => {
  const { root } = clone;
  const invalid = (detail, change) => unmade(`record-invalid: --record${detail}`, change);
  invalid("", { options: { record: join(root, "absent") } });
  invalid("", { options: { record: root } });
  invalid("-sha256", { options: { "record-sha256": OTHER } });
  invalid("-sha256", { options: { "record-sha256": "x" } });
  const record = recordOf(clone);
  for (const text of ["{", Buffer.from([0x22, 0xff, 0x22])]) {
    invalid(": JSON", { bytes: { record: text } });
  }
  invalid(": the file: must be of type object", { bytes: { record: "null" } });
  invalid(": canonical bytes", { bytes: { record: `${serialise(record)}\n` } });
  invalid(': the file: unknown key "accepted"', { late: (r) => (r.accepted = true) });
  for (const key of Object.keys(record)) {
    invalid(`: the file: the ${key} key is missing`, { late: (r) => delete r[key] });
  }
});

test("record-invalid: values of the record that do not agree with each other", () => {
  const invalid = (key, change) => unmade(`record-invalid: --record: ${key}`, change);
  invalid("publication_sha256", { late: (r) => (r.publication_sha256 = OTHER) });
  invalid("publication_sha256", { late: (r) => (r.publication.registry_sha256 = OTHER) });
  for (const install of ["archive_install", "registry_install"]) {
    const each = (key, change) =>
      invalid(`${install}.${key}`, { record: (r) => change(r[install]) });
    each("kind", (line) => (line.kind = "candidate"));
    each("expected_sha256", (line) => (line.expected_sha256 = OTHER));
    each("archive.sha256", (line) => (line.archive.sha256 = OTHER));
    each("product.name", (line) => (line.product.name = "another"));
    for (const version of [TAG, "7.1.0-beta.2"]) {
      each("product.version", (line) => (line.product.version = version));
    }
  }
  const tag = (name) => ({ record: (r) => (r.publication.tag.name = name) });
  invalid("archive_install.product.version", tag(VERSION));
  invalid("archive_install.product.version", tag(`V${VERSION}`));
});

test("expected-identity: not the file that the record names", () => {
  const { root } = clone;
  const line = "expected-identity: --expected";
  unmade(line, { options: { expected: join(root, "absent") } });
  unmade(line, { options: { expected: root } });
  unmade(line, { bytes: { expected: `${serialise(identityOf(clone))}\n` } });
});

test("expected-identity: a file that is no release's identity, or not the record's", () => {
  // The record is made from a good identity, and names the digest of this one.
  const named = (change) => {
    const identity = identityOf(clone);
    change(identity);
    const expected = serialise(identity);
    const record = recordOf(clone);
    const digest = sha256(expected);
    record.publication.expected_sha256 = digest;
    record.archive_install.expected_sha256 = digest;
    record.registry_install.expected_sha256 = digest;
    record.publication_sha256 = sha256(serialise(record.publication));
    return { bytes: { expected, record: serialise(record) } };
  };
  const line = "expected-identity: --expected";
  unmade(
    line,
    named((e) => (e.SECRET = "SECRET")),
  );
  unmade(
    line,
    named((e) => delete e.kind),
  );
  unmade(
    line,
    named((e) => (e.kind = "candidate")),
  );
  const differs = (key, change) => unmade(`${line}: ${key}`, named(change));
  differs("tag", (e) => (e.tag = "v7.1.0-beta.2"));
  differs("repository.commit", (e) => (e.repository.commit = clone.commits.later));
  differs("repository.tree", (e) => (e.repository.tree = "0".repeat(40)));
  differs("archive.sha256", (e) => (e.archive.sha256 = OTHER));
  differs("archive.sha512", (e) => (e.archive.sha512 = `sha512-${"A".repeat(86)}==`));
  differs("product.name", (e) => (e.product.name = "another"));
  differs("product.version", (e) => (e.product.version = "7.1.0-beta.2"));
});

test("verifier-commit: the candidate, the release, a later commit or no commit", () => {
  const { commits, tree } = clone;
  const refusedAt = (commit, detail = "") =>
    unmade(`verifier-commit: --verifier-commit${detail}`, {
      options: { "verifier-commit": commit },
    });
  refusedAt(commits.candidate, ": the record's candidate");
  refusedAt(commits.release, ": the release's own commit");
  refusedAt(commits.later, ": no ancestor");
  refusedAt(commits.other, ": no ancestor");
  refusedAt(tree);
  refusedAt("0".repeat(40));
  refusedAt("0".repeat(64));
});

test("verifier-commit: a release that this clone does not have as the record says", () => {
  const moved = (commit, tree) => ({
    identity: (e) => Object.assign(e.repository, { commit, tree }),
    record: (r) => Object.assign(r.publication.prepared, { commit, tree }),
  });
  const zero = "0".repeat(40);
  unmade("verifier-commit: --record: publication.prepared.commit", moved(zero, zero));
  unmade(
    "verifier-commit: --expected: repository.tree",
    moved(clone.commits.release, clone.commits.release),
  );
  unmade("verifier-commit: --expected: repository.object_format", {
    identity: (e) => (e.repository.object_format = "sha256"),
  });
});

test("verifier-file: the verifier's commit does not hold each of the five files", () => {
  const own = copyOf(clone);
  for (const path of VERIFIER_PATHS) {
    git(own, "read-tree", own.commits.verifier);
    git(own, "rm", "-q", "--cached", path);
    const first = git(own, "commit-tree", git(own, "write-tree"), "-m", "made up");
    const second = git(own, "commit-tree", own.tree, "-p", first, "-m", "made up");
    expectUnmade(own, `verifier-file: ${path}`, {
      identity: (e) => (e.repository.commit = second),
      record: (r) => (r.publication.prepared.commit = second),
      options: { "verifier-commit": first },
    });
  }
});

test("the finished set is judged as check judges it, before anything is written", () => {
  const version = "7.1";
  unmade("approval-invalid: approval.json: product.version", {
    identity: (e) => {
      e.tag = `v${version}`;
      e.product.version = version;
    },
    record: (r) => {
      r.publication.tag.name = `v${version}`;
      r.archive_install.product.version = version;
      r.registry_install.product.version = version;
    },
  });
});

test("the earlier reason wins", () => {
  const { candidate } = clone.commits;
  const late = { options: { "verifier-commit": candidate } };
  const expected = { expected: "{}" };
  unmade("usage: --approver", { options: { approver: "-", "record-sha256": OTHER } });
  unmade("record-invalid: --record-sha256", {
    bytes: expected,
    options: { "record-sha256": OTHER, "verifier-commit": candidate },
  });
  unmade("expected-identity: --expected", { bytes: expected, ...late });
});

test("a write that fails leaves nothing, and its error shows no contents", () => {
  const options = makeOptions(clone);
  // One file of the verifier is over this limit, and the one before it is not.
  const run = runTool(clone, makeArgs(options), { blocks: 80 });
  assert.equal(run.stderr, "failed: unexpected error\n");
  assert.equal(run.stdout, "");
  assert.equal(run.status, 1);
  assert.deepEqual(readdirSync(options.out), []);
});
