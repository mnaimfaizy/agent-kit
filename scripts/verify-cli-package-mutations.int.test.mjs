// Rows 9 and 10: each change to an install after `install` exits 0 makes
// `check` refuse, with an unexpected dependency tested before any other rule.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import {
  SKIP,
  buildCandidate,
  checkArgs,
  expectRefused,
  expectVerified,
  installArgs,
  prefixFolder,
  runVerifier,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const RESOURCE = '{"harness":"fixture"}\n';

let root;
let plain;
let scoped;
before(() => {
  if (SKIP) return;
  root = mkdtempSync(join(tmpdir(), "vcp-mutations-"));
  const files = { "cli/src/resource.json": RESOURCE };
  plain = buildCandidate(root, { files });
  scoped = buildCandidate(root, { pkg: { name: "@fixture/scoped-cli" }, files });
});
after(() => root && rmSync(root, { recursive: true, force: true }));

// A fresh genuine install, changed by `mutate`, then checked again.
function mutated(candidate, mutate, reason) {
  const prefix = prefixFolder(root);
  expectVerified(runVerifier(installArgs(candidate, prefix)));
  const name = candidate.manifest.subject.product.name;
  mutate({ prefix, pkg: join(prefix, "lib/node_modules", name), bin: join(prefix, "bin") });
  expectRefused(runVerifier(checkArgs(candidate, prefix)), reason);
}

const differs = (mutate) => mutated(plain, mutate, "installed-content-differs");
const dependency = (candidate, mutate) => mutated(candidate, mutate, "installed-dependency");

test("row 10: one byte of a resource changed", () => {
  differs(({ pkg }) => writeFileSync(join(pkg, "src/resource.json"), RESOURCE.replace("f", "g")));
});

test("row 10: a file's mode or a folder's mode changed", () => {
  differs(({ pkg }) => chmodSync(join(pkg, "README.md"), 0o600));
  differs(({ pkg }) => chmodSync(join(pkg, "src/a.mjs"), 0o755));
  differs(({ pkg }) => chmodSync(join(pkg, "bin/x.mjs"), 0o644));
  differs(({ pkg }) => chmodSync(join(pkg, "src"), 0o700));
  differs(({ bin }) => chmodSync(bin, 0o700));
  differs(({ prefix }) => chmodSync(join(prefix, "lib"), 0o700));
  differs(({ prefix }) => chmodSync(join(prefix, "lib/node_modules"), 0o775));
  differs(({ pkg }) => chmodSync(pkg, 0o750));
});

test("row 10: a file added or removed", () => {
  differs(({ pkg }) => writeFileSync(join(pkg, "src/extra.mjs"), "export {};\n"));
  differs(({ pkg }) => unlinkSync(join(pkg, "src/resource.json")));
  differs(({ pkg }) => unlinkSync(join(pkg, "package.json")));
});

test("row 10: a file replaced by a link, or another kind of file", () => {
  differs(({ pkg, prefix }) => {
    const copy = join(prefix, "..", `resource-copy-${Date.now()}.json`);
    writeFileSync(copy, RESOURCE);
    unlinkSync(join(pkg, "src/resource.json"));
    symlinkSync(copy, join(pkg, "src/resource.json"));
  });
  differs(({ pkg }) => {
    unlinkSync(join(pkg, "src/a.mjs"));
    assert.equal(spawnSync("mkfifo", [join(pkg, "src/a.mjs")]).status, 0);
  });
});

test("row 10: a hard link added to a file", () => {
  differs(({ pkg, prefix }) =>
    linkSync(join(pkg, "src/a.mjs"), join(prefix, "..", `hard-${Date.now()}`)),
  );
  differs(({ pkg }) => linkSync(join(pkg, "src/a.mjs"), join(pkg, "src/b.mjs")));
});

test("row 10: a command link pointed elsewhere, or at a link outside that leads back", () => {
  differs(({ bin }) => {
    unlinkSync(join(bin, "fixture"));
    symlinkSync("../lib/node_modules/fixture-cli/src/a.mjs", join(bin, "fixture"));
  });
  differs(({ bin, pkg, prefix }) => {
    const outside = join(prefix, "..", `back-${Date.now()}`);
    symlinkSync(join(pkg, "bin/x.mjs"), outside);
    unlinkSync(join(bin, "fixture"));
    symlinkSync(outside, join(bin, "fixture"));
  });
});

