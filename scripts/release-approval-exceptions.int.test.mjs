// Who leaves the published approval sets alone: the formatter, Git's line
// ends, the commit hooks and the comment gate. Each skips the one folder at
// the top of the repository, and still reads the two folders beside it.

import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { excluder, readConfig } from "../skills/comment-audit/config.mjs";
import {
  SET_FILES,
  SKIP,
  contentsOf,
  git,
  makeClone,
  scratchFolder,
  setOf,
  writeSet,
} from "./release-approval-fixtures.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLISHED = "release-approvals";
const BESIDE = ["x/release-approvals", "release-approvals-old"];
const inFolder = (folder) => SET_FILES.map((path) => `${folder}/7.1.0-beta.1/${path}`);

/** Checks that `skips` holds for a set's files, and for none beside them. */
async function onlyPublished(skips) {
  for (const path of inFolder(PUBLISHED)) assert.equal(await skips(path), true, path);
  for (const path of BESIDE.flatMap(inFolder)) assert.equal(await skips(path), false, path);
}

test("the formatter skips the published sets alone", async () => {
  const { getFileInfo } = await import("prettier");
  const ignorePath = join(REPO, ".prettierignore");
  await onlyPublished(
    async (path) => (await getFileInfo(join(REPO, path), { ignorePath })).ignored,
  );
});

test("the comment gate skips the published sets alone", async () => {
  const read = (path) =>
    existsSync(join(REPO, path)) ? readFileSync(join(REPO, path), "utf8") : null;
  const { path, config } = readConfig(read);
  assert.equal(path, "comment-audit.config.yml");
  await onlyPublished(excluder(config));
});

// Read as text and never started: pre-commit can fetch its hooks.
test("the commit hooks skip the published sets alone", async () => {
  const config = readFileSync(join(REPO, ".pre-commit-config.yaml"), "utf8");
  const patterns = [...config.matchAll(/^exclude: (.*)$/gm)].map((match) => match[1]);
  assert.equal(patterns.length, 1);
  await onlyPublished((path) => new RegExp(patterns[0]).test(path));
});

test("Git converts no byte of the published sets alone", { skip: SKIP }, () => {
  const root = scratchFolder();
  const clone = { root, repo: join(root, "repo") };
  mkdirSync(clone.repo);
  git(clone, "init", "-q");
  copyFileSync(join(REPO, ".gitattributes"), join(clone.repo, ".gitattributes"));
  const set = setOf(makeClone());
  const mixed = Object.fromEntries(
    Object.entries(set).map(([path, bytes]) => [
      path,
      Buffer.concat([bytes, Buffer.from("a\r\n")]),
    ]),
  );
  const folders = [PUBLISHED, ...BESIDE].map((folder) => join(clone.repo, folder));
  for (const folder of folders) writeSet(root, mixed, folder);
  const [published, ...beside] = folders.map(contentsOf);
  git(clone, "add", "-A");
  git(clone, "commit", "-q", "-m", "made up");
  for (const folder of folders) writeSet(root, set, folder);
  git(clone, "checkout", "-f", "HEAD", "--", ".");
  assert.deepEqual(contentsOf(folders[0]), published);
  for (const [i, before] of beside.entries()) {
    const after = contentsOf(folders[i + 1]);
    for (const path of SET_FILES) assert.notEqual(after[path], before[path], path);
  }
});
