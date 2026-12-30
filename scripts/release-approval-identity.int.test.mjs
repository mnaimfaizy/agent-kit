// Rows 6 and 7 of `check`: each file against its digest, and the expected
// identity against the approval.

import { test as nodeTest } from "node:test";

import {
  SET_FILES,
  SKIP,
  VERIFIER_PATHS,
  VERSION,
  makeClone,
  refused,
  setOf,
  sha256,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const good = SKIP ? null : setOf(clone);
const OTHER = "1".repeat(64);

test("digest: each file changed alone, and each digest changed alone", () => {
  for (const path of SET_FILES.slice(1)) {
    const files = { [path]: Buffer.concat([good[path], Buffer.from("\n")]) };
    refused(clone, `digest: ${path}`, { files });
  }
  refused(clone, "digest: expected.json", { approval: (a) => (a.expected_sha256 = OTHER) });
  VERIFIER_PATHS.forEach((path, i) =>
    refused(clone, `digest: verifier/${path}`, {
      approval: (a) => (a.verifier.files[i].sha256 = OTHER),
    }),
  );
});

test("expected-identity: a file the verifier does not read, or a candidate's", () => {
  const whole = (identity) => refused(clone, "expected-identity: expected.json", { identity });
  whole((e) => (e.version = 2));
  whole((e) => (e.kind = "candidate"));
  whole((e) => (e["SECRET"] = "SECRET"));
  whole((e) => delete e.tag);
  whole((e) => delete e.kind);
  whole((e) => (e.archive_expected[0].path = "package/../SECRET"));
  whole((e) => (e.archive_expected[0].path = "SECRET"));
  whole((e) => (e.archive.sha512 = "SECRET"));
  const bytes = Buffer.from(`${good["expected.json"]}\n`);
  refused(clone, "expected-identity: expected.json", {
    files: { "expected.json": bytes },
    approval: (a) => (a.expected_sha256 = sha256(bytes)),
  });
});

test("expected-identity: another package, version, commit or tag than the approval's", () => {
  const { later } = clone.commits;
  const differs = (key, change) =>
    refused(clone, `expected-identity: expected.json: ${key}`, change);
  differs("product.name", { identity: (e) => (e.product.name = "another") });
  differs("product.version", { identity: (e) => (e.product.version = "7.1.0-beta.2") });
  differs("product.version", { approval: (a) => (a.product.version = "7.1.0-beta.2") });
  differs("repository.commit", { identity: (e) => (e.repository.commit = later) });
  differs("repository.commit", { approval: (a) => (a.release_commit = later) });
  for (const tag of [VERSION, "v7.1.0-beta.2", `V${VERSION}`]) {
    differs("tag", { identity: (e) => (e.tag = tag) });
  }
});
