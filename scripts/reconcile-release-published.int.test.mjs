// A published release against its preparation.json, its tag and the registry's
// answer: each fault differs from the genuine release in one point.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import {
  SKIP,
  TAG,
  commitOn,
  copyOf,
  expectUnpublished,
  followed,
  git,
  integrityOf,
  makeRelease,
  program,
  publish,
  realTool,
  recompressed,
  sha256,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : publish(makeRelease());

const NEXT = "provenance-unverified: not built";
const TAG_REF = `refs/tags/${TAG}`;
const zero = "0".repeat(64);

/** Paths that hold no readable file of a fitting size. */
function unfit(release, limit) {
  const folder = join(release.root, "folder");
  mkdirSync(folder);
  const large = join(release.root, "large");
  writeFileSync(large, "");
  truncateSync(large, limit + 1);
  const pipe = join(release.root, "pipe");
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  return [folder, join(folder, "absent"), "/dev/null", pipe, large];
}

const MIB = 1024 * 1024;

test("the genuine release passes every check so far, and no result is written for it", () => {
  expectUnpublished(clean, NEXT);
  // Neither moved main nor a second tag matters after the cut.
  const later = copyOf(clean);
  const { candidate, prepared } = clean.commits;
  git(later.root, later.repo, "update-ref", "refs/remotes/origin/main", candidate);
  git(later.root, later.repo, "tag", `${TAG}-other`, prepared);
  expectUnpublished(later, NEXT);
});

test("preparation-invalid: each file is the one its digest names, and can be read", () => {
  const release = copyOf(clean);
  const small = unfit(release, 32 * MIB);
  const large = join(release.root, "large-archive");
  writeFileSync(large, "");
  truncateSync(large, 64 * MIB + 1);
  for (const [name, paths] of [
    ["preparation", small],
    ["prepared-manifest", small],
    ["prepared-archive", [...small.slice(0, -1), large]],
  ]) {
    for (const digest of [zero, "not a digest"]) {
      expectUnpublished(release, `preparation-invalid: --${name}-sha256`, {
        options: { [`${name}-sha256`]: digest },
      });
    }
    for (const path of paths) {
      expectUnpublished(release, `preparation-invalid: --${name}`, { options: { [name]: path } });
    }
  }
});

test("preparation-invalid: preparation.json is not well formed", () => {
  const { preparation } = clean;
  const { tag: _, ...untagged } = preparation;
  const changed = (change) => serialise({ ...preparation, ...change });
  for (const [detail, bytes] of [
    ["JSON", "{"],
    ["JSON", "[]"],
    ["JSON", Buffer.from('{"a":"\xff"}', "latin1")],
    ["JSON", Buffer.concat([Buffer.from("\ufeff"), serialise(preparation)])],
    ["version: must be one of 1", changed({ version: 2 })],
    ["the file: the tag key is missing", serialise(untagged)],
    ['the file: unknown key "approved"', changed({ approved: true })],
    ["canonical bytes", JSON.stringify(preparation, null, 2)],
    ["canonical bytes", `{"archive":{},${serialise(preparation).toString("utf8").slice(1)}`],
  ]) {
    expectUnpublished(clean, `preparation-invalid: --preparation: ${detail}`, {
      bytes: { preparation: bytes },
    });
  }
});

test("self-verification: the tool's own revision is a commit that preparation.json names", () => {
  for (const which of ["candidate", "prepared"]) {
    const release = copyOf(clean);
    release.preparation[which].commit = git(release.root, release.tool, "rev-parse", "HEAD");
    expectUnpublished(release, `self-verification: --preparation: ${which}.commit`);
  }
});

