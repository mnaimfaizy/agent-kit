// `reproduce` (rows 2, 6 and 17) and the end-of-run recheck (row 16).

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { Refusal, execute, recheck, serialise, snapshot } from "./candidate-manifest.mjs";
import {
  SKIP,
  commitAll,
  expectBuild,
  expectRefusal,
  git,
  makeRepo,
  observe,
  outFolder,
  runBuilder,
  scratch,
  writeFiles,
} from "./candidate-manifest-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const homeOf = (root) => ({ home: join(root, "home") });

function candidate(t) {
  const root = scratch(t);
  const repo = makeRepo(root);
  const { out } = expectBuild(root, repo);
  const clone = join(root, "second");
  git(root, ["clone", "-q", repo, clone], homeOf(root));
  const path = join(out, "candidate-manifest.json");
  return { root, repo, clone, manifest: JSON.parse(readFileSync(path)), path };
}

let counter = 0;
function written(root, value) {
  const path = join(root, `manifest-${counter++}.json`);
  writeFileSync(
    path,
    typeof value === "string" || Buffer.isBuffer(value) ? value : serialise(value),
  );
  return path;
}

const reproduce = (repo, manifest, out) => [
  "reproduce",
  "--repo",
  repo,
  "--manifest",
  manifest,
  "--out",
  out,
];

test("reproduce from a second clean clone writes only the archive and reports the digest", (t) => {
  const { root, clone, path, manifest } = candidate(t);
  const out = outFolder(root, "again");
  const before = observe(root, clone);
  const run = runBuilder(root, reproduce(clone, path, out));
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readdirSync(out), [manifest.build.archive.file]);
  assert.match(run.stdout, /\narchive digest: same\n$/);
  assert.equal(observe(root, clone), before);

  const changed = structuredClone(manifest);
  changed.build.tools = { node: "0.0.1", npm: "0.0.1", git: "0.0.1" };
  changed.build.archive.sha256 = "0".repeat(64);
  const other = outFolder(root, "other");
  const differs = runBuilder(root, reproduce(clone, written(root, changed), other));
  assert.equal(differs.status, 0, differs.stderr);
  assert.match(
    differs.stdout,
    /archive digest: differs: manifest 0{64} \(node 0\.0\.1, npm 0\.0\.1, git 0\.0\.1\), now [0-9a-f]{64} \(node /,
  );
  assert.deepEqual(readdirSync(other), [manifest.build.archive.file]);
});

test("not-reproduced: any one subject field altered, naming that key", (t) => {
  const { root, clone, manifest } = candidate(t);
  const alterations = {
    "subject.repository.tree": (s) => (s.repository.tree = "f".repeat(40)),
    "subject.product.name": (s) => (s.product.name = "other-cli"),
    "subject.product.version": (s) => (s.product.version = "9.9.9"),
    "subject.product.repository.url": (s) =>
      (s.product.repository.url = "git+https://example.invalid/o.git"),
    "subject.product.engines[0].range": (s) => (s.product.engines[0].range = ">=24"),
    "subject.cli.tree": (s) => (s.cli.tree = "f".repeat(40)),
    "subject.cli.files[0].sha256": (s) => (s.cli.files[0].sha256 = "f".repeat(64)),
    "subject.archive_expected[0].mode": (s) => (s.archive_expected[0].mode = "0755"),
    "subject.archive_expected[1].size": (s) => (s.archive_expected[1].size += 1),
    "subject.archive_transformations[0]": (s) => (s.archive_transformations = []),
    "subject.kit_owned_paths.blob": (s) => (s.kit_owned_paths.blob = "f".repeat(40)),
    "subject.kit_owned_paths.format_line": (s) =>
      (s.kit_owned_paths.format_line = "format-3: other"),
    "subject.kit_owned_paths.entries[1].files[0].blob": (s) =>
      (s.kit_owned_paths.entries[1].files[0].blob = "f".repeat(40)),
    "subject.workflows[0].node[0].node[0]": (s) => (s.workflows[0].node[0].node = []),
    "subject.callers[0].blob": (s) => (s.callers[0].blob = "f".repeat(40)),
    "subject.runtime.value": (s) => (s.runtime.value = "22"),
    "subject.images[0].digest": (s) => (s.images[0].digest = `sha256:${"f".repeat(64)}`),
    "subject.images[0].from[0]": (s) =>
      (s.images[0].from[0] = `FROM other@sha256:${"f".repeat(64)}`),
  };
  for (const [key, alter] of Object.entries(alterations)) {
    const changed = structuredClone(manifest);
    alter(changed.subject);
    const out = outFolder(root, `r-${counter++}`);
    const run = expectRefusal(root, clone, "not-reproduced", {
      args: reproduce(clone, written(root, changed), out),
      out,
    });
    assert.equal(run.stderr, `refused: not-reproduced: ${key}\n`);
  }
});

