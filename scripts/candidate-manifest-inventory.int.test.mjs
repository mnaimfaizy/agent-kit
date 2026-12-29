// Rows 9 to 15 of the refusal table: what the inventory reads from the
// commit, and how the packed archive is checked. Each condition has a case.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  DIGEST,
  INPUTS,
  PACKAGE,
  baseFiles,
  expectBuild,
  expectRefusal,
  git,
  makeRepo,
  scratch,
} from "./candidate-manifest-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const homeOf = (root) => ({ home: join(root, "home") });
const pkg = (fields) => JSON.stringify({ ...PACKAGE, ...fields });
const without = (key) => {
  const copy = { ...PACKAGE };
  delete copy[key];
  return JSON.stringify(copy);
};

function refusesEach(t, reason, cases) {
  const root = scratch(t);
  for (const [name, change] of Object.entries(cases)) {
    const files = baseFiles();
    if (typeof change === "function") change(files);
    else Object.assign(files, change);
    const repo = makeRepo(root, files, `repo-${Object.keys(cases).indexOf(name)}`);
    const run = expectRefusal(root, repo, reason);
    assert.ok(run.stderr.length < 300, name);
  }
}

const KIT = (lines) => ({ "kit-owned-paths.txt": `${lines.join("\n")}\n` });

test("unsupported-format: kit-owned-paths.txt present but outside format 3", (t) => {
  refusesEach(t, "unsupported-format", {
    "format 2": KIT(["format-2: x", ".github/agent-runtime/"]),
    "no format line": KIT([".github/agent-runtime/"]),
    "only comments": KIT(["# nothing"]),
    "U+FEFF before the format line": KIT(["\uFEFFformat-3: x", ".github/agent-runtime/"]),
    "U+FEFF before a comment": KIT(["\uFEFF# x", "format-3: x", ".github/agent-runtime/"]),
    "no entries": KIT(["format-3: x"]),
    "a second format line": KIT(["format-3: x", ".github/agent-runtime/", "format-3: y"]),
    "an entry of another shape": KIT(["format-3: x", "docs/", ".github/agent-runtime/"]),
    "an entry with ..": KIT(["format-3: x", ".github/../agent-runtime/"]),
    "no trailing slash": KIT(["format-3: x", ".github/agent-runtime"]),
    "a mapping to another name": KIT([
      "format-3: x",
      "skills/demo/ -> .agents/skills/other/",
      ".github/agent-runtime/",
    ]),
    "a format 2 mapping": KIT([
      "format-3: x",
      "skills/demo/ -> .claude/skills/demo/",
      ".github/agent-runtime/",
    ]),
    "a mapped skill named ..": KIT([
      "format-3: x",
      "skills/../ -> .agents/skills/../",
      ".github/agent-runtime/",
    ]),
    "an unmapped skill named .git": KIT([
      "format-3: x",
      ".agents/skills/.GIT/",
      ".github/agent-runtime/",
    ]),
    "a listed twice": KIT(["format-3: x", ".github/agent-runtime/", ".github/agent-runtime/"]),
    "an inline comment": KIT(["format-3: x", ".github/agent-runtime/ # here"]),
    "bytes that are not UTF-8": { "kit-owned-paths.txt": Buffer.from([0x66, 0xff, 0x0a]) },
  });
});

test("unsupported-format comes before package-rule", (t) => {
  refusesEach(t, "unsupported-format", {
    both: { ...KIT(["format-2: x"]), "cli/package.json": "[]" },
  });
});