test("preparation-invalid: a manifest that preparation.json does not name, or a bad one", () => {
  const refused = (detail, change) => {
    const release = copyOf(clean);
    change(release);
    expectUnpublished(release, `preparation-invalid: ${detail}`);
  };
  refused("--preparation: prepared.manifest_sha256", ({ manifests }) => {
    manifests.prepared.build.tools.npm = "0.0.1";
  });
  refused("--prepared-manifest: manifest.version", (release) => {
    release.manifests.prepared.version = 2;
    followed(release);
  });
  for (const [detail, bytes] of [
    ["JSON", Buffer.from("{")],
    ["canonical bytes", Buffer.from(JSON.stringify(clean.manifests.prepared, null, 2))],
  ]) {
    const release = copyOf(clean);
    release.preparation.prepared.manifest_sha256 = sha256(bytes);
    expectUnpublished(release, `preparation-invalid: --prepared-manifest: ${detail}`, {
      bytes: { "prepared-manifest": bytes },
    });
  }
});

test("preparation-invalid: a commit or tree that differs, or that Git does not have", () => {
  const other = "1".repeat(40);
  for (const key of ["commit", "tree"]) {
    const differs = copyOf(clean);
    differs.preparation.prepared[key] = other;
    expectUnpublished(differs, `preparation-invalid: --preparation: prepared.${key}`);

    const absent = copyOf(clean);
    absent.preparation.prepared[key] = other;
    absent.manifests.prepared.subject.repository[key] = other;
    const detail = `--prepared-manifest: manifest.subject.repository.${key}`;
    expectUnpublished(followed(absent), `preparation-invalid: ${detail}`);
  }
});

test("preparation-invalid: a version that is not the tag's", () => {
  const line = "preparation-invalid: --prepared-manifest: manifest.subject.product.version";
  for (const tag of ["v7.1.0-beta.2", TAG.slice(1), TAG.toUpperCase()]) {
    const release = copyOf(clean);
    release.preparation.tag = tag;
    expectUnpublished(release, line);
  }
});

test("preparation-invalid: a prepared archive that preparation.json or the manifest is not of", () => {
  const release = copyOf(clean);
  release.archive = join(release.root, "other.tgz");
  writeFileSync(release.archive, recompressed(readFileSync(clean.archive)));
  expectUnpublished(release, "preparation-invalid: --preparation: archive.sha256");
  release.preparation.archive.sha256 = sha256(readFileSync(release.archive));
  expectUnpublished(release, "preparation-invalid: --preparation: archive.sha512");
  expectUnpublished(followed(release), NEXT);

  const contents = copyOf(clean);
  const entry = contents.manifests.prepared.subject.archive_expected[0];
  entry.sha256 = zero;
  const line = `preparation-invalid: --prepared-archive: ${entry.path}`;
  expectUnpublished(followed(contents), line);
});

test("tag-mismatch: a tag that is missing, unreadable, or not annotated", () => {
  const { candidate, prepared } = clean.commits;
  const cases = [
    [TAG_REF, ["update-ref", "-d", TAG_REF]],
    [`${TAG_REF}: no annotated tag`, ["update-ref", TAG_REF, prepared]],
    [`${TAG_REF}: no annotated tag`, ["update-ref", TAG_REF, `${prepared}:README.md`]],
    [`${TAG_REF}: object`, ["tag", "-f", "-a", "-m", "made up", TAG, candidate]],
    [`${TAG_REF}: type`, ["tag", "-f", "-a", "-m", "made up", TAG, `${prepared}^{tree}`]],
    [`${TAG_REF}: type`, ["tag", "-f", "-a", "-m", "made up", TAG, TAG_REF]],
  ];
  for (const [detail, args] of cases) {
    const release = copyOf(clean);
    git(release.root, release.repo, ...args);
    // A branch of that name does not stand in for the tag.
    git(release.root, release.repo, "update-ref", `refs/heads/${TAG}`, prepared);
    expectUnpublished(release, `tag-mismatch: ${detail}`);
    git(release.root, release.repo, "pack-refs", "--all");
    expectUnpublished(release, `tag-mismatch: ${detail}`);
  }
  for (const [text, detail] of [
    ["1".repeat(40), ": no annotated tag"],
    ["no object id", ""],
    ["", ""],
  ]) {
    const release = copyOf(clean);
    writeFileSync(join(release.repo, ".git/refs/tags", TAG), `${text}\n`);
    expectUnpublished(release, `tag-mismatch: ${TAG_REF}${detail}`);
  }
});

