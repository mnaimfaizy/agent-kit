// What no explanation can save, the release texts, and the second manifest and
// archive against Git: each fault differs from the clean release in one point.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { PACKAGE } from "./candidate-manifest-fixtures.mjs";
import {
  FROM,
  SKIP,
  TAG,
  argsOf,
  changePrepared,
  commitOn,
  commitWithEntry,
  copyOf,
  emptyFolder,
  entryFor,
  expectPass,
  expectRefusal,
  explain,
  git,
  makeRelease,
  optionsOf,
  rebuilt,
  releaseFiles,
  renamed,
  runTool,
  sha256,
  sideOf,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : makeRelease();
const OLD = releaseFiles(FROM);
const VERSION = TAG.slice(1);
const NOTES = `release-notes/${TAG}.md`;

const pkg = (change) => ({
  "cli/package.json": `${JSON.stringify({ ...PACKAGE, version: VERSION, ...change }, null, 2)}\n`,
});

/** Refused with no explanation, and again with a right entry for each path. */
function refusedAnyway(line, files, prepare = () => {}) {
  const release = copyOf(clean);
  prepare(release);
  changePrepared(release, files);
  expectRefusal(release, `package-delta: ${line}`);
  const entries = Object.keys(files).map((path) => entryFor(release, path));
  expectRefusal(release, `package-delta: ${line}`, { explained: explain(...entries) });
}

test("package-delta: a changed mode or type of a file in the archive", () => {
  const path = "cli/src/a.mjs";
  refusedAnyway(path, { [path]: { text: OLD[path], mode: 0o755 } });
  refusedAnyway(path, { [path]: { link: "harness/demo.mjs" } });
  refusedAnyway(path, { [path]: null, [`${path}/inner.mjs`]: "export {};\n" });
});

/** Both commits get `files` first, so that a later change is one of the prepared commit alone. */
const before = (files) => (release) => {
  const first = commitOn(release, clean.commits.candidate, files);
  renamed(release, "candidate", first);
  renamed(release, "prepared", commitOn(release, clean.commits.prepared, files, [first.commit]));
  rebuilt(release, "candidate");
};

test("package-delta: a changed mode or type of a file that enters the archive", () => {
  const text = "Made up.\n";
  const path = "cli/notes.txt";
  const packed = pkg({ files: [...PACKAGE.files, "notes.txt"] });
  const script = { text, mode: 0o755 };
  refusedAnyway(path, { ...packed, [path]: script }, before({ [path]: text }));
  refusedAnyway(path, { ...packed, [path]: text }, before({ [path]: script }));

  // The same file with its mode kept is a change that a person can explain.
  const release = copyOf(clean);
  before({ [path]: text })(release);
  changePrepared(release, packed);
  rebuilt(release);
  const { classes } = expectPass(release, {
    explained: explain(entryFor(release, "cli/package.json")),
  });
  assert.equal(classes["cli/package.json"], "explained");
});

test("package-delta: a changed mode of a file that leaves the archive, though the candidate's manifest omits it", () => {
  const path = "cli/notes.txt";
  const text = "Made up.\n";
  const old = JSON.parse(OLD["cli/package.json"]);
  const packed = `${JSON.stringify({ ...old, files: [...old.files, "notes.txt"] }, null, 2)}\n`;
  refusedAnyway(path, { [path]: { text, mode: 0o755 } }, (release) => {
    const first = commitOn(release, clean.commits.candidate, {
      "cli/package.json": packed,
      [path]: text,
    });
    renamed(release, "candidate", first);
    const next = commitOn(release, clean.commits.prepared, { [path]: text }, [first.commit]);
    renamed(release, "prepared", next);
    rebuilt(release, "candidate");
    const { subject } = release.manifests.candidate;
    const kept = subject.archive_expected.filter((entry) => entry.path !== "package/notes.txt");
    assert.equal(kept.length, subject.archive_expected.length - 1);
    subject.archive_expected = kept;
  });
});

test("package-delta: a folder that becomes a packed file, or a file that becomes a packed folder", () => {
  const text = "export {};\n";
  const folder = "cli/src/extra";
  const inner = `${folder}/x.mjs`;
  refusedAnyway(folder, { [inner]: null, [folder]: text }, before({ [inner]: text }));
  const path = "cli/notes";
  for (const below of ["inner.txt", "deep/inner.txt"]) {
    const files = {
      ...pkg({ files: [...PACKAGE.files, "notes/"] }),
      [path]: null,
      [`${path}/${below}`]: text,
    };
    refusedAnyway(path, files, before({ [path]: text }));
  }
});

test("package-delta: a file for which npm runs a build at install", () => {
  for (const name of ["binding.gyp", "other.gyp", "Binding.GYP"]) {
    const files = { [`cli/${name}`]: "{}\n", ...pkg({ files: [...PACKAGE.files, name] }) };
    refusedAnyway(`cli/${name}`, files);
  }
  refusedAnyway("cli/binding.gyp", { "cli/binding.gyp": "{}\n" });
});

test("package-delta: a dependency field, an install script or another key the builder refuses", () => {
  refusedAnyway("dependencies", pkg({ dependencies: { other: "1.0.0" } }));
  refusedAnyway("optionalDependencies", pkg({ optionalDependencies: {} }));
  refusedAnyway("scripts.postinstall", pkg({ scripts: { postinstall: "node x.mjs" } }));
  refusedAnyway("main", pkg({ main: "bin/x.mjs" }));
});

test("package-delta: a Kit-owned path in the archive, from the list of either commit", () => {
  const bundled = (folder, extra = {}) => ({
    ...pkg({ files: [...PACKAGE.files, folder] }),
    ...extra,
  });
  const demo = { "cli/skills/demo/SKILL.md": "# Demo\n" };
  const line = "package/skills/demo/SKILL.md";
  refusedAnyway(line, bundled("skills/", demo));
  const list = (text) => ({ "kit-owned-paths.txt": `format-3: update first\n${text}` });
  const runtime = ".github/agent-runtime/\n";
  refusedAnyway(line, bundled("skills/", { ...demo, ...list(runtime) }));
  refusedAnyway(
    "package/skills/more/SKILL.md",
    bundled("skills/", {
      "cli/skills/more/SKILL.md": "# More\n",
      "skills/more/SKILL.md": "# More\n",
      ...list(`skills/more/ -> .agents/skills/more/\n${runtime}`),
    }),
  );
  refusedAnyway(
    "package/.agents/skills/demo/SKILL.md",
    bundled(".agents/", { "cli/.agents/skills/demo/SKILL.md": "# Demo\n" }),
  );
  refusedAnyway("package/skills/demo", bundled("skills/demo", { "cli/skills/demo": "a file\n" }));
});

test("release-text: the changelog keeps all but one new section", () => {
  const text = git(clean.root, clean.repo, "show", `${clean.commits.prepared}:CHANGELOG.md`);
  const good = `${text}\n`;
  const section = `## [${VERSION}] - 2001-02-03\n\n- Made up.\n\n`;
  const cases = [
    ["no regular file", null],
    ["no regular file", { link: "README.md" }],
    ["mode", { text: good, mode: 0o755 }],
    ["before the new section", good.replace("# Changelog", "# Change log")],
    ["before the new section", good.replace("## [Unreleased]", "## Unreleased")],
    ["[Unreleased]", good.replace("## [Unreleased]\n", "## [Unreleased]\n\n- Left over.\n")],
    ["the new section", OLD["CHANGELOG.md"].replace(/### Added\n\n- .*\n\n/, "")],
    ["the new section", good.replace(`## [${VERSION}]`, "## [7.1.0-beta.2]")],
    ["after the new section", good.replace("An older made-up", "A newer made-up")],
    ["after the new section", good.replace(section.split(" - ")[0], `${section}$&`)],
    ["after the new section", `${good}\n${section}`],
    ["after the new section", good.slice(0, good.indexOf(`## [${FROM.slice(1)}]`))],
  ];
  for (const [detail, value] of cases) {
    const release = copyOf(clean);
    changePrepared(release, { "CHANGELOG.md": value });
    expectRefusal(release, `release-text: CHANGELOG.md: ${detail}`);
  }
});

test("release-text: a candidate whose changelog has the version already, or no [Unreleased]", () => {
  for (const text of [
    `${OLD["CHANGELOG.md"]}\n## [${VERSION}] - 2001-01-02\n`,
    OLD["CHANGELOG.md"].replace("## [Unreleased]", "## Next"),
    null,
  ]) {
    const release = copyOf(clean);
    const first = commitOn(release, clean.commits.candidate, { "CHANGELOG.md": text });
    renamed(release, "candidate", first);
    renamed(release, "prepared", commitOn(release, clean.commits.prepared, {}, [first.commit]));
    // A changelog that is new has the mode of a new file, so only its text is left to refuse.
    expectRefusal(release, "release-text: CHANGELOG.md: the candidate's own");
  }
});

test("release-text: the notes are there, a plain file, and finished", () => {
  const cases = [
    ["no regular file", null],
    ["no regular file", { link: "../README.md" }],
    ["mode", { text: "Written.\n", mode: 0o755 }],
    ["TODO(release-notes)", "Written.\nTODO(release-notes): the rest\n"],
  ];
  for (const [detail, value] of cases) {
    const release = copyOf(clean);
    changePrepared(release, { [NOTES]: value });
    expectRefusal(release, `release-text: ${NOTES}: ${detail}`);
  }
});

test("release-text: an alpha's notes are checked when there are any, or were", () => {
  const release = makeRelease({ from: "v7.1.0-alpha.4", tag: "v7.1.0-alpha.5" });
  const path = "release-notes/v7.1.0-alpha.5.md";
  const early = copyOf(release);
  const first = commitOn(early, release.commits.candidate, { [path]: "Early.\n" });
  renamed(early, "candidate", first);
  renamed(early, "prepared", commitOn(early, release.commits.prepared, {}, [first.commit]));
  expectRefusal(early, `release-text: ${path}: no regular file`);
  changePrepared(release, { [path]: "TODO(release-notes)\n" });
  expectRefusal(release, `release-text: ${path}: TODO(release-notes)`);
});

test("release-text: a text whose object is missing", () => {
  const { candidate, prepared } = clean.commits;
  for (const [commit, path, detail] of [
    [prepared, "CHANGELOG.md", "missing object"],
    [prepared, NOTES, "missing object"],
    [candidate, "CHANGELOG.md", "the candidate's own"],
  ]) {
    const release = copyOf(clean);
    const { blob } = sideOf(release, commit, path);
    rmSync(join(release.repo, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    expectRefusal(release, `release-text: ${path}: ${detail}`);
  }
});

test("subject-delta: an empty folder in one commit only, though both manifests are right", () => {
  const added = (folder, files = {}) => {
    const release = copyOf(clean);
    if (Object.keys(files).length > 0) changePrepared(release, files);
    const { commit } = release.manifests.prepared.subject.repository;
    const line = emptyFolder(release, "empty");
    renamed(release, "prepared", commitWithEntry(release, commit, folder, line));
    rebuilt(release);
    return release;
  };
  // `assets` has no other change, `docs` has one, and the last is at the top.
  for (const folder of ["cli/", "cli/src/", "assets/", "docs/", ""]) {
    expectRefusal(added(folder), `subject-delta: ${folder}empty`);
  }
  const path = "tools/pin.test.mjs";
  for (const folder of ["assets/", "tools/"]) {
    const release = added(folder, { [path]: "export {};\n" });
    const explained = explain(entryFor(release, path));
    expectRefusal(release, `subject-delta: ${folder}empty`, { explained });
  }

  const { candidate, prepared } = clean.commits;
  const release = copyOf(clean);
  const line = emptyFolder(release, "empty");
  const first = commitWithEntry(release, candidate, "assets", line);
  renamed(release, "candidate", first);
  rebuilt(release, "candidate");
  renamed(release, "prepared", commitOn(release, prepared, {}, [first.commit]));
  rebuilt(release);
  expectRefusal(release, "subject-delta: assets/empty");
  renamed(release, "prepared", commitWithEntry(release, prepared, "assets", line, [first.commit]));
  rebuilt(release);
  expectPass(release);
});

test("subject-delta: a folder that stays when its only file is explained away", () => {
  const path = "tools/pin.test.mjs";
  const release = copyOf(clean);
  changePrepared(release, { [path]: null });
  rebuilt(release);
  const explained = explain(entryFor(release, path));
  expectPass(release, { explained });
  const { commit } = release.manifests.prepared.subject.repository;
  const line = emptyFolder(release, "tools");
  renamed(release, "prepared", commitWithEntry(release, commit, "", line));
  rebuilt(release);
  expectRefusal(release, "subject-delta: tools", { explained });
});

test("subject-delta: a folder that differs only in how a mode is recorded", () => {
  const { candidate, prepared } = clean.commits;
  const { blob } = sideOf(clean, candidate, ".nvmrc");
  // Git lists both as 100644, so no path differs.
  const [plain, odd] = ["100644", "100664"].map((mode) => `${mode} blob ${blob}\tmore`);
  const release = copyOf(clean);
  const first = commitWithEntry(release, candidate, "assets", plain);
  renamed(release, "candidate", first);
  renamed(release, "prepared", commitWithEntry(release, prepared, "assets", odd, [first.commit]));
  expectRefusal(release, "subject-delta: assets");

  // Notes are listed though they did not change, and account for nothing.
  const notes = copyOf(clean);
  const line = `100644 blob ${sideOf(clean, prepared, NOTES).blob}\t${TAG}.md`;
  const early = commitWithEntry(notes, candidate, "release-notes", line);
  const second = commitWithEntry(notes, early.commit, "release-notes", plain);
  renamed(notes, "candidate", second);
  const third = commitWithEntry(notes, prepared, "release-notes", odd, [second.commit]);
  renamed(notes, "prepared", third);
  expectRefusal(notes, "subject-delta: release-notes");
});

test("a tree that names one path twice is never compared", () => {
  const release = copyOf(clean);
  const { prepared } = clean.commits;
  const { mode, blob } = sideOf(release, prepared, "docs/guide.md");
  for (const line of [
    `${mode} blob ${blob}\tREADME.md`,
    `${mode} blob ${blob}\tdocs`,
    emptyFolder(release, "docs"),
  ]) {
    renamed(release, "prepared", commitWithEntry(release, prepared, "", line));
    const options = optionsOf(release);
    const run = runTool(release, argsOf(options));
    assert.equal(run.stderr, "failed: unexpected error\n");
    assert.equal(run.stdout, "");
    assert.equal(run.status, 1);
    assert.deepEqual(readdirSync(options.out), []);
  }
});

test("subject-delta: a manifest whose subject is not what Git gives", () => {
  const cases = [
    ["cli.files[0].sha256", (s) => (s.cli.files[0].sha256 = "1".repeat(64))],
    ["cli.files[2].blob", (s) => s.cli.files.splice(2, 1)],
    ["archive_expected[1].size", (s) => (s.archive_expected[1].size += 1)],
    ["archive_expected[1].mode", (s) => (s.archive_expected[1].mode = "0755")],
    ["archive_expected[0].path", (s) => s.archive_expected.splice(0, 1)],
    ["runtime.value", (s) => (s.runtime.value = "25")],
    ["images[0].digest", (s) => (s.images[0].digest = `sha256:${"3".repeat(64)}`)],
  ];
  for (const which of ["candidate", "prepared"]) {
    for (const [key, change] of cases) {
      const release = copyOf(clean);
      change(release.manifests[which].subject);
      expectRefusal(release, `subject-delta: --${which}-manifest: manifest.subject.${key}`);
    }
    const more = copyOf(clean);
    const list = more.manifests[which].subject.archive_expected;
    list.push({ ...list[0], path: "package/z.mjs" });
    const at = `manifest.subject.archive_expected[${list.length - 1}]`;
    expectRefusal(more, `subject-delta: --${which}-manifest: ${at}`);
  }
});

test("subject-delta: a commit the builder refuses for another reason", () => {
  const path = "docker/harness-images/demo.Dockerfile";
  const release = copyOf(clean);
  changePrepared(release, { [path]: "FROM node:24\n" });
  const explained = explain(entryFor(release, path));
  expectRefusal(release, `subject-delta: --prepared-manifest: image-record: ${path}`, {
    explained,
  });
  // Paths that only the given manifest has are no change of the package.
  const list = release.manifests.prepared.subject.archive_expected;
  for (const wrong of ["package/src", "package/src/a.mjs/x"]) {
    list.push({ ...list[0], path: wrong });
  }
  expectRefusal(release, `subject-delta: --prepared-manifest: image-record: ${path}`, {
    explained,
  });

  const both = copyOf(clean);
  const first = commitOn(both, clean.commits.candidate, pkg({ version: FROM.slice(1), main: "x" }));
  renamed(both, "candidate", first);
  renamed(both, "prepared", commitOn(both, clean.commits.prepared, {}, [first.commit]));
  const entry = entryFor(both, "cli/package.json");
  expectRefusal(both, "subject-delta: --candidate-manifest: package-rule: main", {
    explained: explain(entry),
  });
});

test("archive-mismatch: another file, or one that is not what the manifest says", () => {
  const release = copyOf(clean);
  const bytes = readFileSync(clean.archive);
  const refused = (detail, options) =>
    expectRefusal(release, `archive-mismatch: ${detail}`, { options });
  refused("--archive-sha256", { "archive-sha256": "0".repeat(64) });
  refused("--archive", { archive: release.repo });
  const large = join(release.root, "large.tgz");
  writeFileSync(large, "");
  truncateSync(large, 64 * 1024 * 1024 + 1);
  refused("--archive", { archive: large });

  const key = "--prepared-manifest: manifest.build.archive";
  const build = release.manifests.prepared.build.archive;
  for (const [name, value] of [
    ["size", build.size + 1],
    ["sha256", "1".repeat(64)],
    ["sha512", `sha512-${"A".repeat(86)}==`],
    ["modes", [{ path: "package/bin/x.mjs", mode: "0755" }]],
  ]) {
    const was = build[name];
    build[name] = value;
    refused(`${key}.${name}`);
    build[name] = was;
  }

  // Another archive, whose digests the manifest names: only its contents tell.
  const tar = gunzipSync(bytes);
  const at = tar.indexOf("export const a = 1;");
  tar.write("export const a = 2;", at);
  release.archive = join(release.root, "other.tgz");
  const other = gzipSync(tar);
  writeFileSync(release.archive, other);
  Object.assign(build, digestsOf(other));
  refused("package/src/a.mjs");
  writeFileSync(release.archive, "no archive");
  Object.assign(build, digestsOf(Buffer.from("no archive")));
  refused("archive");
});

const digestsOf = (bytes) => ({
  size: bytes.length,
  sha256: sha256(bytes),
  sha512: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
});
