// `check --published`: the published set is judged first, then the given one,
// then both byte for byte. Two forged sets pass alone and are refused here.

import assert from "node:assert/strict";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  copyOf,
  expectPass,
  expectRefusal,
  makeClone,
  setOf,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const good = SKIP ? null : setOf(clone);
const folderOf = (change) => writeSet(clone.root, setOf(clone, change));
const published = SKIP ? null : folderOf();
const against = (line, change, other = published, ...more) =>
  expectRefusal(clone, line, ["check", folderOf(change), "--published", other, ...more]);
const WITHDRAWN = { approval: (a) => (a.state = "withdrawn") };
const MISSING = { files: { "expected.json": null } };
const APPROVER = { approval: (a) => (a.approver = "somebody-else") };

test("an equal set passes, and the output says what that does not show", () => {
  const folder = folderOf();
  const lines = expectPass(clone, ["check", folder, "--published", published]);
  assert.equal(lines[0], `set: ${folder}`);
  assert.deepEqual(lines.slice(-2), [
    `equal to the folder at ${published}`,
    "not known: whether that folder is the published one",
  ]);
  const short = expectPass(clone, [
    "check",
    folder,
    `--published=${published}`,
    "--without-history",
  ]);
  assert.ok(short.includes(`equal to the folder at ${published}`));
  assert.equal(short.at(-1), "this was not a full check");
});

test("both folders are printed as resolved, and named where they lie in the working tree", () => {
  const own = copyOf(clone);
  const inClone = writeSet(own.root, good, join(own.repo, "release-approvals/a-set"));
  const folder = writeSet(own.root, good);
  const link = `${folder}-link`;
  symlinkSync(inClone, link);
  const lines = expectPass(own, ["check", folder, "--published", link]);
  assert.equal(lines[0], `set: ${folder}`);
  assert.ok(lines.includes(`equal to the folder at ${inClone} (working tree)`));
});

test("published: two good sets that differ, whatever they differ in", () => {
  against("published: approval.json", APPROVER);
  against("published: approval.json", { identity: (e) => (e.archive.sha256 = "1".repeat(64)) });
  against("published: approval.json", {}, folderOf(APPROVER));
});

test("the published set is judged first, then the given one, then the two together", () => {
  against("withdrawn: --published: approval.json: state", {}, folderOf(WITHDRAWN));
  against("withdrawn: --published: approval.json: state", WITHDRAWN, folderOf(WITHDRAWN));
  against("withdrawn: --published: approval.json: state", MISSING, folderOf(WITHDRAWN));
  against("set-files: --published: expected.json", WITHDRAWN, folderOf(MISSING));
  against("withdrawn: approval.json: state", WITHDRAWN);
  against("set-files: expected.json", MISSING);
  const equal = { approval: (a) => (a.verifier.commit = a.release_commit) };
  against(
    "verifier-commit: --published: approval.json: verifier.commit: the release's own commit",
    {},
    folderOf(equal),
  );
  const own = copyOf(clone);
  writeFileSync(join(own.repo, ".git/info/grafts"), "");
  const args = ["check", folderOf(), "--published", published];
  expectRefusal(own, "history: --published: info/grafts", args);
});

test("usage: the published folder is another one, not in the first or around it", () => {
  const folder = folderOf();
  const usage = (given, other) =>
    expectRefusal(clone, "usage: --published", ["check", given, "--published", other]);
  usage(folder, folder);
  usage(folder, `${folder}/verifier/..`);
  usage(folder, join(folder, "verifier"));
  usage(join(folder, "verifier"), folder);
  const link = `${folder}-link`;
  symlinkSync(folder, link);
  usage(folder, link);
  usage(folder, join(folder, "absent"));
  usage(folder, join(folder, "approval.json"));
});

test("a set with a made-up commit and archive passes only without the history", () => {
  const forged = {
    identity: (e) => {
      Object.assign(e.repository, { commit: "c".repeat(40), tree: "d".repeat(40) });
      e.archive.sha256 = "1".repeat(64);
    },
    approval: (a) => (a.release_commit = "c".repeat(40)),
  };
  const folder = folderOf(forged);
  const lines = expectPass(clone, ["check", folder, "--without-history"]);
  for (const line of [
    "not checked: that both commits exist, and the tree of the release's",
    "not compared with a published set",
    "this was not a full check",
  ]) {
    assert.ok(lines.includes(line), line);
  }
  expectRefusal(clone, "verifier-commit: approval.json: release_commit", ["check", folder]);
  against("published: approval.json", forged, published, "--without-history");
});

test("a set of the real release with a forged archive passes with the full history", () => {
  for (const identity of [
    (e) => (e.archive.sha256 = "1".repeat(64)),
    (e) => (e.archive.sha512 = `sha512-${"A".repeat(86)}==`),
    (e) => (e.archive_expected[0].sha256 = "1".repeat(64)),
    (e) => e.archive_expected.push({ ...e.archive_expected[0], path: "package/more.mjs" }),
  ]) {
    const lines = expectPass(clone, ["check", folderOf({ identity })]);
    assert.ok(lines.includes("not compared with a published set"));
    assert.ok(
      lines.includes("not proven: the archive's digests, the record's digest and approver"),
    );
    against("published: approval.json", { identity });
  }
});

test("a set taken from the published folder and then deleted from it is refused", () => {
  const other = folderOf();
  rmSync(join(other, "approval.json"));
  against("set-files: --published: approval.json", {}, other);
});
