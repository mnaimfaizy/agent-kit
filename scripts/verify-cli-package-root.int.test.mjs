// The rule of `check --owner root`: everything belongs to root and nobody else
// can write it. Each condition is made wrong alone, for two accounts, with
// made-up owners over real files; then the whole command in a checkout of its
// own, and Git on a checkout of another owner.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";

import { closure } from "./bind-cli-package-fixtures.mjs";
import { git } from "./candidate-manifest-fixtures.mjs";
import { madeUp, statusText } from "./root-rule-fixtures.mjs";
import { Refusal, checkRootOwned } from "./verify-cli-package.mjs";
import {
  SKIP,
  buildCandidate,
  checkArgs,
  installArgs,
  listing,
  prefixFolder,
  realTool,
  runVerifier,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const CHILD = fileURLToPath(new URL("./root-rule-child.mjs", import.meta.url));
const VERIFIER = "scripts/verify-cli-package.mjs";

let root;
let count = 0;
before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "vcp-root-")));
});
after(() => root && rmSync(root, { recursive: true, force: true }));

const folder = (name) => {
  const path = join(root, `${name}-${++count}`);
  mkdirSync(path);
  return path;
};

// A place with a file, a folder, a link inside it and one that leads, through a
// second link, to a file outside it.
function place() {
  const top = folder("case");
  const at = join(top, "place");
  const outside = join(top, "outside");
  mkdirSync(join(at, "sub"), { recursive: true });
  mkdirSync(join(outside, "deep"), { recursive: true });
  writeFileSync(join(at, "sub", "file"), "x");
  writeFileSync(join(outside, "deep", "target"), "x");
  symlinkSync("sub/file", join(at, "near"));
  symlinkSync("../outside/hop", join(at, "far"));
  symlinkSync("deep/target", join(outside, "hop"));
  return {
    top,
    at,
    sub: join(at, "sub"),
    file: join(at, "sub", "file"),
    near: join(at, "near"),
    far: join(at, "far"),
    hop: join(outside, "hop"),
    outside,
    deep: join(outside, "deep"),
    target: join(outside, "deep", "target"),
  };
}

const ACCOUNTS = [
  ["the engine's account", { uid: 1000, gid: 1000 }],
  ["the publisher's account", { uid: 997, gid: 985 }],
];

const refused = (paths, rules, detail) =>
  assert.throws(
    () => checkRootOwned(paths, madeUp(rules)),
    (e) => e instanceof Refusal && e.reason === "prefix-permissions" && e.detail === detail,
    detail,
  );

for (const [who, ids] of ACCOUNTS) {
  const status = statusText(ids);

  test(`a place that meets the rule passes, and every part of it is judged: ${who}`, () => {
    const p = place();
    const seen = [];
    checkRootOwned([p.at], madeUp({ status, seen }));
    const parts = ["/", root, p.top, p.at, p.sub, p.file, p.near, p.far, p.hop, p.deep, p.target];
    for (const path of parts) assert.ok(seen.includes(path), path);
  });

  test(`an owner that is not root refuses, at each part alone: ${who}`, () => {
    const p = place();
    for (const path of ["/", root, p.top, p.at, p.sub, p.file, p.near, p.far]) {
      refused([p.at], { status, change: { [path]: { uid: ids.uid } } }, path);
    }
    for (const path of [p.outside, p.hop, p.deep, p.target]) {
      refused([p.at], { status, change: { [path]: { uid: 1001 } } }, path);
    }
  });

  test(`a part its group or others can write refuses, sticky or not: ${who}`, () => {
    const p = place();
    for (const path of [root, p.top, p.at, p.sub, p.file, p.outside, p.deep, p.target]) {
      for (const mode of [0o020, 0o002, 0o1002]) {
        refused([p.at], { status, change: { [path]: { mode } } }, path);
      }
    }
    // A link's own mode says nothing.
    checkRootOwned([p.at], madeUp({ status, change: { [p.far]: { mode: 0o022 } } }));
  });

  test(`what the account can write, or cannot be shown unable to, refuses: ${who}`, () => {
    const p = place();
    for (const path of [root, p.at, p.sub, p.file, p.deep, p.target]) {
      refused([p.at], { status, writable: { [path]: true } }, path);
      refused([p.at], { status, writable: { [path]: "ETIMEDOUT" } }, path);
    }
    for (const code of ["EACCES", "EPERM", "EROFS"]) {
      checkRootOwned([p.at], madeUp({ status, writable: { [p.file]: code } }));
    }
  });

  test(`a file that cannot be read, a folder not read or searched, refuses: ${who}`, () => {
    const p = place();
    for (const path of [p.file, p.target]) {
      refused([p.at], { status, denied: { [path]: constants.R_OK } }, path);
    }
    for (const path of [root, p.at, p.sub, p.deep]) {
      refused([p.at], { status, denied: { [path]: constants.R_OK } }, path);
      refused([p.at], { status, denied: { [path]: constants.X_OK } }, path);
    }
    refused([p.at], { status, missing: [p.file] }, p.file);
    // No link leads into this folder, so only its listing can fail.
    const sealed = join(p.at, "sealed");
    mkdirSync(sealed);
    chmodSync(sealed, 0o000);
    try {
      // The made-up lstat says nothing of it, so the listing is what fails.
      if (process.getuid() !== 0) refused([p.at], { status }, sealed);
    } finally {
      chmodSync(sealed, 0o755);
    }
  });
}

