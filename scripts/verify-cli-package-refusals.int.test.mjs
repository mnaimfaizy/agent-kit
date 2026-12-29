// Refusals of rows 1 to 4 (options and prefix, its permissions, the expected
// identity, the tools) and the order between rows. Each checks the exit, the
// reason, that the prefix holds no package root and that no temporary folder
// is left.

import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import { Refusal, checkPrefixPermissions } from "./verify-cli-package.mjs";
import {
  SKIP,
  buildCandidate,
  checkArgs,
  expectRefused,
  expectVerified,
  fakeTool,
  installArgs,
  listing,
  prefixFolder,
  recorded,
  releaseOf,
  runVerifier,
  sha256,
  writeExpected,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

let root;
let candidate;
before(() => {
  if (SKIP) return;
  root = mkdtempSync(join(tmpdir(), "vcp-refusals-"));
  candidate = buildCandidate(root);
});
after(() => root && rmSync(root, { recursive: true, force: true }));

// A refusal in rows 1 to 7 leaves the prefix as it was: no package root.
function refused(args, reason, options = {}, prefix = args[args.indexOf("--prefix") + 1]) {
  let had = null;
  try {
    had = statSync(prefix).isDirectory() ? listing(prefix) : null;
  } catch {
    // An absent or relative prefix has nothing to compare.
  }
  const run = runVerifier(args, options);
  expectRefused(run, reason);
  if (had !== null) assert.deepEqual(listing(prefix), had);
  return run;
}

const withExpected = (value) => ({ ...candidate, ...writeExpected(root, value) });

test("row 1: an unknown command or option, or --archive given to check", () => {
  const prefix = prefixFolder(root);
  refused(["verify", ...installArgs(candidate, prefix).slice(1)], "usage");
  refused([], "usage", {}, prefix);
  refused([...installArgs(candidate, prefix), "--registry", "https://example.invalid"], "usage");
  refused([...installArgs(candidate, prefix), "--skip=bin/x.mjs"], "usage");
  refused([...checkArgs(candidate, prefix), "--archive", candidate.archive], "usage");
  refused(
    ["check", "--expected", candidate.expected, "--prefix", prefix, "--expected-sha256"],
    "usage",
  );
});

test("row 1: an option given twice, missing or empty", () => {
  const prefix = prefixFolder(root);
  refused([...installArgs(candidate, prefix), `--prefix=${prefix}`], "usage");
  refused([...checkArgs(candidate, prefix), "--expected", candidate.expected], "usage");
  refused(installArgs(candidate, prefix).slice(0, 5).concat(["--prefix", prefix]), "usage");
  refused(["install", "--expected=", ...installArgs(candidate, prefix).slice(3)], "usage");
  refused([...installArgs(candidate, prefix).slice(0, -2), "--prefix="], "usage", {}, prefix);
});

test("row 1: --prefix not absolute, absent, not a folder or not empty", () => {
  const prefix = prefixFolder(root);
  refused(installArgs(candidate, basename(prefix)), "usage", { cwd: dirname(prefix) });
  refused(installArgs(candidate, join(prefix, "absent")), "usage", {}, prefix);
  const file = join(prefix, "..", "a-file");
  writeFileSync(file, "x");
  refused(installArgs(candidate, file), "usage");
  const full = prefixFolder(root);
  writeFileSync(join(full, "left-over"), "x");
  refused(installArgs(candidate, full), "usage");
});

test("row 1: --prefix inside a Git working tree or in the folder of --archive or --expected", () => {
  const inRepo = join(candidate.repo, "untracked-prefix");
  mkdirSync(inRepo);
  chmodSync(inRepo, 0o755);
  refused(installArgs(candidate, inRepo), "usage");
  rmSync(inRepo, { recursive: true });

  const byArchive = join(dirname(candidate.archive), "prefix");
  mkdirSync(byArchive, { mode: 0o755 });
  refused(installArgs(candidate, byArchive), "usage");
  rmSync(byArchive, { recursive: true });

  // A name that starts with two dots is no way out of the folder.
  const dots = join(dirname(candidate.archive), "..prefix");
  mkdirSync(dots, { mode: 0o755 });
  refused(installArgs(candidate, dots), "usage");
  rmSync(dots, { recursive: true });

  // Through a link, so the folder compared is the resolved one.
  const linked = join(root, `expected-link-${Date.now()}`);
  symlinkSync(dirname(candidate.expected), linked);
  const byExpected = join(dirname(candidate.expected), "prefix");
  mkdirSync(byExpected, { mode: 0o755 });
  refused(
    installArgs({ ...candidate, expected: join(linked, basename(candidate.expected)) }, byExpected),
    "usage",
  );
  rmSync(byExpected, { recursive: true });
});

test("row 1: a platform other than Linux", () => {
  const prefix = prefixFolder(root);
  refused(installArgs(candidate, prefix), "usage", {
    nodeArgs: [
      "--import",
      "data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})",
    ],
  });
});

test("row 2: a prefix writable by group or others, or under a folder others can write", () => {
  for (const mode of [0o775, 0o757]) {
    const prefix = prefixFolder(root);
    chmodSync(prefix, mode);
    refused(installArgs(candidate, prefix), "prefix-permissions");
  }
  const open = prefixFolder(root);
  chmodSync(open, 0o777);
  const prefix = join(open, "prefix");
  mkdirSync(prefix, { mode: 0o755 });
  refused(installArgs(candidate, prefix), "prefix-permissions");
  chmodSync(open, 0o755);
});

test("row 2: a prefix or a folder above it owned by another user", () => {
  const me = process.getuid();
  const prefix = prefixFolder(root);
  const real = (path) => statSync(path);
  const as = (path, uid) => (at) =>
    at === path ? { ...real(at), uid, mode: real(at).mode } : real(at);
  const reason = (fn) => {
    try {
      fn();
      return null;
    } catch (e) {
      assert.ok(e instanceof Refusal);
      return e.reason;
    }
  };
  assert.equal(
    reason(() => checkPrefixPermissions(prefix)),
    null,
  );
  assert.equal(
    reason(() => checkPrefixPermissions(prefix, as(prefix, me + 1))),
    "prefix-permissions",
  );
  assert.equal(
    reason(() => checkPrefixPermissions(prefix, as(root, me + 1))),
    "prefix-permissions",
  );
  assert.equal(
    reason(() => checkPrefixPermissions(prefix, as(root, 0))),
    null,
  );
  // A folder owned by root on the real disk, which no test user can chown.
  if (me !== 0) refused(checkArgs(candidate, "/"), "prefix-permissions");
});

test("row 2: a prefix right under a root-owned folder of mode 1777 passes", (t) => {
  const tmp = statSync("/tmp");
  assert.equal(tmp.uid, 0);
  assert.equal(tmp.mode & 0o7777, 0o1777);
  const prefix = mkdtempSync("/tmp/vcp-sticky-");
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  chmodSync(prefix, 0o755);
  expectVerified(runVerifier(installArgs(candidate, prefix)));
});

test("row 3: --expected absent, not a regular file or over 32 MiB", () => {
  const prefix = prefixFolder(root);
  const folder = join(prefixFolder(root), "a-folder");
  mkdirSync(folder);
  refused(
    installArgs({ ...candidate, expected: join(folder, "absent.json") }, prefix),
    "expected-identity",
  );
  refused(installArgs({ ...candidate, expected: folder }, prefix), "expected-identity");
  const big = join(prefixFolder(root), "big.json");
  writeFileSync(big, "");
  truncateSync(big, 32 * 1024 * 1024 + 1);
  refused(
    installArgs({ ...candidate, expected: big, digest: "0".repeat(64) }, prefix),
    "expected-identity",
  );
});

test("row 3: --expected-sha256 malformed or not the file's digest", () => {
  const prefix = prefixFolder(root);
  for (const digest of [
    candidate.digest.toUpperCase(),
    candidate.digest.slice(1),
    "0".repeat(64),
  ]) {
    refused(installArgs({ ...candidate, digest }, prefix), "expected-identity");
  }
});

test("row 3: an expected identity changed by one byte, with the original digest", () => {
  const bytes = readFileSync(candidate.expected);
  const at = bytes.indexOf(Buffer.from('"version":"0.0.1"')) + 12;
  bytes[at] = "2".charCodeAt(0);
  const changed = join(prefixFolder(root), "candidate-manifest.json");
  writeFileSync(changed, bytes);
  refused(
    installArgs({ ...candidate, expected: changed }, prefixFolder(root)),
    "expected-identity",
  );
});

test("row 3: --expected in the folder of --archive, with its own correct digest", () => {
  const beside = join(dirname(candidate.archive), "candidate-manifest.json");
  copyFileSync(candidate.expected, beside);
  refused(installArgs({ ...candidate, expected: beside }, prefixFolder(root)), "expected-identity");
  const dots = join(dirname(candidate.archive), "..expected");
  mkdirSync(dots);
  const below = join(dots, "expected.json");
  copyFileSync(candidate.expected, below);
  refused(installArgs({ ...candidate, expected: below }, prefixFolder(root)), "expected-identity");
  rmSync(dots, { recursive: true });
  rmSync(beside);
});

test("row 3: a link to --expected placed in the folder of --archive", () => {
  const link = join(dirname(candidate.archive), `manifest-link-${Date.now()}.json`);
  symlinkSync(candidate.expected, link);
  refused(installArgs({ ...candidate, expected: link }, prefixFolder(root)), "expected-identity");
  rmSync(link);
});

test("row 1 and 2: --prefix through a link is resolved, and its resolved chain is checked", () => {
  // A link in a folder others can write, to a prefix in a sound one: passes,
  // and the result names the resolved prefix.
  const open = prefixFolder(root);
  chmodSync(open, 0o777);
  const prefix = prefixFolder(root);
  const link = join(open, "prefix-link");
  symlinkSync(prefix, link);
  const result = expectVerified(runVerifier(installArgs(candidate, link)));
  assert.equal(result.prefix, realpathSync(prefix));
  assert.equal(result.package_root, join(realpathSync(prefix), "lib/node_modules/fixture-cli"));
  // A link in a sound folder, to a prefix under a folder others can write: refused.
  const inside = join(open, "prefix");
  mkdirSync(inside, { mode: 0o755 });
  const back = join(prefixFolder(root), "link");
  symlinkSync(inside, back);
  refused(installArgs(candidate, back), "prefix-permissions", {}, inside);
  chmodSync(open, 0o755);
});

test("row 3: not canonical bytes, not JSON, or neither a manifest nor a release", () => {
  const prefix = prefixFolder(root);
  const write = (text) => {
    const path = join(prefixFolder(root), "expected.json");
    writeFileSync(path, text);
    return { ...candidate, expected: path, digest: sha256(Buffer.from(text)) };
  };
  refused(
    installArgs(write(JSON.stringify(candidate.manifest, null, 2)), prefix),
    "expected-identity",
  );
  refused(installArgs(write("not json"), prefix), "expected-identity");
  refused(installArgs(write("[]"), prefix), "expected-identity");
  const extra = { ...candidate.manifest, approved: true };
  refused(installArgs(withExpected(extra), prefix), "expected-identity");
  const v2 = { ...candidate.manifest, version: 2 };
  refused(installArgs(withExpected(v2), prefix), "expected-identity");
});

test("row 3: a release file against its schema and its code checks", () => {
  const prefix = prefixFolder(root);
  const release = (change) =>
    installArgs(withExpected(releaseOf(candidate.manifest, change)), prefix);
  const first = (r) => r.archive_expected[0];
  const cases = [
    (r) => ({ ...r, approval: { reviewer: "fixture" } }),
    (r) => ({ ...r, accepted: true }),
    (r) => ({ ...r, result: "pass" }),
    (r) => ({ ...r, version: 2 }),
    (r) => ({ ...r, kind: "candidate" }),
    (r) => ({ ...r, product: { ...r.product, repository: { url: "x" } } }),
    (r) => ({ ...r, archive: { ...r.archive, reviewer: "fixture" } }),
    (r) => ({
      ...r,
      archive_expected: [{ ...first(r), size: 1.5 }, ...r.archive_expected.slice(1)],
    }),
    (r) => ({
      ...r,
      archive_expected: [{ ...first(r), size: -1 }, ...r.archive_expected.slice(1)],
    }),
    (r) => ({ ...r, archive_expected: [first(r), ...r.archive_expected] }),
    (r) => ({
      ...r,
      archive_expected: [{ ...first(r), path: "package/../x" }, ...r.archive_expected],
    }),
    (r) => {
      const { tag, ...rest } = r;
      return rest;
    },
  ];
  for (const change of cases) refused(release(change), "expected-identity");
});

test("row 4: no node or no npm on PATH, or a node other than the one running", () => {
  const prefix = prefixFolder(root);
  const record = join(root, `record-${Date.now()}`);
  const npm = fakeTool(root, "npm", { record });
  refused(installArgs(candidate, prefix), "tool-identity", { path: npm });

  const nodeOnly = prefixFolder(root);
  symlinkSync(process.execPath, join(nodeOnly, "node"));
  refused(installArgs(candidate, prefix), "tool-identity", { path: nodeOnly });

  const otherNode = prefixFolder(root);
  writeFileSync(join(otherNode, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  refused(installArgs(candidate, prefix), "tool-identity", {
    path: `${otherNode}:${npm}:${dirname(process.execPath)}`,
  });
  assert.deepEqual(recorded(record, "npm"), []);
});

test("row 4: a node or npm version that cannot be read", () => {
  const prefix = prefixFolder(root);
  refused(installArgs(candidate, prefix), "tool-identity", {
    nodeArgs: [
      "--import",
      "data:text/javascript,Object.defineProperty(process,'version',{value:'unknown'})",
    ],
  });
  const bare = join(prefixFolder(root), "bin");
  mkdirSync(bare);
  writeFileSync(join(bare, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  refused(installArgs(candidate, prefix), "tool-identity", {
    path: `${bare}:${dirname(process.execPath)}`,
  });
});

test("row 4: an engines.node above the running Node or in a form it does not read", () => {
  const prefix = prefixFolder(root);
  const record = join(root, `record-${Date.now()}`);
  const npm = fakeTool(root, "npm", { record });
  for (const range of [
    ">=99",
    `>=${process.versions.node.split(".")[0]}.999`,
    `>=${process.versions.node
      .split(".")
      .map((n, i) => (i === 2 ? Number(n) + 1 : n))
      .join(".")}`,
    "^22",
    "22",
    ">= 22",
  ]) {
    const release = releaseOf(candidate.manifest, (r) => ({
      ...r,
      product: { ...r.product, engines: [{ name: "node", range }] },
    }));
    refused(installArgs(withExpected(release), prefix), "tool-identity", { bin: npm });
  }
  const none = releaseOf(candidate.manifest, (r) => ({
    ...r,
    product: { ...r.product, engines: [] },
  }));
  refused(installArgs(withExpected(none), prefix), "tool-identity", { bin: npm });
  assert.deepEqual(recorded(record, "npm"), []);
});

test("the first failure is the one returned", () => {
  const prefix = prefixFolder(root);
  const npm = fakeTool(root, "npm", { record: join(root, `record-${Date.now()}`) });
  // Row 3 before row 4: a wrong digest and no npm.
  const nodeOnly = prefixFolder(root);
  symlinkSync(process.execPath, join(nodeOnly, "node"));
  refused(installArgs({ ...candidate, digest: "0".repeat(64) }, prefix), "expected-identity", {
    path: nodeOnly,
  });
  refused(checkArgs({ ...candidate, digest: "0".repeat(64) }, prefix), "expected-identity", {
    path: nodeOnly,
  });
  // Row 1 before row 5: a wrong archive digest and a prefix that is not empty.
  const changed = join(prefixFolder(root), "changed.tgz");
  writeFileSync(changed, "not the archive");
  const full = prefixFolder(root);
  writeFileSync(join(full, "left-over"), "x");
  refused(installArgs({ ...candidate, archive: changed }, full), "usage", { bin: npm });
  // Row 2 before row 3.
  const open = prefixFolder(root);
  chmodSync(open, 0o775);
  refused(installArgs({ ...candidate, digest: "0".repeat(64) }, open), "prefix-permissions");
});

test("row 1: a --prefix the user cannot read", (t) => {
  if (process.getuid() === 0) return t.skip("root reads any folder");
  const prefix = prefixFolder(root);
  chmodSync(prefix, 0o300);
  try {
    const run = runVerifier(installArgs(candidate, prefix));
    expectRefused(run, "usage");
    assert.equal(run.stderr, "refused: usage: --prefix\n");
  } finally {
    chmodSync(prefix, 0o755);
  }
  assert.deepEqual(readdirSync(prefix), []);
});

test("row 1: an empty option value, from a folder that is not above the prefix", () => {
  const cwd = prefixFolder(root);
  const prefix = prefixFolder(root);
  const run = refused(
    ["install", "--expected=", ...installArgs(candidate, prefix).slice(3)],
    "usage",
    { cwd },
  );
  assert.equal(run.stderr, "refused: usage: --expected\n");
});

test("row 2: a folder two levels above the prefix that others can write", () => {
  const open = prefixFolder(root);
  chmodSync(open, 0o777);
  const middle = join(open, "middle");
  mkdirSync(middle, { mode: 0o755 });
  const prefix = join(middle, "prefix");
  mkdirSync(prefix, { mode: 0o755 });
  const run = refused(installArgs(candidate, prefix), "prefix-permissions");
  assert.equal(run.stderr, `refused: prefix-permissions: ${realpathSync(open)}\n`);
  chmodSync(open, 0o755);
});

test("row 3: a valid expected identity over 32 MiB with its true digest", () => {
  const base = releaseOf(candidate.manifest);
  const filler = [];
  const entry = { type: "file", mode: "0644", sha256: "e".repeat(64), size: 1 };
  for (let i = 0; filler.length * 120 < 33 * 1024 * 1024; i++) {
    filler.push({ path: `package/filler/${String(i).padStart(8, "0")}.txt`, ...entry });
  }
  const big = withExpected({ ...base, archive_expected: [...base.archive_expected, ...filler] });
  assert.ok(statSync(big.expected).size > 32 * 1024 * 1024);
  const run = refused(installArgs(big, prefixFolder(root)), "expected-identity");
  assert.equal(run.stderr, "refused: expected-identity: --expected\n");
  rmSync(dirname(big.expected), { recursive: true });
});

test("row 4 before row 5: no npm on PATH and a wrong archive", () => {
  const changed = join(prefixFolder(root), "changed.tgz");
  writeFileSync(changed, "not the archive");
  const nodeOnly = prefixFolder(root);
  symlinkSync(process.execPath, join(nodeOnly, "node"));
  const run = refused(
    installArgs({ ...candidate, archive: changed }, prefixFolder(root)),
    "tool-identity",
    {
      path: nodeOnly,
    },
  );
  assert.equal(run.stderr, "refused: tool-identity: npm\n");
});