test("row 10: a command link missing, an extra entry in bin, or bin not a real folder", () => {
  differs(({ bin }) => unlinkSync(join(bin, "fixture")));
  differs(({ bin }) =>
    symlinkSync("../lib/node_modules/fixture-cli/bin/x.mjs", join(bin, "other")),
  );
  differs(({ bin }) => writeFileSync(join(bin, "notes"), "x"));
  differs(({ bin, prefix }) => {
    const moved = join(prefix, "..", `bin-${Date.now()}`);
    renameSync(bin, moved);
    symlinkSync(moved, bin);
  });
});

test("row 10: a link at the package root or above it", () => {
  differs(({ pkg, prefix }) => {
    const moved = join(prefix, "..", `root-${Date.now()}`);
    renameSync(pkg, moved);
    symlinkSync(moved, pkg);
  });
  differs(({ prefix }) => {
    const moved = join(prefix, "..", `lib-${Date.now()}`);
    renameSync(join(prefix, "lib"), moved);
    symlinkSync(moved, join(prefix, "lib"));
  });
});

test("row 10: package.json changed, so its bin is never trusted", () => {
  differs(({ pkg }) => {
    const text = readFileSync(join(pkg, "package.json"), "utf8");
    writeFileSync(join(pkg, "package.json"), text.replace('"fixture"', '"fixturf"'));
  });
});

test("row 9: <root>/node_modules/x/index.js or a second package", () => {
  dependency(plain, ({ pkg }) => {
    mkdirSync(join(pkg, "node_modules/x"), { recursive: true });
    writeFileSync(join(pkg, "node_modules/x/index.js"), "module.exports = 1;\n");
  });
  dependency(plain, ({ prefix }) => {
    mkdirSync(join(prefix, "lib/node_modules/other"));
    writeFileSync(join(prefix, "lib/node_modules/other/package.json"), "{}");
  });
  dependency(plain, ({ pkg }) => mkdirSync(join(pkg, "src/node_modules")));
});

test("row 9: share, a .package-lock.json, or another entry of the prefix or lib", () => {
  dependency(plain, ({ prefix }) => mkdirSync(join(prefix, "share/man/man1"), { recursive: true }));
  dependency(plain, ({ prefix }) =>
    writeFileSync(join(prefix, "lib/node_modules/.package-lock.json"), "{}"),
  );
  dependency(plain, ({ prefix }) => writeFileSync(join(prefix, "lib/other"), "x"));
  dependency(plain, ({ prefix }) => writeFileSync(join(prefix, "etc"), "x"));
});

test("row 9: another entry in the scope folder, and a scoped install that checks", () => {
  dependency(scoped, ({ prefix }) => mkdirSync(join(prefix, "lib/node_modules/@fixture/other")));
  dependency(scoped, ({ prefix }) => mkdirSync(join(prefix, "lib/node_modules/@another")));
  const prefix = prefixFolder(root);
  expectVerified(runVerifier(installArgs(scoped, prefix)));
  expectVerified(runVerifier(checkArgs(scoped, prefix)));
});

test("row 9 before row 10: a dependency and a changed file give installed-dependency", () => {
  dependency(plain, ({ pkg }) => {
    writeFileSync(join(pkg, "src/resource.json"), RESOURCE.replace("f", "g"));
    unlinkSync(join(pkg, "README.md"));
    mkdirSync(join(pkg, "node_modules"));
  });
});

test("a faithful copy of an install, links kept as written, checks", () => {
  const prefix = prefixFolder(root);
  expectVerified(runVerifier(installArgs(plain, prefix)));
  const copy = prefixFolder(root);
  cpSync(prefix, copy, { recursive: true, verbatimSymlinks: true });
  chmodSync(copy, 0o755);
  expectVerified(runVerifier(checkArgs(plain, copy)));
});