test("a link to nothing, a loop of links and a name that is not UTF-8 refuse", () => {
  const dangling = place();
  rmSync(dangling.target);
  refused([dangling.at], {}, dangling.target);

  const loop = place();
  symlinkSync("loop", join(loop.at, "loop"));
  refused([loop.at], {}, join(loop.at, "loop"));

  const named = place();
  writeFileSync(Buffer.concat([Buffer.from(`${named.sub}/`), Buffer.from([0xff])]), "x");
  refused([named.at], {}, named.sub);
});

test("what a folder holds is judged when only a link leads there", () => {
  const p = place();
  const linked = join(p.top, "linked");
  mkdirSync(join(linked, "inner"), { recursive: true });
  const file = join(linked, "inner", "file");
  writeFileSync(file, "x");
  symlinkSync("../linked", join(p.at, "to-folder"));
  const seen = [];
  checkRootOwned([p.at], madeUp({ seen }));
  assert.ok(seen.includes(file));
  refused([p.at], { writable: { [file]: true } }, file);
  refused([p.at], { change: { [file]: { uid: 1000 } } }, file);
  refused([p.at], { change: { [join(linked, "inner")]: { mode: 0o020 } } }, join(linked, "inner"));
});

test("links that lead back into the tree end, and each folder is walked once", () => {
  const p = place();
  symlinkSync("..", join(p.sub, "up"));
  symlinkSync(".", join(p.sub, "self"));
  symlinkSync("../place/sub", join(p.at, "again"));
  const seen = [];
  checkRootOwned([p.at, p.sub], madeUp({ seen }));
  assert.equal(seen.filter((path) => path === p.file).length, 1);
});

test("a path is judged as given and as resolved, and has to be absolute", () => {
  const p = place();
  // `..` leaves the folder the link leads to, not the one the link is in.
  symlinkSync(p.deep, join(p.top, "way"));
  const given = `${p.top}/way/../deep/target`;
  checkRootOwned([given], madeUp());
  refused([given], { change: { [join(p.top, "way")]: { uid: 1000 } } }, join(p.top, "way"));
  refused([given], { change: { [p.outside]: { uid: 1000 } } }, p.outside);
  refused(["relative/path"], {}, "relative/path");
  // The second path is judged too.
  refused([p.at, p.outside], { change: { [p.hop]: { uid: 1000 } } }, p.hop);
});

