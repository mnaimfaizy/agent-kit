// A path that nothing accounts for, and an explanation that does not fit: each
// differs from the clean release in one point.

import { mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  FROM,
  SKIP,
  TAG,
  changePrepared,
  commitOn,
  copyOf,
  entryFor,
  expectPass,
  expectRefusal,
  explain,
  git,
  makeRelease,
  releaseFiles,
  renamed,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : makeRelease();
const OLD = releaseFiles(FROM);

function changed(files) {
  const release = copyOf(clean);
  changePrepared(release, files);
  return release;
}

test("unexplained: a path that differs and that nothing accounts for", () => {
  const guide = OLD["docs/guide.md"];
  const moved = guide.replaceAll(FROM, TAG);
  const cases = [
    ["docs/added.md", "Added by another merge.\n"],
    ["docs/adr/0001-made-up.md", null],
    ["docs/adr/0001-made-up.md", `Decided at fixture@${TAG}.\n`],
    ["docs/guide.md", moved],
    ["docs/guide.md", guide],
    ["docs/guide.md", null],
    ["docs/windows.md", `\ufeffPin fixture@${TAG}\nand no more.\n`],
    ["docs/latest.md", { link: "elsewhere" }],
    ["docs/latest.md", `guide-${FROM}.md`],
    ["tools/pin.test.mjs", { text: OLD["tools/pin.test.mjs"], mode: 0o755 }],
    ["README.md", OLD["README.md"].replaceAll(FROM, TAG)],
    ["assets/pin.bin", "text now\n"],
  ];
  for (const [path, value] of cases) {
    expectRefusal(changed({ [path]: value }), `unexplained: ${path}`);
  }
});

test("unexplained: a rewritten pin whose mode changed too", () => {
  const release = copyOf(clean);
  const text = git(release.root, release.repo, "show", `${clean.commits.prepared}:docs/guide.md`);
  changePrepared(release, { "docs/guide.md": { text: `${text}\n`, mode: 0o755 } });
  expectRefusal(release, "unexplained: docs/guide.md");
});

test("unexplained: a submodule, and a path that is not UTF-8", () => {
  const { candidate, prepared } = clean.commits;
  const module = copyOf(clean);
  const { root, repo } = module;
  git(root, repo, "update-index", "--add", "--cacheinfo", `160000,${candidate},vendor`);
  const tree = git(root, repo, "write-tree");
  const commit = git(root, repo, "commit-tree", tree, "-p", prepared, "-m", "made up");
  renamed(module, "prepared", { commit, tree });
  expectRefusal(module, "unexplained: vendor");
  expectPass(module, { explained: explain(entryFor(module, "vendor")) });

  const bytes = copyOf(clean);
  const at = join(bytes.root, "bytes");
  git(bytes.root, bytes.repo, "worktree", "add", "-q", "--detach", at, candidate);
  mkdirSync(join(at, "odd"));
  writeFileSync(Buffer.concat([Buffer.from(`${at}/odd/`), Buffer.from([0xff])]), "");
  git(bytes.root, at, "add", "-A");
  git(bytes.root, at, "commit", "-q", "-m", "made up");
  const first = git(bytes.root, at, "rev-parse", "HEAD");
  renamed(bytes, "candidate", {
    commit: first,
    tree: git(bytes.root, at, "rev-parse", "HEAD^{tree}"),
  });
  renamed(bytes, "prepared", commitOn(bytes, prepared, {}, [first]));
  expectRefusal(bytes, "unexplained: odd/\ufffd");
  const entry = { ...entryFor(bytes, "odd/none"), path: "odd/\ufffd" };
  expectRefusal(bytes, "unexplained: odd/\ufffd", { explained: explain(entry) });
});

test("unexplained: an entry with another blob, mode or side", () => {
  const release = changed({ "docs/added.md": "Added.\n" });
  const right = entryFor(release, "docs/added.md");
  expectPass(release, { explained: explain(right) });
  const other = { ...right.new, blob: "1".repeat(40) };
  for (const wrong of [
    { new: other },
    { new: { ...right.new, mode: "100755" } },
    { new: null },
    { old: right.new },
    { old: right.new, new: null },
    { path: "docs/Added.md" },
  ]) {
    const explained = explain({ ...right, ...wrong });
    expectRefusal(release, "unexplained: docs/added.md", { explained });
  }
});

test("explanation-invalid: a file that is not the given one, or breaks its form", () => {
  const release = changed({ "docs/added.md": "Added.\n" });
  const right = entryFor(release, "docs/added.md");
  const without = (key) => {
    const { [key]: _, ...rest } = right;
    return rest;
  };
  const text = JSON.stringify(explain(right));
  const cases = [
    ["JSON", "{"],
    ["JSON", Buffer.from('{"a":"\xff"}', "latin1")],
    ["JSON", `\ufeff${text}`],
    ["the file: must be of type object", "[]"],
    ["version: must be one of 1", { ...explain(right), version: 2 }],
    ['the file: unknown key "approved"', { ...explain(right), approved: true }],
    ['entries[0]: unknown key "reviewer"', explain({ ...right, reviewer: "x" })],
    ["entries[0]: the evidence key is missing", explain(without("evidence"))],
    ["entries[0].evidence: needs at least 1 item(s)", explain({ ...right, evidence: [] })],
    ["entries[0].evidence[0]: must match \\S", explain({ ...right, evidence: [" "] })],
    ["entries[0]: the reason key is missing", explain(without("reason"))],
    ["entries[0].reason: must match \\S", explain({ ...right, reason: "" })],
    ["entries[0]: the old key is missing", explain(without("old"))],
    ["entries[0].new: matches none of the forms it may take", explain({ ...right, new: {} })],
    ["docs/added.md", explain(right, { ...right, new: null })],
    ["a repeated key", text.replace('"reason"', '"path":"docs/added.md","reason"')],
    ["a repeated key", text.replace('{"version"', '{"\\u0076ersion":1,"version"')],
  ];
  for (const [detail, explained] of cases) {
    expectRefusal(release, `explanation-invalid: ${detail}`, { explained });
  }
  const explained = explain(right);
  expectRefusal(release, "explanation-invalid: --explained-sha256", {
    explained,
    options: { "explained-sha256": "0".repeat(64) },
  });
  expectRefusal(release, "explanation-invalid: --explained", {
    explained,
    options: { explained: release.repo },
  });
  const large = join(release.root, "large.json");
  writeFileSync(large, "");
  truncateSync(large, 32 * 1024 * 1024 + 1);
  expectRefusal(release, "explanation-invalid: --explained", {
    explained,
    options: { explained: large },
  });
});

test("explanation-unused: an entry for a path that is not listed, or is accounted for already", () => {
  for (const path of ["docs/absent.md", "docs/adr/0001-made-up.md", "docs/guide.md"]) {
    const explained = explain(entryFor(clean, path));
    expectRefusal(clean, `explanation-unused: ${path}`, { explained });
  }
  for (const path of ["CHANGELOG.md", `release-notes/${TAG}.md`]) {
    const explained = explain(entryFor(clean, path));
    expectRefusal(clean, `explanation-unused: ${path}`, { explained });
  }
});