test("tag-mismatch: a tag object under another name, or on a commit after the prepared one", () => {
  const { prepared } = clean.commits;
  const renamed = copyOf(clean);
  const run = (release, ...args) => git(release.root, release.repo, ...args);
  run(renamed, "tag", "-a", "-m", "made up", "v7.1.0-beta.2", prepared);
  run(renamed, "update-ref", TAG_REF, run(renamed, "rev-parse", "refs/tags/v7.1.0-beta.2"));
  expectUnpublished(renamed, `tag-mismatch: ${TAG_REF}: tag`);

  // The same tree, so that only the commit tells them apart.
  const later = copyOf(clean);
  const { commit } = commitOn(later, prepared, {});
  run(later, "tag", "-f", "-a", "-m", "made up", TAG, commit);
  expectUnpublished(later, `tag-mismatch: ${TAG_REF}: object`);
});

test("tag-mismatch: the right tag from a git that then fails", () => {
  const release = copyOf(clean);
  const folder = join(release.root, "programs");
  mkdirSync(folder);
  const real = realTool("git");
  program(
    join(folder, "git"),
    `'${real}' "$@"; status=$?\ncase "$*" in *"cat-file tag"*) exit 1 ;; esac\nexit $status`,
  );
  const path = `${folder}:${process.env.PATH}`;
  expectUnpublished(release, `tag-mismatch: ${TAG_REF}: no annotated tag`, {}, { path });
});

test("registry-mismatch: a registry's answer that cannot be read or is not well formed", () => {
  const release = copyOf(clean);
  for (const path of unfit(release, 32 * MIB)) {
    expectUnpublished(release, "registry-mismatch: --registry", { options: { registry: path } });
  }
  const text = JSON.stringify(clean.registry);
  for (const [detail, bytes] of [
    ["JSON", ""],
    ["JSON", "[]"],
    ["JSON", Buffer.from('{"a":"\xff"}', "latin1")],
    ["a repeated key", `{"name":"another",${text.slice(1)}`],
    ["a repeated key", text.replace('"dist":{', '"dist":{"\\u0069ntegrity":"another",')],
  ]) {
    expectUnpublished(release, `registry-mismatch: --registry: ${detail}`, {
      bytes: { registry: Buffer.from(bytes) },
    });
  }
});

test("registry-mismatch: another package, version or integrity", () => {
  const integrity = integrityOf(readFileSync(clean.publishedArchive));
  const several = `${integrity} ${integrityOf(Buffer.from("another"))}`;
  const cases = [
    ["name", (r) => (r.name = "another")],
    ["name", (r) => delete r.name],
    ["version", (r) => (r.version = "7.1.0-beta.2")],
    ["version", (r) => (r.version = TAG)],
    ["dist.integrity", (r) => delete r.dist],
    ["dist.integrity", (r) => (r.dist = [integrity])],
    ["dist.integrity", (r) => delete r.dist.integrity],
    ["dist.integrity", (r) => (r.dist.integrity = [integrity])],
    ["dist.integrity", (r) => (r.dist.integrity = several)],
    ["dist.integrity", (r) => (r.dist.integrity = ` ${integrity}`)],
    ["dist.integrity", (r) => (r.dist.integrity = integrityOf(Buffer.from("another")))],
  ];
  for (const [key, change] of cases) {
    const release = copyOf(clean);
    change(release.registry);
    expectUnpublished(release, `registry-mismatch: --registry: ${key}`);
  }
});

test("registry-mismatch: a published archive that cannot be read or is not the registry's", () => {
  const release = copyOf(clean);
  const paths = unfit(release, 64 * MIB);
  for (const path of paths) {
    expectUnpublished(release, "registry-mismatch: --published-archive", {
      options: { "published-archive": path },
    });
  }
  const other = recompressed(readFileSync(clean.publishedArchive));
  const change = { bytes: { "published-archive": other } };
  expectUnpublished(release, "registry-mismatch: --registry: dist.integrity", change);
  // An answer that fits is only consistent: the later checks decide.
  release.registry.dist.integrity = integrityOf(other);
  expectUnpublished(release, NEXT, change);
});
