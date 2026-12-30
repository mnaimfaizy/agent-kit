// The contents and the digest of a published archive, and what `published`
// writes: both files, or none.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { compareArchive } from "./candidate-manifest.mjs";
import {
  RUN_URL,
  SKIP,
  TAG,
  argsOf,
  copyOf,
  expectPublished,
  expectUnpublished,
  git,
  integrityOf,
  makeRelease,
  publish,
  publishedOptions,
  recompressed,
  repacked,
  republished,
  runTool,
  sha256,
  withLink,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : publish(makeRelease());
const archive = SKIP ? null : readFileSync(clean.publishedArchive);
const REASON = "Another npm packed it.";

const schemaOf = (name) =>
  JSON.parse(readFileSync(new URL(`./${name}.schema.json`, import.meta.url), "utf8"));
const digestsOf = (bytes) => ({ sha256: sha256(bytes), sha512: integrityOf(bytes) });

test("the genuine release: every fact of both files, and every printed line", () => {
  const { expected, publication, lines, options } = expectPublished(clean);
  const { subject } = clean.manifests.prepared;
  const { name, version, engines } = subject.product;
  assert.deepEqual(expected.value, {
    version: 1,
    kind: "release",
    product: { name, version, engines },
    tag: TAG,
    repository: subject.repository,
    archive: digestsOf(archive),
    archive_expected: subject.archive_expected,
    archive_transformations: subject.archive_transformations,
  });
  const run = (...args) => git(clean.root, clean.repo, "rev-parse", ...args);
  const commitOf = (which) => ({
    commit: clean.commits[which],
    tree: run(`${clean.commits[which]}^{tree}`),
  });
  const { gh, ...rest } = publication.value;
  const object = run(`refs/tags/${TAG}`);
  assert.deepEqual(rest, {
    version: 1,
    tool: { commit: git(clean.root, clean.tool, "rev-parse", "HEAD") },
    tag: { name: TAG, object },
    candidate: commitOf("candidate"),
    prepared: commitOf("prepared"),
    prepared_archive: digestsOf(readFileSync(clean.archive)),
    published_archive: {
      ...digestsOf(archive),
      modes: clean.manifests.prepared.build.archive.modes,
    },
    digest: "same",
    reason: "none",
    run_url: RUN_URL,
    registry_sha256: sha256(readFileSync(options.registry)),
    attestations_sha256: sha256(readFileSync(options.attestations)),
    trusted_root_sha256: sha256(readFileSync(options["trusted-root"])),
    preparation_sha256: options["preparation-sha256"],
    prepared_manifest_sha256: options["prepared-manifest-sha256"],
    expected_sha256: expected.sha256,
  });
  assert.deepEqual(gh, { version: "2.102.0", sha256: sha256(readFileSync(clean.gh)) });
  assert.deepEqual(lines, [
    `refs/tags/${TAG}: ${object}`,
    `commit: ${clean.commits.prepared}`,
    "digest: same",
    `run: ${RUN_URL}`,
    `expected.json sha256: ${expected.sha256}`,
    `publication.json sha256: ${publication.sha256}`,
  ]);
  assert.deepEqual(problems(schemaOf("release-publication"), publication.value), []);
  assert.deepEqual(problems(schemaOf("cli-package-expected"), expected.value), []);
});

test("another digest with equal contents passes with a reason, and only with one", () => {
  const release = republished(copyOf(clean), recompressed(archive));
  const published = readFileSync(release.publishedArchive);
  assert.notEqual(sha256(published), sha256(archive));
  expectUnpublished(release, "digest-unexplained: --digest-reason");
  const { publication, expected, lines } = expectPublished(release, {
    options: { "digest-reason": REASON },
  });
  const { value } = publication;
  assert.equal(value.digest, "differs");
  assert.equal(value.reason, REASON);
  assert.deepEqual(value.prepared_archive, digestsOf(archive));
  const { modes: _, ...digests } = value.published_archive;
  assert.deepEqual(digests, digestsOf(published));
  assert.deepEqual(expected.value.archive, digestsOf(published));
  assert.ok(lines.includes("digest: differs"));
});

test("a reason for a digest that is the same is refused", () => {
  expectUnpublished(clean, "digest-unexplained: --digest-reason: same digest", {
    options: { "digest-reason": REASON },
  });
});

test("the mode that packing may change is recorded for the fetched archive", () => {
  const bin = "package/bin/x.mjs";
  for (const mode of [0o644, 0o755]) {
    const other = repacked(archive, (files) => (files[bin].mode = mode));
    const release = republished(copyOf(clean), other);
    const { publication } = expectPublished(release, { options: { "digest-reason": REASON } });
    const want = mode === 0o755 ? [{ path: bin, mode: "0755" }] : [];
    assert.deepEqual(publication.value.published_archive.modes, want);
  }
});

const CHANGES = {
  "one changed file": [
    "package/src/a.mjs",
    (bytes) =>
      repacked(bytes, (files) => (files["package/src/a.mjs"].text = "export const a = 2;\n")),
  ],
  "one more file": [
    "package/src/more.mjs",
    (bytes) => repacked(bytes, (files) => (files["package/src/more.mjs"] = { text: "" })),
  ],
  "one fewer": [
    "package/src/a.mjs",
    (bytes) => repacked(bytes, (files) => delete files["package/src/a.mjs"]),
  ],
  "another mode": [
    "package/src/a.mjs",
    (bytes) => repacked(bytes, (files) => (files["package/src/a.mjs"].mode = 0o755)),
  ],
  "a link": ["package/src/a.mjs", (bytes) => withLink(bytes, "package/src/a.mjs", "../bin/x.mjs")],
  "no archive": ["archive", () => Buffer.from("no archive")],
};

for (const [name, [path, change]] of Object.entries(CHANGES)) {
  test(`${name} is contents-differ, though the registry and gh agree with it`, () => {
    const release = republished(copyOf(clean), change(archive));
    const line = `contents-differ: --published-archive: ${path}`;
    expectUnpublished(release, line);
    // No reason ever helps against it.
    expectUnpublished(release, line, { options: { "digest-reason": REASON } });
    release.registry.dist.integrity = integrityOf(archive);
    expectUnpublished(release, "registry-mismatch: --registry: dist.integrity");
  });
}

test("repacking alone changes nothing that counts, so the changes above do", () => {
  const { archive_expected: files, archive_transformations: allowed } =
    clean.manifests.prepared.subject;
  compareArchive(repacked(archive), files, allowed);
  const release = republished(copyOf(clean), repacked(archive));
  expectPublished(release, { options: { "digest-reason": REASON } });
});

/** Runs `published` to its unexpected end; returns what is left in --out. */
function fails(release, change, run = {}) {
  const options = publishedOptions(release, change);
  const done = runTool(release, argsOf(options, "published"), run);
  assert.equal(done.stderr, "failed: unexpected error\n");
  assert.equal(done.stdout, "");
  assert.equal(done.status, 1);
  return readdirSync(options.out);
}

test("when the second file cannot be written, the first is taken away again", () => {
  const release = republished(copyOf(clean), recompressed(archive));
  // Makes publication.json by far the larger of the two.
  const options = { "digest-reason": "\u{1f600}".repeat(1000) };
  const { expected, publication } = expectPublished(release, { options });
  const blocks = Math.ceil(expected.bytes.length / 512) + 1;
  assert.ok(publication.bytes.length > blocks * 512);
  assert.deepEqual(fails(release, { options }, { blocks }), []);
  // With room for both, the same limit does no harm.
  const room = Math.ceil(publication.bytes.length / 512);
  expectPublished(release, { options }, { blocks: room });
});

test("a file that somebody else puts into --out is neither overwritten nor removed", () => {
  for (const name of ["expected.json", "publication.json"]) {
    const release = copyOf(clean);
    const out = join(release.root, "own-out");
    const change = { gh: { verify: { write: join(out, name) } }, options: { out } };
    mkdirSync(out);
    fails(release, change);
    assert.deepEqual(readdirSync(out), [name]);
    assert.equal(readFileSync(join(out, name), "utf8"), "another's");
  }
});

test("an unexpected error before gh prints one fixed line and leaves nothing", () => {
  const env = { TMPDIR: join(clean.root, "absent") };
  assert.deepEqual(fails(clean, {}, { env }), []);
});
