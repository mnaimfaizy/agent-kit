// Where more than one reason fits `published`, the earlier one is the answer:
// each fault runs alone, and again with every later fault beside it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  TAG,
  copyOf,
  expectUnpublished,
  followed,
  git,
  makeRelease,
  publish,
  recompressed,
  repacked,
  republished,
  toolCheckout,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : publish(makeRelease());

const zero = "0".repeat(64);
const TAG_REF = `refs/tags/${TAG}`;

// In the order of the refusals. A fault is applied after every later one.
const FAULTS = [
  ["usage: --gh", ({ change }) => (change.gh = "gh")],
  ["tool-unclean: untracked", ({ tool }) => writeFileSync(join(tool, "untracked"), "")],
  [
    "preparation-invalid: --preparation-sha256",
    ({ change }) => (change["preparation-sha256"] = zero),
  ],
  [
    "preparation-invalid: --preparation: version: must be one of 1",
    ({ preparation }) => (preparation.version = 2),
  ],
  [
    "self-verification: --preparation: candidate.commit",
    ({ root, tool, preparation }) =>
      (preparation.candidate.commit = git(root, tool, "rev-parse", "HEAD")),
  ],
  [
    "preparation-invalid: --prepared-manifest-sha256",
    ({ change }) => (change["prepared-manifest-sha256"] = zero),
  ],
  [
    "preparation-invalid: --preparation: prepared.manifest_sha256",
    ({ preparation }) => (preparation.prepared.manifest_sha256 = zero),
  ],
  [
    "preparation-invalid: --prepared-manifest: manifest.version",
    (release) => {
      release.manifests.prepared.version = 2;
      followed(release);
    },
  ],
  [
    "preparation-invalid: --preparation: prepared.commit",
    ({ preparation }) => (preparation.prepared.commit = "1".repeat(40)),
  ],
  [
    "preparation-invalid: --prepared-manifest: manifest.subject.repository.object_format",
    (release) => {
      release.manifests.prepared.subject.repository.object_format = "sha256";
      followed(release);
    },
  ],
  [
    "preparation-invalid: --prepared-manifest: manifest.subject.product.version",
    ({ preparation }) => (preparation.tag = "v7.1.0-beta.2"),
  ],
  [
    "preparation-invalid: --prepared-archive-sha256",
    ({ change }) => (change["prepared-archive-sha256"] = zero),
  ],
  [
    "preparation-invalid: --preparation: archive.sha256",
    ({ preparation }) => (preparation.archive.sha256 = zero),
  ],
  [
    "preparation-invalid: --prepared-archive: package/README.md",
    (release) => {
      const files = release.manifests.prepared.subject.archive_expected;
      files.find((file) => file.path === "package/README.md").sha256 = zero;
      followed(release);
    },
  ],
  [`tag-mismatch: ${TAG_REF}`, ({ root, repo }) => git(root, repo, "update-ref", "-d", TAG_REF)],
  ["registry-mismatch: --registry: name", ({ registry }) => (registry.name = "another")],
  [
    "registry-mismatch: --published-archive",
    ({ root, change }) => (change["published-archive"] = join(root, "absent")),
  ],
  [
    "registry-mismatch: --registry: dist.integrity",
    ({ registry }) => (registry.dist.integrity = "another"),
  ],
  [
    "provenance-unverified: --attestations: predicateType",
    ({ attestations }) => attestations.attestations.pop(),
  ],
  [
    "provenance-unverified: --trusted-root",
    ({ root, change }) => (change["trusted-root"] = join(root, "absent")),
  ],
  [
    "provenance-unverified: --gh: version",
    ({ says }) => (says.version = { stdout: "gh version 2.101.0 (2001-01-01)\n" }),
  ],
  ["provenance-unverified: --gh: attestation verify", ({ says }) => (says.verify = { status: 1 })],
  [
    "provenance-unverified: --gh: verificationResult.signature.certificate.issuer",
    ({ says }) =>
      (says.answer = ([{ verificationResult }]) => {
        verificationResult.signature.certificate.issuer = "another";
      }),
  ],
  [
    "contents-differ: --published-archive: package/README.md",
    (release) => {
      const archive = readFileSync(clean.publishedArchive);
      const change = (files) => (files["package/README.md"].text = "changed");
      republished(release, repacked(archive, change));
    },
  ],
  [
    "digest-unexplained: --digest-reason",
    (release) => republished(release, recompressed(readFileSync(clean.publishedArchive))),
  ],
];

function run(faults) {
  const release = copyOf(clean);
  release.tool = toolCheckout(release.root);
  Object.assign(release, { change: {}, says: {} });
  for (const [, apply] of faults.toReversed()) apply(release);
  expectUnpublished(release, faults[0][0], { options: release.change, gh: release.says });
}

for (const [i, fault] of FAULTS.entries()) {
  test(`${i + 1}. ${fault[0]}, alone and before every later refusal`, () => {
    run([fault]);
    run(FAULTS.slice(i));
  });
}
