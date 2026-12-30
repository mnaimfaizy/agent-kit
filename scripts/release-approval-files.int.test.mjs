// Row 2 of `check`: a set holds exactly its seven files, as regular files and
// within their limits.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SET_FILES,
  SKIP,
  expectRefusal,
  makeClone,
  setOf,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const good = SKIP ? null : setOf(clone);

const folderBeside = () => mkdtempSync(join(clone.root, "beside-"));

test("set-files: each file missing, or a folder, a link or a pipe in its place", () => {
  for (const path of SET_FILES) {
    const line = `set-files: ${path}`;
    const changed = (change) => {
      const folder = writeSet(clone.root, good);
      const target = join(folder, path);
      rmSync(target);
      change(target);
      expectRefusal(clone, line, ["check", folder]);
    };
    changed(() => {});
    changed((target) => mkdirSync(target));
    changed((target) => {
      // To the very bytes the set should hold.
      const copy = join(folderBeside(), "copy");
      writeFileSync(copy, good[path]);
      symlinkSync(copy, target);
    });
    changed((target) => assert.equal(spawnSync("mkfifo", [target]).status, 0));
  }
});

test("set-files: an extra file, link or folder anywhere, even an empty one", () => {
  for (const at of ["", "verifier/", "verifier/scripts/", "verifier/cli/src/harness/custom/"]) {
    for (const add of [
      (path) => writeFileSync(path, ""),
      (path) => mkdirSync(path),
      (path) => symlinkSync("approval.json", path),
    ]) {
      const folder = writeSet(clone.root, good);
      add(join(folder, `${at}extra`));
      expectRefusal(clone, `set-files: ${at}extra`, ["check", folder]);
    }
  }
});

test("set-files: a linked folder, a file in a folder's place, and an unreadable name", () => {
  const linked = writeSet(clone.root, good);
  const moved = join(folderBeside(), "verifier");
  renameSync(join(linked, "verifier"), moved);
  symlinkSync(moved, join(linked, "verifier"));
  expectRefusal(clone, "set-files: verifier", ["check", linked]);

  const flat = writeSet(clone.root, good);
  rmSync(join(flat, "verifier"), { recursive: true });
  writeFileSync(join(flat, "verifier"), "");
  expectRefusal(clone, "set-files: verifier", ["check", flat]);

  const odd = writeSet(clone.root, good);
  writeFileSync(Buffer.concat([Buffer.from(`${odd}/`), Buffer.from([0x78, 0xff])]), "");
  expectRefusal(clone, "set-files: x\uFFFD", ["check", odd]);
  const forged = writeSet(clone.root, good);
  writeFileSync(join(forged, "x\nrefused: none"), "");
  expectRefusal(clone, "set-files: x\\u{a}refused: none", ["check", forged]);
});

test("set-files: a file over its limit, which is smaller for the approval", () => {
  for (const [path, limit] of [
    ["approval.json", 64 * 1024],
    ["expected.json", 32 * 1024 * 1024],
    [SET_FILES[2], 32 * 1024 * 1024],
  ]) {
    const folder = writeSet(clone.root, good);
    truncateSync(join(folder, path), limit + 1);
    expectRefusal(clone, `set-files: ${path}`, ["check", folder]);
    truncateSync(join(folder, path), limit);
    const reason =
      path === "approval.json" ? "approval-invalid: approval.json: JSON" : `digest: ${path}`;
    expectRefusal(clone, reason, ["check", folder]);
  }
});