test("package-rule: cli/package.json present but malformed", (t) => {
  refusesEach(t, "package-rule", {
    "not JSON": { "cli/package.json": "{" },
    "not an object": { "cli/package.json": "[]" },
    "no name": { "cli/package.json": without("name") },
    "no version": { "cli/package.json": without("version") },
    "a numeric version": { "cli/package.json": pkg({ version: 1 }) },
    "no engines": { "cli/package.json": without("engines") },
    "engines not strings": { "cli/package.json": pkg({ engines: { node: 22 } }) },
    "no repository": { "cli/package.json": without("repository") },
    "a repository string": { "cli/package.json": pkg({ repository: "github:x/y" }) },
    "no repository.url": { "cli/package.json": pkg({ repository: { type: "git" } }) },
    "a repository of non-strings": {
      "cli/package.json": pkg({ repository: { url: "git+https://example.invalid/x.git", n: 1 } }),
    },
    ...Object.fromEntries(
      [
        "dependencies",
        "optionalDependencies",
        "peerDependencies",
        "bundleDependencies",
        "bundledDependencies",
      ].map((field) => [field, { "cli/package.json": pkg({ [field]: {} }) }]),
    ),
    ...Object.fromEntries(
      ["preinstall", "install", "postinstall", "prepare", "prepublish", "prepack", "postpack"].map(
        (hook) => [hook, { "cli/package.json": pkg({ scripts: { [hook]: "true" } }) }],
      ),
    ),
    "scripts not an object": { "cli/package.json": pkg({ scripts: "true" }) },
    main: { "cli/package.json": pkg({ main: "src/a.mjs" }) },
    browser: { "cli/package.json": pkg({ browser: "src/a.mjs" }) },
    workspaces: { "cli/package.json": pkg({ workspaces: ["src"] }) },
    "files not an array": { "cli/package.json": pkg({ files: "src/" }) },
    "files with a glob": { "cli/package.json": pkg({ files: ["src/*.mjs"] }) },
    "files with !": { "cli/package.json": pkg({ files: ["src/", "!src/a.mjs"] }) },
    "files with ..": { "cli/package.json": pkg({ files: ["../kit-owned-paths.txt"] }) },
    "files with a leading /": { "cli/package.json": pkg({ files: ["/src/"] }) },
    "files with a non-string": { "cli/package.json": pkg({ files: [1] }) },
    "bin not a path": { "cli/package.json": pkg({ bin: 1 }) },
    "bin with a glob": { "cli/package.json": pkg({ bin: "bin/*.mjs" }) },
    "bin object with ..": { "cli/package.json": pkg({ bin: { x: "../x.mjs" } }) },
    "bin a folder": { "cli/package.json": pkg({ bin: { x: "bin/" } }) },
  });
});

test("package-rule: a name under cli/ that npm drops or reads as an ignore file", (t) => {
  const names = [
    "cli/.npmignore",
    "cli/src/.gitignore",
    "cli/.npmrc",
    "cli/src/a.mjs.orig",
    "cli/src/.a.mjs.swp",
    "cli/src/._a.mjs",
    "cli/src/.DS_Store",
    "cli/npm-debug.log",
    "cli/src/node_modules/x.js",
    "cli/src/.svn/entries",
    "cli/src/.hg/store",
    "cli/src/CVS/Root",
    "cli/package-lock.json",
    "cli/yarn.lock",
    "cli/pnpm-lock.yaml",
  ];
  refusesEach(
    t,
    "package-rule",
    Object.fromEntries(names.map((name) => [name, { [name]: "x\n" }])),
  );
});

test("package-rule: a file at the top of cli/ for which npm runs a build at install", (t) => {
  const names = ["cli/binding.gyp", "cli/other.gyp", "cli/Binding.GYP", "cli/.gyp"];
  refusesEach(
    t,
    "package-rule",
    Object.fromEntries(names.map((name) => [name, { [name]: "{}\n" }])),
  );
});

test("a lock file or a build file below the top of cli/ is packed like any file", (t) => {
  refusesEach(t, "missing-component", {
    lock: { "cli/src/yarn.lock": "x\n", ".nvmrc": null },
    build: { "cli/src/binding.gyp": "{}\n", ".nvmrc": null },
  });
});

test("package-rule: a prepack script is refused and never runs", (t) => {
  const root = scratch(t);
  const marker = join(root, "prepack-ran");
  const script = `node -e "require('fs').writeFileSync('${marker}', 'x')"`;
  const repo = makeRepo(root, {
    ...baseFiles(),
    "cli/package.json": pkg({ scripts: { prepack: script } }),
  });
  expectRefusal(root, repo, "package-rule");
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(repo, "cli", "prepack-ran")), false);
});

