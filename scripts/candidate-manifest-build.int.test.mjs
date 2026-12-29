import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test as nodeTest } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { readArchive, serialise } from "./candidate-manifest.mjs";
import {
  SKIP,
  DIGEST,
  INPUTS,
  PACKAGE,
  SCHEMA_FILE,
  SCRIPT,
  baseFiles,
  commitAll,
  expectBuild,
  git,
  head,
  makeRepo,
  scratch,
} from "./candidate-manifest-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const SCHEMA = JSON.parse(readFileSync(SCHEMA_FILE, "utf8"));

function built(out) {
  const names = readdirSync(out).sort();
  const archive = names.find((n) => n.endsWith(".tgz"));
  const bytes = readFileSync(join(out, "candidate-manifest.json"));
  return { names, bytes, manifest: JSON.parse(bytes), archive: readFileSync(join(out, archive)) };
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

const contents = (archive) =>
  readArchive(archive)
    .map((e) => `${e.path} ${e.kind} ${e.mode.toString(8)} ${e.bytes.toString("base64")}`)
    .sort();

test("build writes exactly the manifest and one archive, valid and canonical", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  writeFileSync(join(repo, "ignored.txt"), "ignored files leave the checkout clean\n");
  const { run, out } = expectBuild(root, repo);
  const { names, bytes, manifest, archive } = built(out);
  assert.deepEqual(names, ["candidate-manifest.json", "fixture-cli-0.0.1.tgz"]);
  assert.deepEqual(problems(SCHEMA, manifest), []);
  assert.ok(serialise(manifest).equals(bytes));
  assert.equal(manifest.version, 1);
  const { subject, build } = manifest;
  assert.equal(subject.repository.commit, head(root, repo));
  assert.equal(subject.repository.object_format, "sha1");
  assert.deepEqual(subject.product, {
    name: PACKAGE.name,
    version: PACKAGE.version,
    repository: { url: PACKAGE.repository.url },
    engines: [{ name: "node", range: ">=22" }],
  });
  assert.deepEqual(
    subject.archive_expected.map((e) => e.path),
    [
      "package/README.md",
      "package/bin/x.mjs",
      "package/package.json",
      "package/src/a.mjs",
      "package/src/harness/demo.mjs",
    ],
  );
  assert.ok(subject.cli.files.some((f) => f.path === "cli/notes.txt"));
  assert.deepEqual(
    subject.kit_owned_paths.entries.map((e) => [e.source, e.destination, e.agent_runtime]),
    [
      [".github/agent-runtime/", undefined, true],
      ["skills/demo/", ".agents/skills/demo/", false],
    ],
  );
  assert.equal(subject.kit_owned_paths.format_line, "format-3: update first");
  assert.deepEqual(
    subject.workflows.map((w) => w.path),
    [
      ".github/workflows/demo-reusable.yml",
      ".github/workflows/harness-images.yml",
      ".github/workflows/publish-cli.yml",
    ],
  );
  assert.deepEqual(
    subject.callers.map((c) => c.path),
    ["examples/demo-caller.yml", "examples/factory/factory-demo.yml"],
  );
  assert.deepEqual(subject.runtime.value, "24");
  assert.equal(build.archive.sha256, sha(archive));
  assert.equal(build.archive.size, archive.length);
  assert.equal(build.archive.file, "fixture-cli-0.0.1.tgz");
  assert.match(build.tools.npm, /^\d+\.\d+\.\d+/);
  assert.equal(build.tools.node, process.versions.node);
  assert.equal(build.builder.from_candidate, false);
  assert.match(run.stdout, /^subject sha256: [0-9a-f]{64}\narchive sha256: [0-9a-f]{64}\n$/);
  assert.ok(run.stdout.includes(sha(serialise(subject))));
});

