// Genuine installs: a Candidate manifest and a release file, both forms of
// `bin`, the caller's umask, a postinstall that must not run, and what each
// child the verifier starts receives.

import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test as nodeTest } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import { installArchive } from "./verify-cli-package.mjs";
import {
  CREDENTIAL,
  SKIP,
  allBytes,
  buildCandidate,
  checkArgs,
  craftArchive,
  expectRefused,
  expectVerified,
  fakeTool,
  installArgs,
  listing,
  prefixFolder,
  realTool,
  recorded,
  releaseOf,
  runVerifier,
  scratch,
  sha256,
  writeExpected,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const RESULT_KEYS = [
  "archive",
  "commands",
  "expected_sha256",
  "installed",
  "kind",
  "package_root",
  "prefix",
  "product",
  "tools",
  "verifier",
  "version",
];

// The installed inventory, read here from the disk on its own, so the result
// line's digest is checked against the prefix rather than against itself.
function inventoryOf(prefix) {
  const items = [];
  for (const line of listing(prefix)) {
    const [type, path] = [line[0], line.slice(2)];
    const at = join(prefix, path);
    if (type === "l") items.push({ path, target: readlinkSync(at) });
    if (type === "f") {
      const bytes = readFileSync(at);
      const mode = (lstatSync(at).mode & 0o7777).toString(8).padStart(4, "0");
      items.push({ path, mode, sha256: sha256(bytes), size: bytes.length });
    }
  }
  items.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return sha256(serialise(items));
}

function expectResult(result, { prefix, digest, kind, manifest, commands }) {
  const product = manifest.subject.product;
  const root = join(realpathSync(prefix), "lib/node_modules", product.name);
  assert.deepEqual(Object.keys(result).sort(), RESULT_KEYS);
  assert.equal(result.version, 1);
  assert.equal(result.expected_sha256, digest);
  assert.equal(result.kind, kind);
  assert.deepEqual(result.product, { name: product.name, version: product.version });
  assert.deepEqual(result.archive, { sha256: manifest.build.archive.sha256 });
  assert.equal(result.prefix, realpathSync(prefix));
  assert.equal(result.package_root, root);
  assert.deepEqual(result.commands, commands);
  assert.equal(result.installed, inventoryOf(prefix));
  assert.equal(result.tools.node.version, process.version);
  assert.equal(realpathSync(result.tools.node.path), realpathSync(process.execPath));
  assert.equal(result.tools.node.sha256, sha256(readFileSync(realpathSync(process.execPath))));
  assert.match(result.tools.npm.version, /^\d+\.\d+\.\d+/);
  assert.ok(result.verifier.commit === null || /^[0-9a-f]{40,64}$/.test(result.verifier.commit));
  assert.equal(
    result.verifier.from_expected,
    result.verifier.commit === manifest.subject.repository.commit,
  );
  for (const { link, target } of commands) {
    assert.ok(existsSync(join(prefix, link)), link);
    assert.equal(readlinkSync(join(prefix, link)), target);
  }
}

const FIXTURE_COMMAND = [
  { link: "bin/fixture", name: "fixture", target: "../lib/node_modules/fixture-cli/bin/x.mjs" },
];

test("a Candidate manifest installs, leaves only the root and its links, and checks again", (t) => {
  const root = scratch(t, "vcp-install-");
  const candidate = buildCandidate(root);
  const prefix = prefixFolder(root);
  const installed = runVerifier(installArgs(candidate, prefix));
  const result = expectVerified(installed);
  expectResult(result, { prefix, ...candidate, kind: "candidate", commands: FIXTURE_COMMAND });
  assert.deepEqual(
    listing(prefix).filter((l) => !l.includes("fixture-cli/")),
    ["d bin", "l bin/fixture", "d lib", "d lib/node_modules", "d lib/node_modules/fixture-cli"],
  );
  const checked = runVerifier(checkArgs(candidate, prefix));
  expectVerified(checked);
  assert.equal(checked.stdout, installed.stdout);
  assert.ok(!allBytes(prefix).includes(CREDENTIAL));
});

test("a release file with the same digests and contents installs and checks", (t) => {
  const root = scratch(t, "vcp-release-");
  const candidate = buildCandidate(root);
  const release = { ...candidate, ...writeExpected(root, releaseOf(candidate.manifest)) };
  const prefix = prefixFolder(root);
  const installed = runVerifier(installArgs(release, prefix));
  expectResult(expectVerified(installed), {
    prefix,
    digest: release.digest,
    manifest: candidate.manifest,
    kind: "release",
    commands: FIXTURE_COMMAND,
  });
  const checked = runVerifier(checkArgs(release, prefix));
  assert.equal(expectVerified(checked) && checked.stdout, installed.stdout);

  const other = writeExpected(
    root,
    releaseOf(candidate.manifest, (r) => ({ ...r, product: { ...r.product, version: "0.0.2" } })),
  );
  const empty = prefixFolder(root);
  expectRefused(runVerifier(installArgs({ ...candidate, ...other }, empty)), "archive-dependency");
  assert.deepEqual(readdirSync(empty), []);
});

test("the caller's umask 077 gives the result line of umask 022", (t) => {
  const root = scratch(t, "vcp-umask-");
  const candidate = buildCandidate(root);
  const lines = ["022", "077"].map((umask) => {
    const prefix = prefixFolder(root);
    const result = expectVerified(runVerifier(installArgs(candidate, prefix), { umask }));
    assert.ok(listing(prefix).length > 0);
    return { ...result, prefix: null, package_root: null };
  });
  assert.deepEqual(lines[1], lines[0]);
});

test("a string bin under a scope gives one link named for the package", (t) => {
  const root = scratch(t, "vcp-string-bin-");
  const candidate = buildCandidate(root, {
    pkg: { name: "@fixture/scoped-cli", bin: "bin/x.mjs" },
  });
  const prefix = prefixFolder(root);
  const result = expectVerified(runVerifier(installArgs(candidate, prefix)));
  expectResult(result, {
    prefix,
    ...candidate,
    kind: "candidate",
    commands: [
      {
        link: "bin/scoped-cli",
        name: "scoped-cli",
        target: "../lib/node_modules/@fixture/scoped-cli/bin/x.mjs",
      },
    ],
  });
  assert.deepEqual(readdirSync(join(prefix, "lib/node_modules")), ["@fixture"]);
  expectVerified(runVerifier(checkArgs(candidate, prefix)));
});

test("two commands give two links, and a 100755 file outside bin installs and checks", (t) => {
  const root = scratch(t, "vcp-two-bins-");
  const candidate = buildCandidate(root, {
    pkg: { bin: { one: "bin/x.mjs", two: "bin/y.mjs" }, files: ["bin/", "src/"] },
    files: {
      "cli/bin/y.mjs": "#!/usr/bin/env node\n",
      "cli/src/tool.sh": { text: "#!/bin/sh\necho fixture\n", mode: 0o755 },
    },
  });
  const prefix = prefixFolder(root);
  const result = expectVerified(runVerifier(installArgs(candidate, prefix)));
  expectResult(result, {
    prefix,
    ...candidate,
    kind: "candidate",
    commands: [
      { link: "bin/one", name: "one", target: "../lib/node_modules/fixture-cli/bin/x.mjs" },
      { link: "bin/two", name: "two", target: "../lib/node_modules/fixture-cli/bin/y.mjs" },
    ],
  });
  const tool = join(prefix, "lib/node_modules/fixture-cli/src/tool.sh");
  assert.equal(lstatSync(tool).mode & 0o7777, 0o755);
  assert.equal(
    lstatSync(join(prefix, "lib/node_modules/fixture-cli/src/a.mjs")).mode & 0o7777,
    0o644,
  );
  expectVerified(runVerifier(checkArgs(candidate, prefix)));
});

test("a postinstall passed straight to the install step writes no marker", (t) => {
  const root = scratch(t, "vcp-postinstall-");
  const marker = join(root, "marker");
  const pkg = {
    name: "fixture-hooked",
    version: "0.0.1",
    scripts: {
      preinstall: `node -e "require('fs').writeFileSync('${marker}', 'pre')"`,
      install: `node -e "require('fs').writeFileSync('${marker}', 'install')"`,
      postinstall: `node -e "require('fs').writeFileSync('${marker}', 'post')"`,
    },
  };
  const bytes = craftArchive({ "package/package.json": { text: JSON.stringify(pkg) } });
  const prefix = prefixFolder(root);
  installArchive({ npm: realTool("npm"), bytes, prefix });
  assert.ok(existsSync(join(prefix, "lib/node_modules/fixture-hooked/package.json")));
  assert.equal(existsSync(marker), false);
  assert.ok(!listing(root).some((l) => l.endsWith("/marker")));
});

test("npm gets only PATH, HOME, the options and the copy; git only PATH and an empty HOME", (t) => {
  const root = scratch(t, "vcp-children-");
  const candidate = buildCandidate(root);
  const record = join(root, "record");
  const npmBin = fakeTool(root, "npm", { record, then: realTool("npm") });
  const gitBin = fakeTool(root, "git", { record, then: realTool("git") });
  const prefix = prefixFolder(root);
  const run = runVerifier(installArgs(candidate, prefix), { bin: `${npmBin}:${gitBin}` });
  expectVerified(run);

  const [npm, ...more] = recorded(record, "npm");
  assert.deepEqual(more, []);
  assert.deepEqual(Object.keys(npm.env).sort(), ["HOME", "PATH"]);
  assert.ok(npm.env.PATH.split(":").every((p) => p.startsWith("/")));
  const temp = npm.cwd;
  assert.equal(dirname(temp), "/tmp");
  assert.match(temp, new RegExp(`^/tmp/verify-cli-package-${run.pid}-`));
  assert.equal(npm.env.HOME, join(temp, "home"));
  assert.equal(npm.umask, 0o022);
  const copy = join(temp, "package.tgz");
  assert.deepEqual(npm.args, [
    "install",
    "--global",
    "--prefix",
    realpathSync(prefix),
    "--ignore-scripts",
    "--offline",
    "--no-audit",
    "--no-fund",
    "--no-update-notifier",
    `--userconfig=${join(temp, "userconfig")}`,
    `--globalconfig=${join(temp, "globalconfig")}`,
    `--cache=${join(temp, "cache")}`,
    "--logs-max=0",
    copy,
  ]);
  assert.equal(npm.files[copy], sha256(readFileSync(candidate.archive)));
  assert.equal(existsSync(temp), false);

  const gits = recorded(record, "git");
  assert.ok(gits.length > 0);
  for (const git of gits) {
    assert.deepEqual(Object.keys(git.env).sort(), ["HOME", "PATH"]);
    assert.deepEqual(git.home, []);
    assert.deepEqual(git.args.slice(0, 2), ["-c", "core.fsmonitor=false"]);
  }
  for (const child of [npm, ...gits]) assert.ok(!JSON.stringify(child).includes(CREDENTIAL));
});

test("a stand-in for the privileged step reads its credential only after install and check pass", (t) => {
  const root = scratch(t, "vcp-gate-");
  const candidate = buildCandidate(root);
  const reads = [];
  // The later privileged step: a caller reaches the credential only after
  // both runs exit 0.
  const privileged = (runs) => {
    if (runs.every((r) => r.status === 0)) reads.push(CREDENTIAL);
  };

  const prefix = prefixFolder(root);
  const install = runVerifier(installArgs(candidate, prefix));
  const check = runVerifier(checkArgs(candidate, prefix));
  assert.equal(reads.length, 0);
  privileged([install, check]);
  assert.deepEqual(reads, [CREDENTIAL]);

  const wrong = { ...candidate, digest: "0".repeat(64) };
  const refused = prefixFolder(root);
  const failed = runVerifier(installArgs(wrong, refused));
  expectRefused(failed, "expected-identity");
  privileged([failed]);
  assert.deepEqual(reads, [CREDENTIAL]);
  for (const run of [install, check, failed]) {
    assert.ok(!`${run.stdout}${run.stderr}`.includes(CREDENTIAL));
  }
  assert.ok(!allBytes(prefix).includes(CREDENTIAL));
});

test("each child's environment holds only PATH and HOME, whatever the caller sets", (t) => {
  const root = scratch(t, "vcp-caller-env-");
  const candidate = buildCandidate(root);
  const record = join(root, "record");
  const npmBin = fakeTool(root, "npm", { record, then: realTool("npm") });
  const gitBin = fakeTool(root, "git", { record, then: realTool("git") });
  const prefix = prefixFolder(root);
  const env = {
    NODE_V8_COVERAGE: join(root, "coverage"),
    LANG: "C.UTF-8",
    npm_config_registry: "https://example.invalid",
    GIT_DIR: join(root, "elsewhere"),
  };
  expectVerified(runVerifier(installArgs(candidate, prefix), { env, bin: `${npmBin}:${gitBin}` }));
  const children = [...recorded(record, "npm"), ...recorded(record, "git")];
  assert.ok(children.length > 1);
  for (const child of children) assert.deepEqual(Object.keys(child.env).sort(), ["HOME", "PATH"]);
});
