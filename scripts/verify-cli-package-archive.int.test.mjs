// Refusals of rows 5 to 8: the archive digest, the archive check, the package
// rule and the install. Each checks the exit, the reason, the prefix and that
// no temporary folder is left.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import { Refusal, installArchive } from "./verify-cli-package.mjs";
import {
  CREDENTIAL,
  SKIP,
  buildCandidate,
  craftArchive,
  craftedRelease,
  expectRefused,
  fakeTool,
  installArgs,
  leftovers,
  prefixFolder,
  realTool,
  recorded,
  releaseOf,
  runVerifier,
  sha256,
  sha512,
  writeExpected,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

let root;
let candidate;
before(() => {
  if (SKIP) return;
  root = mkdtempSync(join(tmpdir(), "vcp-archive-"));
  candidate = buildCandidate(root);
});
after(() => root && rmSync(root, { recursive: true, force: true }));

// Rows 5 to 7 refuse before the install, so the prefix stays empty.
function refusedEmpty(args, reason, options) {
  const prefix = args[args.indexOf("--prefix") + 1];
  const run = runVerifier(args, options);
  expectRefused(run, reason);
  assert.deepEqual(readdirSync(prefix), []);
  return run;
}

const refusal = (fn) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof Refusal) return e.reason;
    throw e;
  }
  return null;
};

test("row 5: --archive absent, not a regular file or over 64 MiB", () => {
  const folder = join(prefixFolder(root), "archives");
  mkdirSync(folder);
  for (const archive of [join(folder, "absent.tgz"), folder]) {
    refusedEmpty(installArgs({ ...candidate, archive }, prefixFolder(root)), "archive-digest");
  }
  const big = join(folder, "big.tgz");
  writeFileSync(big, "");
  truncateSync(big, 64 * 1024 * 1024 + 1);
  refusedEmpty(installArgs({ ...candidate, archive: big }, prefixFolder(root)), "archive-digest");
});

test("row 5: a changed archive with a matching .sha256 beside it", () => {
  const bytes = readFileSync(candidate.archive);
  bytes[bytes.length - 1] ^= 1;
  const folder = prefixFolder(root);
  const changed = join(folder, "changed.tgz");
  writeFileSync(changed, bytes);
  writeFileSync(`${changed}.sha256`, `${sha256(bytes)}  changed.tgz\n`);
  writeFileSync(`${changed}.sha512`, `${sha512(bytes)}\n`);
  refusedEmpty(
    installArgs({ ...candidate, archive: changed }, prefixFolder(root)),
    "archive-digest",
  );
});

test("row 5: a SHA-256 that matches with a SHA-512 that does not", () => {
  const other = sha512(Buffer.from("another archive"));
  const release = releaseOf(candidate.manifest, (r) => ({
    ...r,
    archive: { ...r.archive, sha512: other },
  }));
  const args = installArgs({ ...candidate, ...writeExpected(root, release) }, prefixFolder(root));
  refusedEmpty(args, "archive-digest");
});

test("row 5: a SHA-512 that matches with a SHA-256 that does not", () => {
  const release = releaseOf(candidate.manifest, (r) => ({
    ...r,
    archive: { ...r.archive, sha256: "0".repeat(64) },
  }));
  const args = installArgs({ ...candidate, ...writeExpected(root, release) }, prefixFolder(root));
  refusedEmpty(args, "archive-digest");
});

test("row 6: the archive breaks the archive check", () => {
  const cases = [
    (r) => ({
      ...r,
      archive_expected: r.archive_expected.map((e, i) =>
        i === 0 ? { ...e, sha256: "0".repeat(64) } : e,
      ),
    }),
    (r) => ({ ...r, archive_expected: r.archive_expected.slice(1) }),
    (r) => ({
      ...r,
      archive_expected: [
        ...r.archive_expected,
        { ...r.archive_expected[0], path: "package/zz-missing" },
      ],
    }),
    (r) => ({
      ...r,
      archive_expected: r.archive_expected.map((e) =>
        e.path === "package/README.md" ? { ...e, mode: "0755" } : e,
      ),
    }),
  ];
  for (const change of cases) {
    const release = releaseOf(candidate.manifest, change);
    const args = installArgs({ ...candidate, ...writeExpected(root, release) }, prefixFolder(root));
    refusedEmpty(args, "archive-content-differs");
  }
});

const pkgFile = (pkg) => ({ "package/package.json": { text: JSON.stringify(pkg) } });
const BASE = {
  name: "fixture-crafted",
  version: "0.0.1",
  engines: { node: ">=22" },
  bin: { c: "bin/c.mjs" },
};
const BIN = { "package/bin/c.mjs": { text: "#!/usr/bin/env node\n" } };