test("link-or-submodule: at, under or above a path the inventory reads", (t) => {
  refusesEach(t, "link-or-submodule", {
    "a link under cli/": { "cli/src/link.mjs": { link: "a.mjs" } },
    "a link under cli/ with .nvmrc missing": {
      "cli/src/link.mjs": { link: "a.mjs" },
      ".nvmrc": null,
    },
    "a link as cli/package.json": {
      "cli/package.json": { link: "../package.json" },
      "package.json": pkg({}),
    },
    "a link in a Kit-owned path": { "skills/demo/link.md": { link: "SKILL.md" } },
    "a link as kit-owned-paths.txt": (files) => {
      files["kit-list.txt"] = files["kit-owned-paths.txt"];
      files["kit-owned-paths.txt"] = { link: "kit-list.txt" };
    },
    "a link as .nvmrc": { ".nvmrc": { link: "kit-owned-paths.txt" } },
    "a link as a reusable workflow": {
      ".github/workflows/x-reusable.yml": { link: "demo-reusable.yml" },
    },
    "a link as a Caller": { "examples/x-caller.yml": { link: "demo-caller.yml" } },
    "a link as a Factory workflow": { "examples/factory/x.yml": { link: "factory-demo.yml" } },
    "a link as a Dockerfile": { "docker/harness-images/x.Dockerfile": { link: "demo.Dockerfile" } },
    "a link above a read folder, two levels up": (files) => {
      for (const path of Object.keys(files)) {
        if (!path.startsWith("docker/")) continue;
        files[`real-docker/${path.slice(7)}`] = files[path];
        delete files[path];
      }
      files.docker = { link: "real-docker" };
    },
    "a link above a read folder": (files) => {
      for (const path of Object.keys(files))
        if (path.startsWith("examples/")) files[`real-examples/${path.slice(9)}`] = files[path];
      for (const path of Object.keys(files)) if (path.startsWith("examples/")) delete files[path];
      files.examples = { link: "real-examples" };
    },
  });
});

test("link-or-submodule: a submodule under cli/", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const commit = git(repo, ["rev-parse", "HEAD"], homeOf(root)).trim();
  git(repo, ["update-index", "--add", "--cacheinfo", `160000,${commit},cli/src/sub`], homeOf(root));
  git(repo, ["commit", "-q", "-m", "submodule"], homeOf(root));
  mkdirSync(join(repo, "cli", "src", "sub"));
  expectRefusal(root, repo, "link-or-submodule");
});

test("a link elsewhere in the repository is not read", (t) => {
  refusesEach(t, "missing-component", {
    elsewhere: { "docs/link.md": { link: "../.nvmrc" }, ".nvmrc": null },
  });
});

test("missing-component: each path the inventory requires", (t) => {
  refusesEach(t, "missing-component", {
    "cli/package.json": { "cli/package.json": null },
    "a files entry": { "cli/package.json": pkg({ files: ["bin/x.mjs", "src/", "lib/"] }) },
    "a bin entry": { "cli/package.json": pkg({ bin: { fixture: "bin/y.mjs" } }) },
    "a blob where a tree belongs": { "cli/package.json": pkg({ files: ["notes.txt/"] }) },
    "a tree where a blob belongs": { "cli/package.json": pkg({ files: ["src"] }) },
    "a bin that is a tree": { "cli/package.json": pkg({ bin: { fixture: "src" } }) },
    "kit-owned-paths.txt": { "kit-owned-paths.txt": null },
    "kit-owned-paths.txt a tree": (files) => {
      const text = files["kit-owned-paths.txt"];
      files["kit-owned-paths.txt"] = null;
      files["kit-owned-paths.txt/inner"] = text;
    },
    "a listed entry": KIT(["format-3: x", ".github/agent-runtime/", ".github/agent-pipeline/"]),
    ".github/agent-runtime/ unlisted": KIT(["format-3: x", "skills/demo/ -> .agents/skills/demo/"]),
    ".github/agent-runtime/ absent": { ".github/agent-runtime/run.mjs": null },
    ".nvmrc": { ".nvmrc": null },
    "every reusable workflow": { ".github/workflows/demo-reusable.yml": null },
    "every Dockerfile, before its adapter's record": {
      "docker/harness-images/demo.Dockerfile": null,
    },
    "the image inputs script": { "docker/harness-images/image.mjs": null },
    "a Dockerfile that is a folder": (files) => {
      files["docker/harness-images/x.Dockerfile/inner"] = "FROM x\n";
    },
  });
});

