// Rows 1 to 8 of the refusal table, each condition, and the order between
// rows where two could apply.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  baseFiles,
  commitAll,
  expectRefusal,
  git,
  makeRepo,
  outFolder,
  scratch,
  writeFiles,
} from "./candidate-manifest-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const build = (repo, out, extra = []) => [
  "build",
  "--repo",
  repo,
  "--revision",
  "HEAD",
  "--out",
  out,
  ...extra,
];
const homeOf = (root) => ({ home: join(root, "home") });

function fakeGit(root, version) {
  const bin = join(root, "fake-git");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "git version ${version}"\n`);
  chmodSync(join(bin, "git"), 0o755);
  return bin;
}

test("usage: an unknown command, an unknown option or a repeated one", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const out = outFolder(root);
  for (const args of [
    ["publish", "--repo", repo, "--revision", "HEAD", "--out", out],
    [],
    build(repo, out, ["--skip-checks"]),
    build(repo, out, ["--archive", "x.tgz"]),
    build(repo, out, ["--repo", repo]),
    ["build", "--repo", repo, "--revision", "HEAD", "--out", out, "--manifest", "m.json"],
    ["reproduce", "--repo", repo, "--revision", "HEAD", "--out", out],
  ]) {
    expectRefusal(root, repo, "usage", { args, out });
  }
});

test("usage: a required option missing or empty", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const out = outFolder(root);
  for (const args of [
    ["build", "--repo", repo, "--out", out],
    ["build", "--revision", "HEAD", "--out", out],
    ["build", "--repo", repo, "--revision", "HEAD"],
    ["build", "--repo", repo, "--revision", "HEAD", "--out"],
    ["build", "--repo", repo, "--revision=", "--out", out],
    ["reproduce", "--repo", repo, "--out", out],
  ]) {
    expectRefusal(root, repo, "usage", { args, out });
  }
});

test("usage: git older than 2.41", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const out = outFolder(root);
  expectRefusal(root, repo, "usage", { bin: fakeGit(root, "2.40.1"), out });
});

test("usage: --repo inside a working tree but not its top", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const out = outFolder(root);
  expectRefusal(root, repo, "usage", { args: build(join(repo, "cli"), out), out });
});

test("usage: --out not empty, not a folder, or inside the checkout", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const full = outFolder(root, "full");
  writeFileSync(join(full, "kept.txt"), "kept\n");
  expectRefusal(root, repo, "usage", { out: full });
  const file = join(root, "a-file");
  writeFileSync(file, "x\n");
  expectRefusal(root, repo, "usage", { args: build(repo, file), out: file });
  const absent = join(root, "absent");
  expectRefusal(root, repo, "usage", { args: build(repo, absent), out: absent });
  assert.equal(existsSync(absent), false);
  const within = join(repo, "cli", "out");
  mkdirSync(within);
  expectRefusal(root, repo, "usage", { out: within });
  const link = join(root, "link-into-checkout");
  symlinkSync(join(repo, "cli", "out"), link);
  expectRefusal(root, repo, "usage", { out: link });
  rmSync(within, { recursive: true });
  const dots = join(repo, "..out");
  mkdirSync(dots);
  expectRefusal(root, repo, "usage", { out: dots });
  rmSync(dots, { recursive: true });
});

test("not-a-repository: a plain folder, a bare repository, a missing path", (t) => {
  const root = scratch(t);
  const plain = join(root, "plain");
  mkdirSync(plain);
  const bare = join(root, "bare.git");
  mkdirSync(bare);
  git(bare, ["init", "-q", "--bare"], homeOf(root));
  for (const repo of [plain, bare, join(root, "missing")]) {
    const out = outFolder(root, `out-${repo.length}-${repo.at(-1)}`);
    expectRefusal(root, null, "not-a-repository", { args: build(repo, out), out });
  }
});

test("incomplete-clone: a shallow clone, even when also dirty", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  writeFiles(repo, { "cli/src/a.mjs": "export const a = 2;\n" });
  commitAll(root, repo);
  const shallow = join(root, "shallow");
  git(root, ["clone", "-q", "--depth", "1", `file://${repo}`, shallow], homeOf(root));
  expectRefusal(root, shallow, "incomplete-clone");
  writeFileSync(join(shallow, "untracked.txt"), "dirty\n");
  expectRefusal(root, shallow, "incomplete-clone");
});

