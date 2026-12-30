// `check`: how a run may start, and what it says of a set that passes.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  DARWIN,
  SET_FILES,
  SKIP,
  VERSION,
  expectPass,
  expectRefusal,
  makeClone,
  passes,
  setOf,
  sha256,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const good = SKIP ? null : setOf(clone);
const OTHER = "1".repeat(64);

test("a good set passes, and the output says what was not compared or proven", () => {
  const folder = writeSet(clone.root, good);
  assert.deepEqual(expectPass(clone, ["check", folder]), [
    `set: ${folder}`,
    `version: ${VERSION}`,
    `release commit: ${clone.commits.release}`,
    `verifier commit: ${clone.commits.verifier}`,
    `approval.json sha256: ${sha256(good["approval.json"])}`,
    `expected.json sha256: ${sha256(good["expected.json"])}`,
    "compared: the approval with each file it names, and the commits and the verifier files with this clone",
    "not compared with a published set",
    "not proven: the archive's digests, the record's digest and approver",
  ]);
});

test("the folder itself may be a link, and a set in the clone is named as the working tree's", () => {
  const folder = writeSet(clone.root, good);
  const link = `${folder}-link`;
  symlinkSync(folder, link);
  assert.equal(expectPass(clone, ["check", link])[0], `set: ${folder}`);
  const own = writeSet(clone.root, good, join(clone.repo, "a-set"));
  assert.equal(expectPass(clone, ["check", own])[0], `set: ${own} (working tree)`);
  rmSync(own, { recursive: true });
});

test("a line break in the folder's name adds no line to the output", () => {
  const folder = writeSet(clone.root, good, join(clone.root, "a\nset: b"));
  const lines = expectPass(clone, ["check", folder]);
  assert.equal(lines[0], `set: ${clone.root}/a\\u{a}set: b`);
  assert.equal(lines.length, 9);
});

test("the execute bit of a file is not judged", () => {
  const folder = writeSet(clone.root, good);
  for (const path of SET_FILES) chmodSync(join(folder, path), 0o755);
  expectPass(clone, ["check", folder]);
});

test("usage: the command, each option once and with its value, and the folder", () => {
  const folder = writeSet(clone.root, good);
  const usage = (detail, ...args) => expectRefusal(clone, `usage: ${detail}`, args);
  usage("command");
  usage("command", "constructor");
  usage("command", "withdraw", folder);
  usage("folder", "check");
  usage("folder", "check", "");
  usage("folder", "check", folder, folder);
  usage("folder", "check", join(folder, "absent"));
  usage("folder", "check", join(folder, "approval.json"));
  for (const extra of ["--force", "-x", "--Published=x", "--repo=x"]) {
    usage("option", "check", folder, extra);
  }
  usage("--published", "check", folder, "--published");
  usage("--published", "check", folder, "--published=");
  usage("--published", "check", folder, "--published=x", "--published", "y");
  usage("--without-history", "check", folder, "--without-history", "--without-history");
  usage("--without-history", "check", folder, "--without-history=yes");
  usage("folder", "check-all", folder);
  usage("option", "check-all", "--without-history");
});

test("usage: another platform, and a git that is missing or older than 2.41", () => {
  const args = ["check", writeSet(clone.root, good)];
  expectRefusal(clone, "usage: platform", args, { nodeArgs: DARWIN });
  const bin = mkdtempSync(join(clone.root, "bin-"));
  expectRefusal(clone, "usage: git", args, { path: bin });
  for (const version of ["2.40.9", "1.99.0", "none"]) {
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "git version ${version}"\n`, { mode: 0o755 });
    expectRefusal(clone, "usage: git", args, { path: bin });
  }
  expectPass(clone, [...args, "--without-history"], { path: bin });
});

test("what a set alone does not show passes, and the output names it", () => {
  for (const change of [
    { approval: (a) => (a.publication_record_sha256 = OTHER) },
    { approval: (a) => (a.approver = "somebody-else") },
    { identity: (e) => (e.archive.sha256 = OTHER) },
    { identity: (e) => (e.archive_expected[0].sha256 = OTHER) },
  ]) {
    const lines = passes(clone, change);
    assert.deepEqual(lines.slice(-2), [
      "not compared with a published set",
      "not proven: the archive's digests, the record's digest and approver",
    ]);
  }
});
