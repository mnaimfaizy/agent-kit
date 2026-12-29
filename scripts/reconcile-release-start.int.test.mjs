// The checks before any comparison, one fault at a time: each differs from the
// clean release in one point and gives exactly its own refusal.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import {
  FROM,
  SKIP,
  TAG,
  argsOf,
  commitOn,
  copyOf,
  expectPass,
  expectRefusal,
  git,
  makeRelease,
  optionsOf,
  renamed,
  runTool,
  sha256,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : makeRelease();

const REPOSITORY = "manifest.subject.repository";
const both = [
  ["candidate", "--candidate-manifest"],
  ["prepared", "--prepared-manifest"],
];

test("manifest-invalid: a manifest file that is not the one its digest names, or cannot be read", () => {
  const release = copyOf(clean);
  const folder = join(release.root, "folder");
  mkdirSync(folder);
  const large = join(release.root, "large.json");
  writeFileSync(large, "");
  truncateSync(large, 32 * 1024 * 1024 + 1);
  const pipe = join(release.root, "pipe");
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  for (const [which, option] of both) {
    const name = option.slice(2);
    for (const digest of ["0".repeat(64), "not a digest"]) {
      expectRefusal(release, `manifest-invalid: ${option}-sha256`, {
        options: { [`${name}-sha256`]: digest },
      });
    }
    for (const path of [folder, join(folder, "absent"), "/dev/null", pipe, large]) {
      expectRefusal(release, `manifest-invalid: ${option}`, { options: { [name]: path } });
    }
    const upper = sha256(serialise(release.manifests[which])).toUpperCase();
    expectRefusal(release, `manifest-invalid: ${option}-sha256`, {
      options: { [`${name}-sha256`]: upper },
    });
  }
});

test("manifest-invalid: a manifest that is not well formed", () => {
  const release = copyOf(clean);
  for (const [which, option] of both) {
    const manifest = release.manifests[which];
    const cases = [
      ["JSON", "{"],
      ["JSON", "[]"],
      ["JSON", Buffer.from('{"a":"\xff"}', "latin1")],
      ["canonical bytes", JSON.stringify(manifest, null, 2)],
      ["canonical bytes", `{"build":{},${serialise(manifest).toString("utf8").slice(1)}`],
      ["manifest.version", serialise({ ...manifest, version: 2 })],
      ["manifest.approved", serialise({ ...manifest, approved: true })],
      ["manifest.a\\u{a}b", serialise({ ...manifest, "a\nb": true })],
    ];
    for (const [detail, bytes] of cases) {
      expectRefusal(release, `manifest-invalid: ${option}: ${detail}`, {
        [`${which}Bytes`]: Buffer.from(bytes),
      });
    }
  }
});

test("manifest-invalid: a commit, tree or object format that is not the one Git has", () => {
  for (const [which, option] of both) {
    const { candidate, prepared } = clean.commits;
    const other = which === "candidate" ? prepared : candidate;
    const change = (key, value) => {
      const release = copyOf(clean);
      release.manifests[which].subject.repository[key] = value(release);
      expectRefusal(release, `manifest-invalid: ${option}: ${REPOSITORY}.${key}`);
    };
    change("object_format", () => "sha256");
    change("commit", () => "1".repeat(40));
    change("commit", ({ root, repo }) => git(root, repo, "rev-parse", `refs/tags/${FROM}`));
    change("tree", () => "1".repeat(40));
    change("tree", ({ root, repo }) => git(root, repo, "rev-parse", `${other}^{tree}`));
  }
});

test("self-verification: the tool's own revision is the candidate or the prepared commit", () => {
  for (const [which, option] of both) {
    const release = copyOf(clean);
    const commit = git(release.root, release.tool, "rev-parse", "HEAD");
    release.manifests[which].subject.repository.commit = commit;
    expectRefusal(release, `self-verification: ${option}`);
  }
});

test("builder-differs: two builder commits, or one that is not known", () => {
  const cases = [
    [null, undefined],
    [undefined, null],
    [null, null],
    ["1".repeat(40), undefined],
    [undefined, "1".repeat(40)],
  ];
  for (const commits of cases) {
    const release = copyOf(clean);
    for (const [i, [which]] of both.entries()) {
      if (commits[i] !== undefined) release.manifests[which].build.builder.commit = commits[i];
    }
    expectRefusal(release, "builder-differs: manifest.build.builder.commit");
  }
});

test("not-descended: a candidate beside the prepared commit, or after it", () => {
  const line = `not-descended: --prepared-manifest: ${REPOSITORY}.commit`;
  const beside = copyOf(clean);
  renamed(beside, "candidate", commitOn(beside, clean.commits.candidate, {}, []));
  expectRefusal(beside, line);
  const later = copyOf(clean);
  renamed(later, "candidate", commitOn(later, clean.commits.prepared, {}));
  expectRefusal(later, line);
});