test("incomplete-clone: a promisor remote or partial clone, from configuration alone", (t) => {
  const root = scratch(t);
  for (const settings of [
    [
      ["remote.origin.url", join(root, "nowhere")],
      ["remote.origin.promisor", "true"],
    ],
    [
      ["remote.origin.url", join(root, "nowhere")],
      ["remote.origin.partialclonefilter", "blob:none"],
    ],
    [
      ["core.repositoryformatversion", "1"],
      ["extensions.partialClone", "origin"],
    ],
  ]) {
    const repo = makeRepo(root, baseFiles(), `repo-${settings[1][0]}`);
    for (const [key, value] of settings) git(repo, ["config", key, value], homeOf(root));
    // A missing blob would be fetched if git read it: row 4 comes first.
    const blob = git(repo, ["rev-parse", "HEAD:cli/src/a.mjs"], homeOf(root)).trim();
    rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    expectRefusal(root, repo, "incomplete-clone");
  }
});

test("a promisor setting of false is no partial clone", (t) => {
  const root = scratch(t);
  const files = baseFiles();
  files[".nvmrc"] = null;
  const repo = makeRepo(root, files);
  git(repo, ["config", "remote.origin.promisor", "false"], homeOf(root));
  expectRefusal(root, repo, "missing-component");
});

test("replaced-objects: any refs/replace/ ref", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const blob = git(repo, ["rev-parse", "HEAD:cli/src/a.mjs"], homeOf(root)).trim();
  const other = git(repo, ["hash-object", "-w", "--stdin"], {
    ...homeOf(root),
    input: "other\n",
  }).trim();
  git(repo, ["replace", blob, other], homeOf(root));
  expectRefusal(root, repo, "replaced-objects");
  expectRefusal(root, repo, "replaced-objects", {
    args: [
      "build",
      "--repo",
      repo,
      "--revision",
      "no-such-revision",
      "--out",
      outFolder(root, "o2"),
    ],
  });
});

test("mixed-revision: --revision names no commit, or one other than HEAD", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  commitAll(root, repo, "second");
  const tree = git(repo, ["rev-parse", "HEAD^{tree}"], homeOf(root)).trim();
  const parent = git(repo, ["rev-parse", "HEAD~1"], homeOf(root)).trim();
  for (const revision of ["no-such-revision", tree, "HEAD~1", parent, "-h", "--all"]) {
    const out = outFolder(root, `out-${revision.replace(/\W/g, "_")}`);
    expectRefusal(root, repo, "mixed-revision", {
      args: ["build", "--repo", repo, `--revision=${revision}`, "--out", out],
      out,
    });
  }
});

test("missing-object: an absent blob or tree reachable from the commit", (t) => {
  const root = scratch(t);
  for (const path of ["cli/src/a.mjs", "skills/demo", "docs-unread.md"]) {
    const files = baseFiles();
    files["docs-unread.md"] = "a file the inventory never reads\n";
    const repo = makeRepo(root, files, `repo-${path.replace(/\W/g, "_")}`);
    const id = git(repo, ["rev-parse", `HEAD:${path}`], homeOf(root)).trim();
    rmSync(join(repo, ".git", "objects", id.slice(0, 2), id.slice(2)));
    expectRefusal(root, repo, "missing-object");
  }
});

test("dirty: a staged change, an unstaged change, an untracked file", (t) => {
  const root = scratch(t);
  const staged = makeRepo(root, baseFiles(), "staged");
  writeFiles(staged, { "cli/src/a.mjs": "export const a = 3;\n" });
  git(staged, ["add", "cli/src/a.mjs"], homeOf(root));
  expectRefusal(root, staged, "dirty");
  const unstaged = makeRepo(root, baseFiles(), "unstaged");
  writeFiles(unstaged, { "docker/harness-images/image.mjs": "changed\n" });
  expectRefusal(root, unstaged, "dirty");
  const untracked = makeRepo(root, baseFiles(), "untracked");
  writeFiles(untracked, { "anywhere/new.txt": "new\n" });
  expectRefusal(root, untracked, "dirty");
  const removed = makeRepo(root, baseFiles(), "removed");
  rmSync(join(removed, ".nvmrc"));
  expectRefusal(root, removed, "dirty");
});