test("root, changed numbers and any capability refuse, naming the line", () => {
  const p = place();
  const by = (options, detail) => refused([p.at], { status: statusText(options) }, detail);
  by({ uid: 0 }, "Uid");
  for (let i = 0; i < 4; i++) {
    const four = [1000, 1000, 1000, 1000].map((id, j) => (i === j ? 1001 : id)).join("\t");
    by({ lines: { Uid: four } }, "Uid");
    by({ lines: { Gid: four } }, "Gid");
  }
  for (const name of ["CapInh", "CapPrm", "CapEff", "CapAmb"]) {
    by({ lines: { [name]: "0000000000000400" } }, name);
    by({ lines: { [name]: null } }, name);
  }
  by({ lines: { Uid: null } }, "Uid");
  by({ lines: { Gid: "1000\t1000\t1000" } }, "Gid");
  by({ lines: { Name: "node\nUid:\t1000\t1000\t1000\t1000" } }, "Uid");
  // The group of root is no refusal, and the bounding set grants nothing.
  checkRootOwned([p.at], madeUp({ status: statusText({ gid: 0 }) }));
});

const ordinary = !SKIP && process.getuid() !== 0;

nodeTest(
  "real files: root's program passes, this account's file does not",
  {
    skip: SKIP || (!ordinary && "needs an ordinary account"),
  },
  () => {
    checkRootOwned(["/usr/bin/git"]);
    const mine = join(folder("mine"), "file");
    writeFileSync(mine, "x");
    // /tmp has the sticky bit and is writable by all: no exception here.
    assert.throws(
      () => checkRootOwned([mine]),
      (e) => e instanceof Refusal && e.detail === "/tmp",
    );
  },
);

// A clean checkout of the verifier and what it loads, committed, with an
// install made by it, and a PATH of its own.
let fixture;
function checkout() {
  if (fixture) return fixture;
  const top = folder("command");
  const at = join(top, "checkout");
  for (const path of closure(VERIFIER)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(at, path));
  }
  const home = join(top, "home");
  git(at, ["init", "-q"], { home });
  git(at, ["add", "-A"], { home });
  git(at, ["commit", "-q", "-m", "checkout"], { home });
  const commit = git(at, ["rev-parse", "HEAD"], { home }).trim();
  const candidate = buildCandidate(top);
  const prefix = prefixFolder(top);
  const script = join(at, VERIFIER);
  const installed = runVerifier(installArgs(candidate, prefix), { script });
  assert.equal(installed.status, 0, installed.stderr);
  fixture = { top, at, script, commit, candidate, prefix, line: installed.stdout.trim() };
  return fixture;
}