test("missing-component: a files folder that is an empty tree", (t) => {
  const root = scratch(t);
  const files = {
    ...baseFiles(),
    "cli/package.json": pkg({ files: ["bin/x.mjs", "src/", "empty/"] }),
  };
  const repo = makeRepo(root, files);
  const home = homeOf(root);
  const empty = git(repo, ["mktree"], { ...home, input: "" }).trim();
  const cli = git(repo, ["ls-tree", "HEAD:cli"], home) + `040000 tree ${empty}\tempty\n`;
  const cliTree = git(repo, ["mktree"], { ...home, input: cli }).trim();
  const top = git(repo, ["ls-tree", "HEAD"], home).replace(
    /^040000 tree \w+\tcli$/m,
    `040000 tree ${cliTree}\tcli`,
  );
  const topTree = git(repo, ["mktree"], { ...home, input: top }).trim();
  const commit = git(repo, ["commit-tree", topTree, "-p", "HEAD", "-m", "empty"], home).trim();
  git(repo, ["update-ref", "HEAD", commit], home);
  git(repo, ["read-tree", "HEAD"], home);
  expectRefusal(root, repo, "missing-component");
});

test("image-record: a Dockerfile and its adapter disagree", (t) => {
  const line = `const IMAGE_DIGEST = "${DIGEST}"; // ${INPUTS}`;
  refusesEach(t, "image-record", {
    "no adapter": { "cli/src/harness/demo.mjs": null },
    "no IMAGE_DIGEST line": { "cli/src/harness/demo.mjs": "export default 1;\n" },
    "two lines": { "cli/src/harness/demo.mjs": `${line}\n${line}\n` },
    "an upper-case digest": {
      "cli/src/harness/demo.mjs": `${line.replace("sha256:1", "sha256:A")}\n`,
    },
    "a short inputs tag": { "cli/src/harness/demo.mjs": `${line.replace(INPUTS, "inputs-22")}\n` },
    "an indented line": { "cli/src/harness/demo.mjs": `  ${line}\n` },
    "an adapter with no Dockerfile": { "cli/src/harness/other.mjs": `${line}\n` },
    "a FROM with a tag only": { "docker/harness-images/demo.Dockerfile": "FROM node:24\n" },
    "a FROM with a short digest": {
      "docker/harness-images/demo.Dockerfile": "FROM node@sha256:abc\n",
    },
    "a lower-case from": {
      "docker/harness-images/demo.Dockerfile": `FROM node@${DIGEST}\n  from x:1\n`,
    },
  });
});

function fakeNpm(root, body) {
  const folder = join(root, `fake-npm-${readdirSync(root).length}`);
  const npm = join(folder, "lib", "node_modules", "npm");
  mkdirSync(join(npm, "bin"), { recursive: true });
  mkdirSync(join(folder, "bin"));
  writeFileSync(join(npm, "package.json"), JSON.stringify({ name: "npm", version: "0.0.0-fake" }));
  writeFileSync(join(npm, "bin", "npm-cli.js"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(npm, "bin", "npm-cli.js"), 0o755);
  symlinkSync("../lib/node_modules/npm/bin/npm-cli.js", join(folder, "bin", "npm"));
  return join(folder, "bin");
}

test("pack-failed: npm exits non-zero, leaves no archive, or leaves two", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  for (const body of ["touch one.tgz; exit 1", "exit 0", "touch one.tgz two.tgz"]) {
    expectRefusal(root, repo, "pack-failed", { bin: fakeNpm(root, body) });
  }
});

