// Pairs of two faults that fit two rows of `check`: the earlier row answers.

import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  copyOf,
  expectRefusal,
  makeClone,
  setOf,
  sha256,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const FILE = "verifier/scripts/verify-cli-package.mjs";
const CHANGED = Buffer.from("changed\n");

// One fault for each row, each of which can stand beside every other one.
const FAULTS = [
  ["set-files: extra", { files: { extra: CHANGED } }],
  [
    "approval-invalid: approval.json: signature, expires, use",
    { approval: (a) => (a.use = "test") },
  ],
  ["approval-invalid: approval.json: approver", { approval: (a) => (a.approver = "-") }],
  ["withdrawn: approval.json: state", { approval: (a) => (a.state = "withdrawn") }],
  [
    "digest: verifier/scripts/candidate-manifest.mjs",
    { approval: (a) => (a.verifier.files[1].sha256 = "1".repeat(64)) },
  ],
  ["expected-identity: expected.json: tag", { identity: (e) => (e.tag = "v1.0.0") }],
  [
    "verifier-commit: approval.json: verifier.commit: no ancestor",
    { approval: (a) => (a.verifier.commit = clone.commits.later) },
  ],
  [
    `verifier-file: ${FILE}`,
    { files: { [FILE]: CHANGED }, approval: (a) => (a.verifier.files[4].sha256 = sha256(CHANGED)) },
  ],
  ["published: approval.json", { approval: (a) => (a.publication_record_sha256 = "2".repeat(64)) }],
];

const both = (first, second) => ({
  identity: (e) => [first, second].forEach((fault) => fault.identity?.(e)),
  approval: (a) => [first, second].forEach((fault) => fault.approval?.(a)),
  files: { ...first.files, ...second.files },
});
const args = (change) => [
  "check",
  writeSet(clone.root, setOf(clone, change)),
  "--published",
  writeSet(clone.root, setOf(clone)),
];

test("each fault alone gives its own reason", () => {
  for (const [line, fault] of FAULTS) expectRefusal(clone, line, args(fault));
});

test("of two faults the one of the earlier row is reported", () => {
  FAULTS.forEach(([line, first], i) => {
    for (const [, second] of FAULTS.slice(i + 1)) {
      expectRefusal(clone, line, args(both(first, second)));
    }
  });
});

test("usage comes before every row, and a missing git before the set", () => {
  const [, damaged] = FAULTS[0];
  const [, folder] = args(damaged);
  const bin = mkdtempSync(join(clone.root, "bin-"));
  expectRefusal(clone, "usage: git", ["check", folder], { path: bin });
  expectRefusal(clone, "usage: --published", ["check", folder, "--published", folder]);
});

test("an unfit clone comes after equal commits, and before what needs an object", () => {
  const own = copyOf(clone);
  writeFileSync(join(own.repo, ".git/info/grafts"), "");
  const judged = (line, change) =>
    expectRefusal(own, line, ["check", writeSet(own.root, setOf(own, change))]);
  judged("verifier-commit: approval.json: verifier.commit: the release's own commit", {
    approval: (a) => (a.verifier.commit = a.release_commit),
  });
  judged("expected-identity: expected.json: tag", FAULTS[5][1]);
  judged("history: info/grafts", FAULTS[6][1]);
  judged("history: info/grafts", { identity: (e) => (e.repository.tree = "0".repeat(40)) });
  judged("history: info/grafts", FAULTS[7][1]);
});
