// Where more than one reason fits, the earlier one is the answer: each fault
// runs alone, and again with every later fault beside it.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  TAG,
  changePrepared,
  commitOn,
  commitWithEntry,
  copyOf,
  emptyFolder,
  entryFor,
  explain,
  expectRefusal,
  git,
  makeRelease,
  renamed,
  toolCheckout,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : makeRelease();

// In the order of the refusals. A fault is applied after every later one.
const FAULTS = [
  ["usage: --from", ({ change, tag }) => (change.options.from = tag)],
  ["tool-unclean: untracked", ({ tool }) => writeFileSync(join(tool, "untracked"), "")],
  ["usage: --from", ({ change }) => (change.options.from = "v7")],
  [
    "manifest-invalid: --candidate-manifest-sha256",
    ({ change }) => (change.options["candidate-manifest-sha256"] = "0".repeat(64)),
  ],
  [
    "manifest-invalid: --prepared-manifest: manifest.version",
    ({ manifests }) => (manifests.prepared.version = 2),
  ],
  [
    "self-verification: --prepared-manifest",
    ({ root, tool, manifests }) =>
      (manifests.prepared.subject.repository.commit = git(root, tool, "rev-parse", "HEAD")),
  ],
  [
    "manifest-invalid: --candidate-manifest: manifest.subject.repository.tree",
    ({ manifests }) => (manifests.candidate.subject.repository.tree = "1".repeat(40)),
  ],
  [
    "builder-differs: manifest.build.builder.commit",
    ({ manifests }) => (manifests.prepared.build.builder.commit = null),
  ],
  [
    "not-descended: --prepared-manifest: manifest.subject.repository.commit",
    (release) =>
      renamed(release, "candidate", commitOn(release, release.commits.candidate, {}, [])),
  ],
  [
    "main-moved: refs/remotes/origin/main",
    ({ root, repo }) => git(root, repo, "update-ref", "-d", "refs/remotes/origin/main"),
  ],
  [
    `tag-exists: refs/tags/${TAG}`,
    ({ root, repo, commits }) => git(root, repo, "tag", TAG, commits.prepared),
  ],
  [
    "version-mismatch: --prepared-manifest: manifest.subject.product.version",
    ({ manifests }) => (manifests.prepared.subject.product.version = "7.1.0-beta.2"),
  ],
  [
    "rules-changed: scripts/release.py",
    ({ root, tool }) => {
      writeFileSync(join(tool, "scripts/release.py"), "\n# another\n", { flag: "a" });
      git(root, tool, "commit", "-q", "-a", "-m", "another");
    },
  ],
  [
    "explanation-invalid: version: must be one of 1",
    ({ change }) => (change.explained.version = 2),
  ],
  [
    "package-delta: cli/src/a.mjs",
    () => {},
    { "cli/src/a.mjs": { text: "changed\n", mode: 0o755 } },
  ],
  ["release-text: CHANGELOG.md: before the new section", () => {}, { "CHANGELOG.md": "# None\n" }],
  ["unexplained: docs/added.md", () => {}, { "docs/added.md": "Added.\n" }],
  [
    "explanation-unused: docs/absent.md",
    (release) => release.change.explained.entries.push(entryFor(release, "docs/absent.md")),
  ],
  [
    "subject-delta: assets/empty",
    (release) => {
      const { commit } = release.manifests.prepared.subject.repository;
      const line = emptyFolder(release, "empty");
      renamed(release, "prepared", commitWithEntry(release, commit, "assets", line));
    },
  ],
  [
    "subject-delta: --prepared-manifest: manifest.subject.cli.files[0].size",
    ({ manifests }) => (manifests.prepared.subject.cli.files[0].size += 1),
  ],
  [
    "archive-mismatch: --archive-sha256",
    ({ change }) => (change.options["archive-sha256"] = "0".repeat(64)),
  ],
];

function run(faults) {
  const release = copyOf(clean);
  release.tool = toolCheckout(release.root);
  release.change = { options: {}, explained: explain() };
  const files = Object.assign({}, ...faults.map(([, , changed]) => changed));
  if (Object.keys(files).length > 0) changePrepared(release, files);
  for (const [, apply] of faults.toReversed()) apply(release);
  const { change } = release;
  // The files of a refusal are written after every fault, so each manifest is
  // given with its own digest unless a fault says otherwise.
  expectRefusal(release, faults[0][0], change);
}

for (const [i, fault] of FAULTS.entries()) {
  test(`${i + 1}. ${fault[0]}, alone and before every later refusal`, () => {
    run([fault]);
    run(FAULTS.slice(i));
  });
}