test("archive-content-differs: npm packs a file the derivation does not expect", (t) => {
  refusesEach(t, "archive-content-differs", {
    "no files list": { "cli/package.json": without("files") },
  });
});

test("a .git folder under cli/ never reaches row 10: no clean checkout holds one", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const home = homeOf(root);
  const blob = git(repo, ["hash-object", "-w", "--stdin"], { ...home, input: "x\n" }).trim();
  const inner = git(repo, ["mktree"], { ...home, input: `100644 blob ${blob}\tconfig\n` }).trim();
  const src = git(repo, ["ls-tree", "HEAD:cli/src"], home) + `040000 tree ${inner}\t.git\n`;
  const srcTree = git(repo, ["mktree"], { ...home, input: src }).trim();
  const cli = git(repo, ["ls-tree", "HEAD:cli"], home).replace(
    /^040000 tree \w+\tsrc$/m,
    `040000 tree ${srcTree}\tsrc`,
  );
  const cliTree = git(repo, ["mktree"], { ...home, input: cli }).trim();
  const top = git(repo, ["ls-tree", "HEAD"], home).replace(
    /^040000 tree \w+\tcli$/m,
    `040000 tree ${cliTree}\tcli`,
  );
  const topTree = git(repo, ["mktree"], { ...home, input: top }).trim();
  const commit = git(repo, ["commit-tree", topTree, "-p", "HEAD", "-m", "dot-git"], home).trim();
  git(repo, ["update-ref", "HEAD", commit], home);
  expectRefusal(root, repo, "dirty");
});

test("package-rule: a path that is not UTF-8, under cli/ or elsewhere", (t) => {
  const root = scratch(t);
  for (const [name, folder, bytes] of [
    ["under-cli", "cli/src", [[0xff], [0xfe]]],
    ["elsewhere", "docs", [[0xff]]],
  ]) {
    const repo = makeRepo(root, baseFiles(), `repo-${name}`);
    for (const b of bytes) {
      const path = Buffer.concat([
        Buffer.from(`${repo}/${folder}/`),
        Buffer.from(b),
        Buffer.from(".js"),
      ]);
      mkdirSync(join(repo, folder), { recursive: true });
      writeFileSync(path, "export {};\n");
    }
    git(repo, ["add", "-A"], homeOf(root));
    git(repo, ["commit", "-q", "-m", "names"], homeOf(root));
    const run = expectRefusal(root, repo, "package-rule");
    assert.equal(run.stderr, "refused: package-rule: a path that is not UTF-8\n");
  }
});

test("unsupported-format comes before a path that is not UTF-8", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root, { ...baseFiles(), ...KIT(["format-2: x"]) });
  writeFileSync(Buffer.from(`${repo}/cli/\xff.js`, "latin1"), "export {};\n");
  git(repo, ["add", "-A"], homeOf(root));
  git(repo, ["commit", "-q", "-m", "name"], homeOf(root));
  expectRefusal(root, repo, "unsupported-format");
});

test("a path that starts with U+FEFF is another path, never the one after it", (t) => {
  const root = scratch(t);
  const other = {
    "\uFEFFcli/src/a.mjs": "export const a = 2;\n",
    "\uFEFFcli/package.json": "{}\n",
    "\uFEFF.nvmrc": "20\n",
    "\uFEFFkit-owned-paths.txt": "format-2: x\n",
  };
  const subjects = [baseFiles(), { ...baseFiles(), ...other }].map((files, i) => {
    const { out } = expectBuild(root, makeRepo(root, files, `repo-${i}`));
    const { subject } = JSON.parse(readFileSync(join(out, "candidate-manifest.json"), "utf8"));
    delete subject.repository;
    return subject;
  });
  assert.deepEqual(subjects[1], subjects[0]);
});
