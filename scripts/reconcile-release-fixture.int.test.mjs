// What the real `prepare` makes of the made-up releases: the suites of the
// tool rest on it, so each case it must hold is checked here on its own.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { SCHEMA_FILE } from "./candidate-manifest-fixtures.mjs";
import {
  FROM,
  PINNED,
  SKIP,
  TAG,
  expectRefusal,
  git,
  makeRelease,
  releaseFiles,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const changed = ({ root, repo, commits }) =>
  git(root, repo, "diff", "--name-only", commits.candidate, commits.prepared).split("\n");
const textOf = ({ repo }, path) => readFileSync(join(repo, path), "utf8");

test("a pre-release: prepare rewrites the pins, the Status line and the release texts alone", () => {
  const release = makeRelease();
  assert.deepEqual(changed(release), ["CHANGELOG.md", ...PINNED, `release-notes/${TAG}.md`].sort());
  const old = releaseFiles(FROM);
  assert.ok(textOf(release, "README.md").includes("**Status:** pre-release (`7.1.0-beta`)"));
  assert.ok(old["README.md"].includes("**Status:** pre-release (`7.1.0-alpha`)"));
  const guide = textOf(release, "docs/guide.md").split("\n");
  const was = old["docs/guide.md"].split("\n");
  const moved = guide.flatMap((line, i) => (line === was[i] ? [] : [i]));
  assert.deepEqual(
    moved.map((i) => was[i].includes(FROM.slice(1)) && guide[i].includes(TAG.slice(1))),
    [true, true, true],
  );
  for (const kept of ["or earlier", "is broken", "release:history"]) {
    assert.ok(
      guide.some((line) => line.includes(kept) && line.includes(FROM)),
      kept,
    );
  }
  assert.ok(guide.includes(`- fixture@${FROM}`));
  assert.equal(textOf(release, "docs/windows.md"), `\ufeffPin fixture@${TAG}\r\nand no more.\r\n`);
  assert.match(textOf(release, "CHANGELOG.md"), /## \[Unreleased\]\n\n## \[7\.1\.0-beta\.1\] - /);
  assert.equal(
    git(release.root, release.repo, "rev-list", "--parents", "-1", "HEAD").split(" ").length,
    3,
  );

  const schema = JSON.parse(readFileSync(SCHEMA_FILE, "utf8"));
  const builders = Object.values(release.manifests).map((manifest) => {
    assert.deepEqual(problems(schema, manifest), []);
    return manifest.build.builder;
  });
  const commit = git(release.root, release.tool, "rev-parse", "HEAD");
  assert.deepEqual(builders, Array(2).fill({ commit, from_candidate: false }));
  expectRefusal(release, "not-built: comparison");
});

test("a stable --from: prepare moves only what is shaped like a pin", () => {
  const release = makeRelease({ from: "v7.0.0", tag: "v7.1.0-alpha.1" });
  assert.deepEqual(changed(release), ["CHANGELOG.md", ...PINNED].sort());
  const guide = textOf(release, "docs/guide.md");
  assert.ok(guide.includes("Use `fixture@v7.1.0-alpha.1`, e.g. `v7.1.0-alpha.1`."));
  assert.ok(guide.includes("The `7.0.0` line is prose."));
  expectRefusal(release, "not-built: comparison");
});