function child(spec, path = process.env.PATH) {
  const run = spawnSync(process.execPath, [CHILD, JSON.stringify(spec)], {
    env: { PATH: path },
    cwd: tmpdir(),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const owned = (f, extra = ["--owner", "root"]) => [...checkArgs(f.candidate, f.prefix), ...extra];

test("check --owner root gives the line of check, after judging the prefix and the checkout", () => {
  const f = checkout();
  const before = [...listing(f.prefix), ...listing(f.at)];
  for (const extra of [["--owner", "root"], ["--owner=root"]]) {
    const out = child({ script: f.script, argv: owned(f, extra) });
    assert.equal(out.line, f.line, out.detail);
    for (const top of [f.prefix, f.at]) {
      for (const entry of listing(top)) {
        const path = join(top, entry.slice(2));
        assert.ok(out.seen.includes(path), path);
      }
    }
  }
  assert.equal(JSON.parse(f.line).verifier.commit, f.commit);
  assert.deepEqual([...listing(f.prefix), ...listing(f.at)], before);
  const without = child({ script: f.script, argv: checkArgs(f.candidate, f.prefix) });
  assert.equal(without.line, f.line);
  assert.deepEqual(without.seen, [], "without the option nothing of the rule runs");
});

test("check --owner root refuses the prefix, the checkout and each program as prefix-permissions", () => {
  const f = checkout();
  const node = join(dirname(process.execPath), "node");
  const points = [
    f.prefix,
    join(f.prefix, "lib", "node_modules"),
    join(f.at, "scripts", "candidate-manifest.mjs"),
    join(f.at, ".git", "HEAD"),
    f.at,
    dirname(node),
    node,
    realTool("npm"),
    realpathSync(realTool("npm")),
    realTool("git"),
    dirname(realTool("git")),
  ];
  for (const path of points) {
    const rules = { change: { [path]: { uid: 1000 } } };
    const out = child({ script: f.script, argv: owned(f), rules });
    assert.deepEqual([out.reason, out.detail], ["prefix-permissions", path]);
  }
  const rules = { status: statusText({ uid: 0 }) };
  const root = child({ script: f.script, argv: owned(f), rules });
  assert.deepEqual([root.reason, root.detail], ["prefix-permissions", "Uid"]);
});

test("check --owner root judges the prefix as given, a link on the way too", () => {
  const f = checkout();
  const way = join(folder("way"), "to-prefix");
  symlinkSync(f.prefix, way);
  const argv = [...checkArgs(f.candidate, way), "--owner", "root"];
  assert.equal(child({ script: f.script, argv }).line, f.line);
  const out = child({ script: f.script, argv, rules: { change: { [way]: { uid: 1000 } } } });
  assert.deepEqual([out.reason, out.detail], ["prefix-permissions", way]);
});

test("check --owner root refuses a program that PATH does not hold", () => {
  const f = checkout();
  const bin = folder("bin");
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(realpathSync(realTool("npm")), join(bin, "npm"));
  const out = child({ script: f.script, argv: owned(f) }, bin);
  assert.deepEqual([out.reason, out.detail], ["prefix-permissions", "git"]);
});

test("--owner takes root alone, for check alone", () => {
  const f = checkout();
  const by = (argv, detail) => {
    const out = child({ script: f.script, argv });
    assert.deepEqual([out.reason, out.detail], ["usage", detail], argv.join(" "));
  };
  by(owned(f, ["--owner", "me"]), "--owner");
  by(owned(f, ["--owner"]), "--owner");
  by(owned(f, ["--owner="]), "--owner");
  by(owned(f, ["--owner", "root", "--owner", "root"]), "--owner");
  by([...installArgs(f.candidate, f.prefix), "--owner", "root"], "option");
  // As the value of another option it is that value, as before.
  by(["check", "--prefix", "--owner", "--prefix", f.prefix], "--prefix");
  by(["check", "--expected", "--owner"], "--expected-sha256");
});

// A git on PATH that takes every checkout below `clone` for another owner's,
// records its arguments and runs the real one.
function foreignGit(clone) {
  const bin = folder("foreign");
  const record = join(bin, "calls");
  writeFileSync(record, "");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${record}'
case "$PWD/" in '${clone}'/*) export GIT_TEST_ASSUME_DIFFERENT_OWNER=1 ;; esac
exec '${realTool("git")}' "$@"
`,
    { mode: 0o755 },
  );
  return {
    path: `${bin}:${process.env.PATH}`,
    calls: () => readFileSync(record, "utf8").split("\n").filter(Boolean),
    clear: () => writeFileSync(record, ""),
  };
}

test("a checkout of another owner is read only once it met the rule, by its own path", () => {
  const f = checkout();
  const stand = foreignGit(f.at);
  const plain = child({ script: f.script, argv: checkArgs(f.candidate, f.prefix) }, stand.path);
  assert.equal(JSON.parse(plain.line).verifier.commit, null);
  assert.ok(stand.calls().length > 0);
  for (const call of stand.calls()) assert.doesNotMatch(call, /safe\.directory/);

  stand.clear();
  const judged = child({ script: f.script, argv: owned(f) }, stand.path);
  assert.equal(judged.line, f.line, judged.detail);
  assert.ok(stand.calls().length >= 5);
  for (const call of stand.calls()) {
    assert.ok(call.startsWith(`-c core.fsmonitor=false -c safe.directory=${f.at} `), call);
  }

  const read = (commit) => child({ script: f.script, commit }, stand.path).commit;
  assert.equal(read({ safeDirectory: f.at }), f.commit);
  assert.equal(read({ safeDirectory: f.top }), null);
  assert.equal(read({}), null);
  assert.equal(read(undefined), null);
});

test("the exported reading gives null for a checkout that is not clean", () => {
  const f = checkout();
  const read = () => child({ script: f.script, commit: {} }).commit;
  assert.equal(read(), f.commit);
  const stray = join(f.at, "stray");
  writeFileSync(stray, "x");
  try {
    assert.equal(read(), null);
  } finally {
    rmSync(stray);
  }
});