test("dirty: a configured filter driver an attribute names, and the driver never runs", (t) => {
  const root = scratch(t);
  const marker = join(root, "driver-ran");
  const cases = [
    ["committed", { ".gitattributes": "* filter=x\n" }, null, "clean"],
    ["info", {}, "cli/** filter=x\n", "clean"],
    ["smudge", { ".gitattributes": "cli/src/a.mjs filter=x\n" }, null, "smudge"],
    ["process", { ".gitattributes": "*.yml filter=x\n" }, null, "process"],
  ];
  for (const [name, extra, info, kind] of cases) {
    const repo = makeRepo(root, { ...baseFiles(), ...extra }, `repo-${name}`);
    if (info) writeFileSync(join(repo, ".git", "info", "attributes"), info);
    git(repo, ["config", `filter.x.${kind}`, `sh -c 'touch ${marker}; cat'`], homeOf(root));
    // The suite's own status check runs the driver too, unless it is replaced.
    const observeWith = [
      "-c",
      "filter.x.clean=cat",
      "-c",
      "filter.x.smudge=cat",
      "-c",
      "filter.x.process=",
    ];
    expectRefusal(root, repo, "dirty", { observeWith });
    assert.equal(existsSync(marker), false, name);
  }
});

test("a filter attribute whose driver is not configured is not dirty", (t) => {
  const root = scratch(t);
  const files = { ...baseFiles(), ".gitattributes": "* filter=unconfigured\n", ".nvmrc": null };
  const repo = makeRepo(root, files);
  expectRefusal(root, repo, "missing-component");
});

test("dirty: attributes in the working tree name a driver, and status never runs it", (t) => {
  const root = scratch(t);
  const marker = join(root, "driver-ran");
  const observeWith = ["-c", "filter.x.clean=cat", "-c", "filter.x.process="];
  for (const [name, change] of [
    ["untracked", (repo) => writeFileSync(join(repo, ".gitattributes"), "* filter=x\n")],
    [
      "modified",
      (repo) => {
        writeFileSync(join(repo, ".gitattributes"), "* filter=x\n");
        git(repo, ["add", ".gitattributes"], homeOf(root));
        git(repo, ["commit", "-q", "-m", "attributes"], homeOf(root));
        writeFileSync(join(repo, ".gitattributes"), "* filter=x\n# changed\n");
      },
    ],
  ]) {
    for (const kind of ["clean", "process"]) {
      const repo = makeRepo(
        root,
        { ...baseFiles(), ".gitattributes": "# none\n" },
        `repo-${name}-${kind}`,
      );
      change(repo);
      git(repo, ["config", `filter.x.${kind}`, `sh -c 'touch ${marker}; cat'`], homeOf(root));
      const later = new Date(Date.now() + 5000);
      utimesSync(join(repo, "cli", "src", "a.mjs"), later, later);
      expectRefusal(root, repo, "dirty", { observeWith });
      assert.equal(existsSync(marker), false, `${name} ${kind}`);
    }
  }
});

test("a relative or empty PATH entry never finds a git in the checkout, run from inside it", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const marker = join(root, "checkout-git-ran");
  writeFileSync(join(repo, "git"), `#!/bin/sh\ntouch ${marker}\nexit 1\n`);
  chmodSync(join(repo, "git"), 0o755);
  expectRefusal(root, repo, "dirty", { bin: ".:", cwd: repo });
  assert.equal(existsSync(marker), false);
});

test("dirty: a driver whose name -c cannot carry", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  writeFileSync(
    join(repo, ".git", "config"),
    `${readFileSync(join(repo, ".git", "config"), "utf8")}[filter "a=b"]\n\tclean = cat\n`,
  );
  expectRefusal(root, repo, "dirty");
});