for (const bin of ["bin/x.mjs", "x.mjs"]) {
  test(`a bin at ${bin}, stored 100644, builds with mode 0644 and its allowance`, (t) => {
    const root = scratch(t);
    const files = baseFiles();
    files["cli/package.json"] = JSON.stringify({
      ...PACKAGE,
      bin: { fixture: bin },
      files: [bin, "src/"],
    });
    files["cli/bin/x.mjs"] = null;
    files[`cli/${bin}`] = "#!/usr/bin/env node\n";
    const repo = makeRepo(root, files);
    const { out } = expectBuild(root, repo);
    const { manifest, archive } = built(out);
    const entry = manifest.subject.archive_expected.find((e) => e.path === `package/${bin}`);
    assert.equal(entry.mode, "0644");
    assert.deepEqual(manifest.subject.archive_transformations, [
      { path: `package/${bin}`, transformation: "bin-may-be-executable" },
    ]);
    const actual = readArchive(archive).find((e) => e.path === `package/${bin}`);
    const changed =
      actual.mode === 0o644
        ? []
        : [{ path: `package/${bin}`, mode: actual.mode.toString(8).padStart(4, "0") }];
    assert.deepEqual(manifest.build.archive.modes, changed);
  });
}

test("a build under umask 077 gives the subject and contents of one under 022", (t) => {
  const root = scratch(t);
  const files = baseFiles();
  files["cli/src/tool.sh"] = { text: "#!/bin/sh\n", mode: 0o755 };
  const repo = makeRepo(root, files);
  const wide = built(expectBuild(root, repo, { umask: "022" }).out);
  const narrow = built(expectBuild(root, repo, { umask: "077" }).out);
  assert.ok(serialise(wide.manifest.subject).equals(serialise(narrow.manifest.subject)));
  assert.deepEqual(contents(narrow.archive), contents(wide.archive));
  const tool = narrow.manifest.subject.archive_expected.find(
    (e) => e.path === "package/src/tool.sh",
  );
  assert.equal(tool.mode, "0755");
});

test("export-subst never applies: the archive holds the stored bytes", (t) => {
  const root = scratch(t);
  const files = baseFiles();
  const stored = "export const commit = '$Format:%H$';\n";
  files["cli/src/a.mjs"] = stored;
  files[".gitattributes"] = "cli/src/a.mjs export-subst\n";
  const repo = makeRepo(root, files);
  const { archive } = built(expectBuild(root, repo).out);
  const entry = readArchive(archive).find((e) => e.path === "package/src/a.mjs");
  assert.equal(entry.bytes.toString("utf8"), stored);
});

test("images and workflows are read as text, with the offline markers", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const { manifest } = built(expectBuild(root, repo).out);
  const [image] = manifest.subject.images;
  assert.equal(manifest.subject.images.length, 1);
  assert.equal(image.harness, "demo");
  assert.equal(image.digest, DIGEST);
  assert.equal(image.inputs, INPUTS);
  assert.equal(image.registry, "not-checked");
  assert.equal(image.adapter.path, "cli/src/harness/demo.mjs");
  assert.equal(image.image_script.path, "docker/harness-images/image.mjs");
  assert.deepEqual(image.from, [
    `FROM node:24@sha256:${"a".repeat(64)} AS harness`,
    `from debian@sha256:${"b".repeat(64)}`,
  ]);
  const demo = manifest.subject.workflows.find((w) => w.path.endsWith("demo-reusable.yml"));
  assert.deepEqual(demo.node, [
    { job: "plain", node: ["runner-default"] },
    { job: "before", node: ["runner-default", '"22"'] },
    { job: "inside", node: ["runner-default", ".nvmrc"] },
    { job: "after", node: ['"22"'] },
    { job: "none", node: [] },
  ]);
  const publish = manifest.subject.workflows.find((w) => w.path.endsWith("publish-cli.yml"));
  assert.deepEqual(publish.node, [{ job: "publish", node: [".nvmrc"] }]);
});

test("a filter driver that no attribute names leaves the checkout buildable", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const marker = join(root, "filter-ran");
  git(repo, ["config", "filter.x.clean", `sh -c 'touch ${marker}; cat'`], {
    home: join(root, "home"),
  });
  expectBuild(root, repo);
  assert.equal(existsSync(marker), false);
});

