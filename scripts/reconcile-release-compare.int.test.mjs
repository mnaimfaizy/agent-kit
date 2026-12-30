// Releases that pass: what the real `prepare` made is all accounted for, and so
// is a change that a person explained.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import {
  FROM,
  PINNED,
  SKIP,
  TAG,
  changePrepared,
  commitOn,
  copyOf,
  entryFor,
  expectPass,
  explain,
  git,
  makeRelease,
  rebuilt,
  releaseFiles,
  renamed,
  sha256,
  sideOf,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : makeRelease();
const NOTES = `release-notes/${TAG}.md`;
const PASS = {
  ...Object.fromEntries(PINNED.map((path) => [path, "transformation"])),
  "CHANGELOG.md": "release-text",
  [NOTES]: "release-text",
};

const refsOf = ({ root, repo }) => git(root, repo, "for-each-ref");

test("a pre-release passes, and preparation.json holds both commits and every path", () => {
  const before = refsOf(clean);
  const { preparation, lines, classes, options } = expectPass(clean);
  assert.deepEqual(classes, PASS);
  const { candidate, prepared } = clean.commits;
  const describe = (which) => ({
    commit: clean.commits[which],
    tree: git(clean.root, clean.repo, "rev-parse", `${clean.commits[which]}^{tree}`),
    manifest_sha256: options[`${which}-manifest-sha256`],
  });
  const archive = readFileSync(clean.archive);
  const { paths, ...rest } = preparation;
  assert.deepEqual(rest, {
    version: 1,
    tool: { commit: git(clean.root, clean.tool, "rev-parse", "HEAD") },
    from: FROM,
    tag: TAG,
    candidate: describe("candidate"),
    prepared: describe("prepared"),
    explained_sha256: "none",
    archive: {
      sha256: sha256(archive),
      sha512: clean.manifests.prepared.build.archive.sha512,
    },
  });
  assert.deepEqual(
    paths,
    Object.keys(PASS)
      .sort()
      .map((path) => ({
        path,
        old: sideOf(clean, candidate, path),
        new: sideOf(clean, prepared, path),
        class: PASS[path],
        ...(PASS[path] === "release-text" ? { read: "by a person" } : {}),
      })),
  );
  assert.deepEqual(lines, [
    `refs/remotes/origin/main: ${prepared}`,
    `refs/tags/${TAG}: none`,
    "transformation: 4",
    "release-text: 2",
    "explained: 0",
    lines.at(-1),
  ]);
  assert.equal(refsOf(clean), before);
  const schema = JSON.parse(
    readFileSync(new URL("./release-preparation.schema.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(problems(schema, preparation), []);
});

test("a stable --from passes, and an alpha needs no notes", () => {
  const release = makeRelease({ from: "v7.0.0", tag: "v7.1.0-alpha.1" });
  const { classes, lines } = expectPass(release);
  const { [NOTES]: _, ...without } = PASS;
  assert.deepEqual(classes, without);
  assert.ok(!lines.some((line) => line.startsWith("--from")));

  const path = "release-notes/v7.1.0-alpha.1.md";
  changePrepared(release, { [path]: "Written.\n" });
  assert.deepEqual(expectPass(release).classes, { ...without, [path]: "release-text" });
});

test("a candidate that names --tag already passes, and the output says --from was not checked", () => {
  const files = releaseFiles(FROM);
  files["cli/package.json"] = files["cli/package.json"].replace(FROM.slice(1), TAG.slice(1));
  files["README.md"] = Buffer.from(files["README.md"].replaceAll("\n", "\r\n"));
  const release = makeRelease({ files });
  const { classes, lines } = expectPass(release);
  const { "cli/package.json": _, ...without } = PASS;
  assert.deepEqual(classes, without);
  assert.equal(lines.at(-1), `--from not checked: the candidate's version is already ${TAG}`);
  // `prepare` writes the whole README with LF when it moves the Status line.
  assert.ok(!readFileSync(join(release.repo, "README.md"), "utf8").includes("\r"));
});

/** The same files added to both commits, `after` on top of the prepared one. */
function inBoth(files, after = {}) {
  const release = copyOf(clean);
  const { candidate, prepared } = clean.commits;
  const first = commitOn(release, candidate, files);
  renamed(release, "candidate", first);
  const second = { ...files, ...after };
  renamed(release, "prepared", commitOn(release, prepared, second, [first.commit]));
  return release;
}

test("the Status line moves in a README that does not hold the version", () => {
  const status = (stage) => ({ "README.md": `**Status:** pre-release (\`7.1.0-${stage}\`)\n` });
  const release = inBoth(status("alpha"), status("beta"));
  assert.deepEqual(expectPass(release).classes, PASS);
});

test("a file that is binary or not UTF-8 is not rewritten, one with a later NUL is", () => {
  const text = (tag, before) => Buffer.from(`${before}fixture@${tag}\n`, "latin1");
  const release = inBoth(
    {
      "docs/latin.md": text(FROM, "\xff"),
      "docs/early.bin": text(FROM, `${"a".repeat(7999)}\0`),
      "docs/late.bin": text(FROM, `${"a".repeat(8000)}\0`),
    },
    { "docs/late.bin": text(TAG, `${"a".repeat(8000)}\0`) },
  );
  assert.deepEqual(expectPass(release).classes, { ...PASS, "docs/late.bin": "transformation" });
});

test("notes the candidate has already are listed, though nothing changed", () => {
  const release = inBoth({ [NOTES]: "Written early.\n" });
  const { preparation, classes } = expectPass(release);
  assert.deepEqual(classes, PASS);
  const item = preparation.paths.find(({ path }) => path === NOTES);
  assert.deepEqual(item.old, item.new);
  assert.equal(item.read, "by a person");
});

test("explained changes of every kind pass and are listed", () => {
  const release = copyOf(clean);
  const old = releaseFiles(FROM);
  changePrepared(release, {
    "docs/added.md": "Added.\n",
    "docs/adr/0001-made-up.md": null,
    "docs/latest.md": { link: "elsewhere" },
    "tools/pin.test.mjs": { text: old["tools/pin.test.mjs"], mode: 0o755 },
    "docs/guide.md": old["docs/guide.md"],
    "docs/é 1.md": "Added.\n",
  });
  const paths = [
    "docs/added.md",
    "docs/adr/0001-made-up.md",
    "docs/latest.md",
    "tools/pin.test.mjs",
    "docs/guide.md",
    "docs/é 1.md",
  ];
  const entries = paths.map((path) => ({
    ...entryFor(release, path),
    old: sideOf(release, clean.commits.candidate, path.includes("é") ? "none" : path),
  }));
  entries[5].new = entries[0].new;
  assert.deepEqual(entries[4].old, entries[4].new);
  const { preparation, classes, lines, options } = expectPass(release, {
    explained: explain(...entries),
  });
  for (const { path, old: was, new: now } of entries) {
    const item = preparation.paths.find((found) => found.path === path);
    assert.deepEqual(item, { path, old: was, new: now, class: "explained" });
  }
  assert.equal(Object.keys(classes).length, Object.keys(PASS).length + 5);
  assert.equal(preparation.explained_sha256, options["explained-sha256"]);
  assert.ok(lines.includes("explained: 6"));
  assert.ok(lines.includes("transformation: 3"));
});

test("a changed image digest and Node version pass only as explained paths", () => {
  const release = copyOf(clean);
  const adapter = "cli/src/harness/demo.mjs";
  const text = readFileSync(join(release.repo, adapter), "utf8");
  changePrepared(release, { [adapter]: text.replace("sha256:1", "sha256:3"), ".nvmrc": "25\n" });
  rebuilt(release);
  const entries = [adapter, ".nvmrc"].map((path) => entryFor(release, path));
  const { classes } = expectPass(release, { explained: explain(...entries) });
  assert.deepEqual(classes, { ...PASS, [adapter]: "explained", ".nvmrc": "explained" });
});