test("main-moved: origin's main is not exactly the prepared commit", () => {
  const ref = "refs/remotes/origin/main";
  const line = `main-moved: ${ref}`;
  const { candidate, prepared } = clean.commits;
  const cases = [
    ["update-ref", ref, candidate],
    ["update-ref", "-d", ref],
  ];
  for (const args of cases) {
    const release = copyOf(clean);
    git(release.root, release.repo, ...args);
    // Neither another remote's `main` nor a tag of this name stands in for it.
    git(release.root, release.repo, "update-ref", "refs/remotes/other/main", prepared);
    git(release.root, release.repo, "update-ref", `refs/tags/${ref}`, prepared);
    expectRefusal(release, line);
  }
  const release = copyOf(clean);
  renamed(release, "prepared", commitOn(release, prepared, {}));
  git(release.root, release.repo, "update-ref", ref, prepared);
  expectRefusal(release, line);
});

test("tag-exists: the tag, at any object and however git can read it", () => {
  const { candidate, prepared } = clean.commits;
  const line = `tag-exists: refs/tags/${TAG}`;
  const cases = [
    ["tag", TAG, prepared],
    ["tag", TAG, candidate],
    ["tag", "-a", "-m", "made up", TAG, prepared],
    ["tag", TAG, `${prepared}:README.md`],
  ];
  for (const args of cases) {
    const release = copyOf(clean);
    git(release.root, release.repo, ...args);
    expectRefusal(release, line);
    git(release.root, release.repo, "pack-refs", "--all");
    expectRefusal(release, line);
  }
  for (const text of ["1".repeat(40), "no object id", ""]) {
    const release = copyOf(clean);
    writeFileSync(join(release.repo, ".git/refs/tags", TAG), `${text}\n`);
    expectRefusal(release, line);
  }
});

test("a branch, a remote's branch or a longer tag of that name is not the tag", () => {
  const release = copyOf(clean);
  const { prepared } = clean.commits;
  for (const ref of [`refs/heads/${TAG}`, `refs/remotes/origin/${TAG}`, `refs/tags/${TAG}/more`]) {
    git(release.root, release.repo, "update-ref", ref, prepared);
  }
  expectPass(release);
});

test("version-mismatch: a tag off the Release line, or a version that is not the tag's", () => {
  for (const tag of ["7.1.0-beta.1", "v7.1", "v7.1.0-gamma.1", "v7.1.0-beta", "--tag"]) {
    expectRefusal(clean, "version-mismatch: --tag", { options: { tag } });
  }
  const line = "version-mismatch: --prepared-manifest: manifest.subject.product.version";
  expectRefusal(clean, line, { options: { tag: "v7.1.0-beta.2" } });
  const release = copyOf(clean);
  release.manifests.prepared.subject.product.version = TAG;
  expectRefusal(release, line);
});

test("version-mismatch: a --from that is not the candidate's version, unless that is --tag", () => {
  const from = "v7.1.0-alpha.3";
  expectRefusal(clean, "version-mismatch: --from", { options: { from } });
  const release = copyOf(clean);
  release.manifests.candidate.subject.product.version = TAG.slice(1);
  // Past that check: with another --from, no pin of the clean release is accounted for.
  expectRefusal(release, "unexplained: README.md", { options: { from } });
});

test("rules-changed: a release script that is not the same in all three revisions", () => {
  const { candidate, prepared } = clean.commits;
  for (const path of ["scripts/release.py", "scripts/verify_release_snapshot.py"]) {
    for (const file of ["# another\n", null, { link: "elsewhere" }]) {
      const release = copyOf(clean);
      renamed(release, "prepared", commitOn(release, prepared, { [path]: file }));
      expectRefusal(release, `rules-changed: ${path}`);

      const earlier = copyOf(clean);
      const changed = commitOn(earlier, candidate, { [path]: file });
      renamed(earlier, "candidate", changed);
      renamed(earlier, "prepared", commitOn(earlier, prepared, {}, [changed.commit]));
      expectRefusal(earlier, `rules-changed: ${path}`);
    }
  }
});

test("a relative path and both option forms are accepted", () => {
  const joined = ([command, ...rest]) => [
    command,
    ...rest.flatMap((name, i) => (i % 2 === 0 ? [`${name}=${rest[i + 1]}`] : [])),
  ];
  for (const form of [(args) => args, joined]) {
    const run = runTool(clean, form(argsOf(optionsOf(clean, { options: { repo: "repo" } }))));
    assert.equal(run.stderr, "");
    assert.equal(run.status, 0);
  }
});