test("a linked worktree is a checkout top", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const linked = join(root, "linked");
  git(repo, ["worktree", "add", "-q", "--detach", linked], { home: join(root, "home") });
  const { manifest } = built(expectBuild(root, linked).out);
  assert.equal(manifest.subject.repository.commit, head(root, repo));
});

test("build.builder records a builder that runs from the candidate's own commit", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  mkdirSync(join(repo, "scripts"));
  copyFileSync(SCRIPT, join(repo, "scripts", "candidate-manifest.mjs"));
  copyFileSync(SCHEMA_FILE, join(repo, "scripts", "candidate-manifest.schema.json"));
  commitAll(root, repo, "builder");
  const out = join(root, "own-out");
  mkdirSync(out);
  const run = spawnBuilderFrom(root, join(repo, "scripts", "candidate-manifest.mjs"), repo, out);
  assert.equal(run.status, 0, run.stderr);
  const { manifest } = built(out);
  assert.deepEqual(manifest.build.builder, { commit: head(root, repo), from_candidate: true });
});

test("build.builder is null for a copy in an ignored folder, or an edit hidden from git status", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const checkout = makeRepo(root, { ".gitignore": "tmp/\n" }, "builder");
  const script = join(checkout, "scripts", "candidate-manifest.mjs");
  const copy = join(checkout, "tmp", "scripts", "candidate-manifest.mjs");
  for (const target of [script, copy]) {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(SCRIPT, target);
    copyFileSync(SCHEMA_FILE, join(dirname(target), "candidate-manifest.schema.json"));
  }
  commitAll(root, checkout, "builder");
  const builderOf = (from, name) => {
    const out = join(root, name);
    mkdirSync(out);
    const run = spawnBuilderFrom(root, from, repo, out);
    assert.equal(run.status, 0, run.stderr);
    return built(out).manifest.build.builder.commit;
  };
  assert.equal(builderOf(script, "own"), head(root, checkout));
  assert.equal(builderOf(copy, "copy"), null);
  // Another name beside the script, and a loaded file the commit does not
  // hold, both ignored.
  const renamed = join(checkout, "scripts", "builder-local.mjs");
  copyFileSync(SCRIPT, renamed);
  writeFileSync(join(checkout, ".git", "info", "exclude"), "scripts/builder-local.mjs\n");
  assert.equal(builderOf(renamed, "renamed"), null);
  assert.equal(builderOf(script, "beside"), head(root, checkout));
  // A file it does not load, so that only the flag can tell.
  writeFileSync(join(checkout, ".gitignore"), "tmp/\n# edited\n");
  const home = join(root, "home");
  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    git(checkout, ["update-index", `--${flag}`, ".gitignore"], { home });
    assert.equal(git(checkout, ["status", "--porcelain"], { home }), "", flag);
    assert.equal(builderOf(script, flag), null, flag);
    git(checkout, ["update-index", `--no-${flag}`, ".gitignore"], { home });
  }
  git(checkout, ["checkout", "-q", ".gitignore"], { home });
  const schema = "scripts/candidate-manifest.schema.json";
  git(checkout, ["rm", "-q", "--cached", schema], { home });
  git(checkout, ["commit", "-q", "-m", "without the schema"], { home });
  writeFileSync(
    join(checkout, ".git", "info", "exclude"),
    `${schema}\nscripts/builder-local.mjs\n`,
  );
  assert.equal(git(checkout, ["status", "--porcelain"], { home }), "");
  assert.equal(builderOf(script, "unheld"), null);
});

