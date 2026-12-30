// Code planted where a run could pick it up leaves no mark, and what a file
// held is in no line, also after an unexpected error.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  VERIFIER_PATHS,
  copyOf,
  expectPass,
  expectRefusal,
  git,
  makeArgs,
  makeClone,
  makeOptions,
  realTool,
  runTool,
  setOf,
  sha256,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();

const program = (path, text) => writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });

test("a verifier file in the set is not run, whatever it holds", () => {
  const marks = mkdtempSync(join(clone.root, "marks-"));
  VERIFIER_PATHS.forEach((path, i) => {
    if (!path.endsWith(".mjs")) return;
    const code = `import { writeFileSync } from "node:fs";\nwriteFileSync("${marks}/${i}", "");\n`;
    const bytes = Buffer.from(code);
    const set = setOf(clone, {
      files: { [`verifier/${path}`]: bytes },
      approval: (a) => (a.verifier.files[i].sha256 = sha256(bytes)),
    });
    const folder = writeSet(clone.root, set);
    expectRefusal(clone, `verifier-file: verifier/${path}`, ["check", folder]);
    expectPass(clone, ["check", folder, "--without-history"], { cwd: folder });
  });
  assert.deepEqual(readdirSync(marks), []);
});

test("a git in the current folder, an fsmonitor, a filter, a hook and a pager do not run", () => {
  const own = copyOf(clone);
  const marks = mkdtempSync(join(own.root, "marks-"));
  const cwd = mkdtempSync(join(own.root, "cwd-"));
  const planted = join(own.root, "planted");
  program(planted, `echo "$0 $*" > ${marks}/planted\ncat`);
  program(join(cwd, "git"), `: > ${marks}/git`);
  git(own, "config", "core.fsmonitor", planted);
  git(own, "config", "core.pager", planted);
  git(own, "config", "core.sshCommand", planted);
  git(own, "config", "core.hooksPath", own.root);
  for (const kind of ["clean", "smudge", "process"])
    git(own, "config", `filter.x.${kind}`, planted);
  git(own, "config", "diff.x.textconv", planted);
  writeFileSync(join(own.repo, ".git/info/attributes"), "* filter=x diff=x\n");
  // The control: this git does start what is planted.
  git(own, "status");
  assert.deepEqual(readdirSync(marks), ["planted"]);
  writeFileSync(join(marks, "planted"), "");

  const path = [".", "", "bin", ...process.env.PATH.split(":")].join(":");
  const how = { cwd, path, env: { GIT_DIR: "/absent", GIT_TRACE: join(marks, "trace") } };
  expectPass(own, ["check", writeSet(own.root, setOf(own))], how);
  expectPass(own, makeArgs(makeOptions(own)), how);
  assert.deepEqual(readdirSync(marks), ["planted"]);
  assert.equal(readFileSync(join(marks, "planted"), "utf8"), "");
});

test("git gets PATH with its absolute entries, a fresh empty HOME, and nothing else", () => {
  const own = copyOf(clone);
  const seen = mkdtempSync(join(own.root, "seen-"));
  const bin = mkdtempSync(join(own.root, "bin-"));
  // The shell adds PWD, SHLVL and _ itself; the tool sets none of them.
  program(
    join(bin, "git"),
    `{ env; echo "HOLDS=$(ls -A "$HOME")"; echo "ARGS=$*"; } > "$(mktemp ${seen}/XXXXXX)"\n` +
      `exec ${realTool("git")} "$@"`,
  );
  const env = { SECRET: "x", NODE_V8_COVERAGE: join(own.root, "coverage"), TMPDIR: "/absent" };
  const path = `relative:${bin}::${process.env.PATH}`;
  expectPass(own, ["check", writeSet(own.root, setOf(own))], { path, env });
  const calls = readdirSync(seen).map((name) => readFileSync(join(seen, name), "utf8"));
  assert.ok(calls.length > 10);
  for (const call of calls) {
    const held = Object.fromEntries(
      call
        .split("\n")
        .filter(Boolean)
        .map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
    );
    const { ARGS, HOLDS, HOME, PATH, PWD: _, OLDPWD: __, SHLVL: ___, _: ____, ...rest } = held;
    assert.deepEqual(rest, {});
    assert.equal(HOLDS, "");
    assert.match(HOME, /^\/tmp\/release-approval-\d+-\w+\/home$/);
    assert.ok(PATH.split(":").every((folder) => folder.startsWith("/")));
    assert.match(
      ARGS,
      /^--no-replace-objects -c core\.fsmonitor=false -c core\.commitGraph=false /,
    );
  }
});

test("an unexpected error prints fixed words alone, and leaves nothing", () => {
  const own = copyOf(clone);
  const schema = join(own.repo, "scripts/release-approval.schema.json");
  for (const text of ["SECRET", '{ "SECRET": 1 }']) {
    writeFileSync(schema, text);
    const options = makeOptions(own);
    for (const args of [["check", writeSet(own.root, setOf(own))], makeArgs(options)]) {
      const run = runTool(own, args);
      assert.equal(run.stderr, "failed: unexpected error\n");
      assert.equal(run.stdout, "");
      assert.equal(run.status, 1);
    }
    assert.deepEqual(readdirSync(options.out), []);
  }
});