function crafted(files, options) {
  const made = craftedRelease(root, files, { bins: ["package/bin/c.mjs"], ...options });
  return installArgs(made, prefixFolder(root));
}

test("row 7: package.json missing or not JSON", () => {
  const product = {
    name: "fixture-crafted",
    version: "0.0.1",
    engines: [{ name: "node", range: ">=22" }],
  };
  refusedEmpty(crafted({ ...BIN }, { product }), "archive-dependency");
  refusedEmpty(
    crafted({ ...BIN, "package/package.json": { text: "{not json" } }, { product }),
    "archive-dependency",
  );
  refusedEmpty(
    crafted({ ...BIN, "package/package.json": { text: "[]" } }, { product }),
    "archive-dependency",
  );
});

test("row 7: name, version or engines other than product", () => {
  const product = {
    name: "fixture-crafted",
    version: "0.0.1",
    engines: [{ name: "node", range: ">=22" }],
  };
  for (const change of [
    { name: "fixture-other" },
    { version: "0.0.2" },
    { engines: { node: ">=22", npm: ">=10" } },
    { engines: ">=22" },
  ]) {
    refusedEmpty(
      crafted({ ...BIN, ...pkgFile({ ...BASE, ...change }) }, { product }),
      "archive-dependency",
    );
  }
});

test("row 7: a dependency field, an install hook, man or directories", () => {
  const changes = [
    { dependencies: { "left-pad": "1.0.0" } },
    { optionalDependencies: { x: "1" } },
    { peerDependencies: { x: "1" } },
    { bundleDependencies: ["x"] },
    { bundledDependencies: ["x"] },
    ...["preinstall", "install", "postinstall", "prepare", "prepublish", "prepack", "postpack"].map(
      (hook) => ({
        scripts: { [hook]: "node -e 0" },
      }),
    ),
    { man: "man/c.1" },
    { directories: { bin: "bin" } },
  ];
  for (const change of changes) {
    refusedEmpty(crafted({ ...BIN, ...pkgFile({ ...BASE, ...change }) }), "archive-dependency");
  }
});

test("row 7: an archive and an expected identity that both list a node_modules file", () => {
  const files = {
    ...BIN,
    ...pkgFile(BASE),
    "package/node_modules/x/index.js": { text: "module.exports = 1;\n" },
  };
  refusedEmpty(crafted(files), "archive-dependency");
});

test("row 8: the temporary folder or file cannot be created or written", () => {
  const prefix = prefixFolder(root);
  const bytes = readFileSync(candidate.archive);
  const npm = realTool("npm");
  const missing = join(root, "no-such-folder");
  assert.equal(
    refusal(() => installArchive({ npm, bytes, prefix, tempRoot: missing })),
    "install-failed",
  );
  // Not bytes at all: the write of the temporary file throws.
  assert.equal(
    refusal(() => installArchive({ npm, bytes: {}, prefix, tempRoot: root })),
    "install-failed",
  );
  if (process.getuid() !== 0) {
    const shut = join(root, "read-only");
    mkdirSync(shut, { mode: 0o500 });
    chmodSync(shut, 0o500);
    assert.equal(
      refusal(() => installArchive({ npm, bytes, prefix, tempRoot: shut })),
      "install-failed",
    );
    chmodSync(shut, 0o700);
  }
  assert.deepEqual(leftovers(process.pid), []);
  assert.deepEqual(
    readdirSync(root).filter((n) => n.startsWith("verify-cli-package-")),
    [],
  );
});

test("row 8: npm install exits non-zero, and npm's output is not printed", () => {
  const record = join(root, `record-${Date.now()}`);
  const npm = fakeTool(root, "npm", { record, exit: 1, say: true });
  const prefix = prefixFolder(root);
  const run = runVerifier(installArgs(candidate, prefix), { bin: npm });
  expectRefused(run, "install-failed");
  assert.equal(run.stderr, "refused: install-failed: npm install\n");
  const [child] = recorded(record, "npm");
  assert.deepEqual(Object.keys(child.env).sort(), ["HOME", "PATH"]);
  assert.ok(!JSON.stringify(child).includes(CREDENTIAL));
  assert.equal(existsSync(child.cwd), false);
});

test("row 8: npm install that does not end in time", () => {
  const npm = join(fakeTool(root, "npm", { sleep: 5 }), "npm");
  const prefix = prefixFolder(root);
  const bytes = readFileSync(candidate.archive);
  const started = Date.now();
  assert.equal(
    refusal(() => installArchive({ npm, bytes, prefix, timeout: 300 })),
    "install-failed",
  );
  assert.ok(Date.now() - started < 4000);
  assert.deepEqual(leftovers(process.pid), []);
  assert.equal(existsSync(dirname(npm)), true);
});