test("mixed-revision: the manifest's commit or object format is not HEAD's", (t) => {
  const { root, clone, manifest } = candidate(t);
  for (const alter of [
    (s) => (s.repository.commit = "f".repeat(40)),
    (s) => (s.repository.object_format = "sha256"),
  ]) {
    const changed = structuredClone(manifest);
    alter(changed.subject);
    const out = outFolder(root, `r-${counter++}`);
    expectRefusal(root, clone, "mixed-revision", {
      args: reproduce(clone, written(root, changed), out),
      out,
    });
  }
  writeFiles(clone, { "cli/src/a.mjs": "export const a = 9;\n" });
  commitAll(root, clone);
  const out = outFolder(root, "moved-on");
  expectRefusal(root, clone, "mixed-revision", {
    args: reproduce(clone, written(root, manifest), out),
    out,
  });
});

test("unsupported-schema: not one canonical JSON object of version 1 under the schema", (t) => {
  const { root, clone, manifest } = candidate(t);
  const alter = (change) => {
    const copy = structuredClone(manifest);
    change(copy);
    return serialise(copy);
  };
  const cases = {
    "not JSON": "{",
    "not UTF-8": Buffer.from([0x7b, 0xff, 0x7d]),
    "an array": "[]",
    "pretty-printed": JSON.stringify(manifest, null, 2),
    "a trailing newline": Buffer.concat([serialise(manifest), Buffer.from("\n")]),
    "version 2": alter((m) => (m.version = 2)),
    "no version": alter((m) => delete m.version),
    "an unknown top-level key": alter((m) => (m.approved = true)),
    "an unknown subject key": alter((m) => (m.subject.reviewer = "x")),
    "an unknown nested key": alter((m) => (m.build.archive.published = true)),
    "a missing key": alter((m) => delete m.subject.runtime),
    "a wrong type": alter((m) => (m.build.archive.size = "1")),
    "a negative size": alter((m) => (m.build.archive.size = -1)),
    "a fractional size": alter((m) => (m.subject.archive_expected[0].size = 1.5)),
    "an unknown marker": alter((m) => (m.subject.images[0].registry = "checked")),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const out = outFolder(root, `r-${counter++}`);
    expectRefusal(root, clone, "unsupported-schema", {
      args: reproduce(clone, written(root, bytes), out),
      out,
    });
    assert.ok(name);
  }
  const folder = join(root, "a-folder");
  mkdirSync(folder);
  for (const path of [folder, join(root, "absent.json")]) {
    const out = outFolder(root, `r-${counter++}`);
    expectRefusal(root, clone, "unsupported-schema", { args: reproduce(clone, path, out), out });
  }
});

test("unsupported-schema comes before not-a-repository", (t) => {
  const root = scratch(t);
  const plain = join(root, "plain");
  mkdirSync(plain);
  const out = outFolder(root);
  expectRefusal(root, null, "unsupported-schema", {
    args: reproduce(plain, written(root, "{"), out),
    out,
  });
});

test("revision-moved: a commit made before the end-of-run recheck", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const out = outFolder(root);
  const home = process.env.HOME;
  process.env.HOME = join(root, "home");
  t.after(() => (process.env.HOME = home));
  assert.throws(
    () =>
      execute(["build", "--repo", repo, "--revision", "HEAD", "--out", out], {
        beforeRecheck: () => {
          writeFiles(repo, { "cli/src/a.mjs": "export const a = 4;\n" });
          commitAll(root, repo, "moved");
        },
      }),
    (e) => e instanceof Refusal && e.reason === "revision-moved" && e.detail === "HEAD",
  );
  assert.deepEqual(readdirSync(out), []);
});

test("recheck refuses a moved HEAD, a changed status or a new refs/replace/ ref", (t) => {
  const root = scratch(t);
  const home = process.env.HOME;
  process.env.HOME = join(root, "home");
  t.after(() => (process.env.HOME = home));
  const moves = {
    HEAD: (repo) => commitAll(root, repo, "moved"),
    status: (repo) => writeFiles(repo, { "new.txt": "new\n" }),
    "refs/replace/": (repo) => {
      const blob = git(repo, ["rev-parse", "HEAD:.nvmrc"], homeOf(root)).trim();
      const other = git(repo, ["hash-object", "-w", "--stdin"], {
        ...homeOf(root),
        input: "22\n",
      }).trim();
      git(repo, ["replace", blob, other], homeOf(root));
    },
  };
  for (const [detail, move] of Object.entries(moves)) {
    const repo = makeRepo(root, undefined, `repo-${detail.replace(/\W/g, "")}`);
    const before = snapshot(repo);
    recheck(repo, before);
    move(repo);
    assert.throws(
      () => recheck(repo, before),
      (e) => e instanceof Refusal && e.reason === "revision-moved" && e.detail === detail,
    );
  }
});
