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
  releaseOf,
  sha256,
  writeExpected,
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
  const run = runVerifier(checkArgs(candidate, prefix));
  expectRefused(run, reason);
  return run;
}

const differs = (mutate) => mutated(plain, mutate, "installed-content-differs");
const dependency = (candidate, mutate) => mutated(candidate, mutate, "installed-dependency");

test("row 10: one byte of a resource changed", () => {
  differs(({ pkg }) => writeFileSync(join(pkg, "src/resource.json"), RESOURCE.replace("f", "g")));
});

test("row 10: a file's mode or a folder's mode changed", () => {
  differs(({ pkg }) => chmodSync(join(pkg, "README.md"), 0o600));
  differs(({ pkg }) => chmodSync(join(pkg, "src/a.mjs"), 0o755));
  differs(({ pkg }) => chmodSync(join(pkg, "src/a.mjs"), 0o4644));
  differs(({ pkg }) => chmodSync(join(pkg, "bin/x.mjs"), 0o2755));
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
  differs(({ pkg }) => mkdirSync(join(pkg, "extra"), { mode: 0o755 }));
  differs(({ pkg }) => mkdirSync(join(pkg, "src/a.mjs.d"), { mode: 0o755 }));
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
  // npm's modes under umask 022, whatever umask the suite runs under.
  const mask = process.umask(0o022);
  try {
    cpSync(prefix, copy, { recursive: true, verbatimSymlinks: true });
  } finally {
    process.umask(mask);
  }
  chmodSync(copy, 0o755);
  expectVerified(runVerifier(checkArgs(plain, copy)));
});

// `check` against a release file changed by `change`, after `mutate`.
function checkedWith(candidate, change, mutate, reason) {
  const prefix = prefixFolder(root);
  expectVerified(runVerifier(installArgs(candidate, prefix)));
  const name = candidate.manifest.subject.product.name;
  mutate?.({ prefix, pkg: join(prefix, "lib/node_modules", name), bin: join(prefix, "bin") });
  const release = writeExpected(root, releaseOf(candidate.manifest, change));
  const run = runVerifier(checkArgs({ ...candidate, ...release }, prefix));
  expectRefused(run, reason);
  return run;
}

test("row 10: an installed package.json that matches its digest but is not a JSON object", () => {
  for (const text of ["FILE-CONTENT-SHOWN-HERE not json", "null", "[]"]) {
    const entry = { sha256: sha256(Buffer.from(text)), size: Buffer.byteLength(text) };
    const run = checkedWith(
      plain,
      (r) => ({
        ...r,
        archive_expected: r.archive_expected.map((e) =>
          e.path === "package/package.json" ? { ...e, ...entry } : e,
        ),
      }),
      ({ pkg }) => writeFileSync(join(pkg, "package.json"), text),
      "installed-content-differs",
    );
    assert.equal(
      run.stderr,
      "refused: installed-content-differs: lib/node_modules/fixture-cli/package.json\n",
    );
  }
});

test("row 10: a name that is not valid UTF-8, under the root or in bin; row 9 at the prefix", () => {
  const bad = (folder) =>
    Buffer.concat([Buffer.from(`${folder}/`), Buffer.from([0xff]), Buffer.from(".js")]);
  differs(({ pkg }) => writeFileSync(bad(join(pkg, "src")), "x"));
  // Named as the folder, so the detail never carries the undecodable name.
  const run = differs(({ bin }) => writeFileSync(bad(bin), "x"));
  assert.equal(run.stderr, "refused: installed-content-differs: bin\n");
  dependency(plain, ({ prefix }) => writeFileSync(bad(prefix), "x"));
});

test("row 10: a product.name that is not a package name, on check", () => {
  for (const name of ["../x", "a/b/c", "@scope/../x", "x/"]) {
    checkedWith(
      plain,
      (r) => ({ ...r, product: { ...r.product, name } }),
      null,
      "installed-content-differs",
    );
  }
});

test("row 10: the scope folder's mode changed", () => {
  mutated(
    scoped,
    ({ prefix }) => chmodSync(join(prefix, "lib/node_modules/@fixture"), 0o700),
    "installed-content-differs",
  );
});

test("row 10: a bin path that is not an expected file", () => {
  const run = checkedWith(
    plain,
    (r) => ({
      ...r,
      archive_expected: r.archive_expected.filter((e) => e.path !== "package/bin/x.mjs"),
      archive_transformations: [],
    }),
    ({ pkg }) => rmSync(join(pkg, "bin"), { recursive: true }),
    "installed-content-differs",
  );
  assert.equal(run.stderr, "refused: installed-content-differs: bin/fixture\n");
});

test("row 10: a command replaced by a regular file", () => {
  differs(({ bin, pkg }) => {
    unlinkSync(join(bin, "fixture"));
    writeFileSync(join(bin, "fixture"), readFileSync(join(pkg, "bin/x.mjs")), { mode: 0o755 });
  });
});