test("build.builder is null when a loaded file has other bytes than its commit, or the checkout moves", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  // A folder name that ends in a space is read as it is, for both options.
  const checkout = makeRepo(root, { "README.md": "x\n" }, "builder ");
  const script = join(checkout, "scripts", "candidate-manifest.mjs");
  const schema = "scripts/candidate-manifest.schema.json";
  mkdirSync(dirname(script));
  copyFileSync(SCRIPT, script);
  copyFileSync(SCHEMA_FILE, join(checkout, schema));
  commitAll(root, checkout, "builder");
  const home = join(root, "home");
  const first = head(root, checkout);
  const builderOf = (name, bin) => {
    const out = join(root, name);
    mkdirSync(out);
    const run = spawnBuilderFrom(root, script, repo, out, bin);
    assert.equal(run.status, 0, run.stderr);
    return built(out).manifest.build.builder.commit;
  };
  assert.equal(builderOf("own"), first);
  const itself = join(root, "itself");
  mkdirSync(itself);
  const oddly = makeRepo(root, baseFiles(), "candidate ");
  assert.equal(spawnBuilderFrom(root, script, oddly, itself).status, 0);

  const text = readFileSync(join(checkout, schema), "utf8");
  writeFileSync(join(checkout, ".git", "info", "attributes"), `${schema} text eol=crlf\n`);
  writeFileSync(join(checkout, schema), text.replaceAll("\n", "\r\n"));
  git(checkout, ["add", schema], { home });
  assert.equal(git(checkout, ["status", "--porcelain"], { home }), "");
  assert.equal(builderOf("crlf"), null);
  rmSync(join(checkout, ".git", "info", "attributes"));
  git(checkout, ["reset", "-q", "--hard", first], { home });
  writeFileSync(join(checkout, schema), `${text}\n`);
  commitAll(root, checkout, "second");
  const second = head(root, checkout);
  git(checkout, ["reset", "-q", "--hard", first], { home });
  assert.equal(builderOf("again"), first);
  // The checkout moves to the second commit after the script has started.
  assert.equal(builderOf("moved", movingGit(root, checkout, second)), null);
  assert.equal(head(root, checkout), second);
  assert.equal(git(checkout, ["status", "--porcelain"], { home }), "");
});

// A folder with a git that first switches `checkout` to `commit`, once.
function movingGit(root, checkout, commit) {
  const bin = join(root, "moving-git");
  mkdirSync(bin);
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const lines = [
    "#!/bin/sh",
    `if [ ! -e "${bin}/moved" ]; then`,
    `  : > "${bin}/moved"`,
    `  "${real}" -C "${checkout}" reset -q --hard ${commit}`,
    "fi",
    `exec "${real}" "$@"`,
  ];
  writeFileSync(join(bin, "git"), `${lines.join("\n")}\n`, { mode: 0o755 });
  return bin;
}

function spawnBuilderFrom(root, script, repo, out, bin) {
  return spawnSync(
    process.execPath,
    [script, "build", "--repo", repo, "--revision", "HEAD", "--out", out],
    {
      env: {
        PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter),
        HOME: join(root, "home"),
      },
      encoding: "utf8",
    },
  );
}

test("a node in the packed copy of cli/ never runs, whatever PATH holds", (t) => {
  const root = scratch(t);
  const marker = join(root, "cli-node-ran");
  const files = {
    ...baseFiles(),
    "cli/node": { text: `#!/bin/sh\ntouch ${marker}\nexit 1\n`, mode: 0o755 },
  };
  const repo = makeRepo(root, files);
  expectBuild(root, repo, { bin: ".:" });
  assert.equal(existsSync(marker), false);
});

test("npm reads no workspace root above the temporary folder", (t) => {
  const root = scratch(t);
  const repo = makeRepo(root);
  const temp = join(root, "shared-tmp");
  const elsewhere = join(root, "elsewhere");
  mkdirSync(temp);
  mkdirSync(elsewhere);
  writeFileSync(
    join(temp, "package.json"),
    JSON.stringify({ name: "root", workspaces: ["*/package"] }),
  );
  writeFileSync(join(temp, ".npmrc"), `pack-destination=${elsewhere}\n`);
  expectBuild(root, repo, { temp });
  assert.deepEqual(readdirSync(elsewhere), []);
});
