// How a run of `published` or `record` may start: the options and the programs
// each needs.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  argsOf,
  checkRefusal,
  copyOf,
  expectUnpublished,
  makeRelease,
  program,
  publish,
  publishedOptions,
  realTool,
  recordOptions,
  runTool,
  toolCheckout,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : publish(makeRelease());

const OPTIONS = { published: publishedOptions, record: recordOptions };
const NAMES = {
  published:
    "repo gh preparation preparation-sha256 prepared-manifest prepared-manifest-sha256 " +
    "prepared-archive prepared-archive-sha256 published-archive registry attestations " +
    "trusted-root out",
  record:
    "publication publication-sha256 expected expected-sha256 install-line check-line " +
    "qualification-sha256 out",
};
// Past every check of the options: the files of `record` are not there.
const NEXT = {
  published: (done) => assert.equal(done.status, 0, done.stderr),
  record: (done) => checkRefusal(done, "publication-invalid: --publication"),
};

for (const command of Object.keys(OPTIONS)) {
  test(`${command}: each option is known, given once and not empty, and none is missing`, () => {
    const options = OPTIONS[command](clean);
    assert.equal(Object.keys(options).join(" "), NAMES[command]);
    const args = argsOf(options, command);
    const usage = (given, detail) => checkRefusal(runTool(clean, given), `usage: ${detail}`);
    for (const extra of ["--tag=v1.0.0", "--from=v1.0.0", "--approved", "file"]) {
      usage([...args, extra], "option");
    }
    // Nobody has these digests from elsewhere, so there is no option for one.
    for (const fetched of ["published-archive", "registry", "attestations", "trusted-root"]) {
      usage([...args, `--${fetched}-sha256=${"0".repeat(64)}`], "option");
    }
    for (const line of ["install-line", "check-line"]) {
      usage([...args, `--${line}-sha256=${"0".repeat(64)}`], "option");
    }
    for (const [name, value] of Object.entries(options)) {
      usage([...args, `--${name}`, value], `--${name}`);
      usage(argsOf({ ...options, [name]: "" }, command), `--${name}`);
      const { [name]: _, ...rest } = options;
      usage(argsOf(rest, command), `--${name}`);
      usage([...argsOf(rest, command), `--${name}`], `--${name}`);
    }
    const joined = Object.entries(options).map(([name, value]) => `--${name}=${value}`);
    NEXT[command](runTool(clean, [command, ...joined]));
  });

  test(`${command}: git is needed, python3 is not`, () => {
    const release = copyOf(clean);
    const path = join(release.root, "programs");
    mkdirSync(path);
    const run = () => runTool(release, argsOf(OPTIONS[command](release), command), { path });
    checkRefusal(run(), "usage: git");
    program(join(path, "git"), "echo git version 2.40.9");
    checkRefusal(run(), "usage: git");
    program(join(path, "git"), `exec '${realTool("git")}' "$@"`);
    NEXT[command](run());
  });

  test(`${command}: --out is an existing, empty folder outside the checkouts it knows`, () => {
    const release = copyOf(clean);
    release.tool = toolCheckout(release.root);
    const full = join(release.root, "full");
    const inRepo = join(release.repo, "empty");
    const inTool = join(release.tool, "empty");
    const linked = join(release.root, "linked");
    for (const folder of [full, inRepo, inTool]) mkdirSync(folder);
    writeFileSync(join(full, "kept"), "");
    symlinkSync(inTool, linked);
    const run = (out) => {
      const options = { ...OPTIONS[command](release), out };
      return runTool(release, argsOf(options, command));
    };
    for (const out of [full, join(full, "kept"), join(full, "absent"), inTool, linked]) {
      checkRefusal(run(out), "usage: --out");
    }
    assert.deepEqual(readdirSync(full), ["kept"]);
    // `record` has no --repo, so it cannot know that this folder is in one.
    if (command === "published") checkRefusal(run(inRepo), "usage: --out");
    else NEXT.record(run(inRepo));
  });
}

test("published: --repo is judged as for prepared", () => {
  expectUnpublished(clean, "usage: --repo", { options: { repo: join(clean.repo, "docs") } });
  const shallow = copyOf(clean);
  writeFileSync(join(shallow.repo, ".git/shallow"), `${clean.commits.candidate}\n`);
  expectUnpublished(shallow, "usage: --repo: shallow");
});

test("published: --gh is an absolute path to a regular file that can be run", () => {
  const release = copyOf(clean);
  const plain = join(release.root, "plain");
  writeFileSync(plain, "", { mode: 0o644 });
  // Found by that name in both places a search would look in.
  const run = { cwd: release.root, path: `${release.root}:${process.env.PATH}` };
  program(join(release.root, "gh"), "exit 1");
  for (const gh of ["gh", "./gh", plain, release.repo, join(release.root, "absent"), "/dev/null"]) {
    expectUnpublished(release, "usage: --gh", { options: { gh } }, run);
  }
});

test("published: --digest-reason is one line of 1 to 1,000 printable characters, not all spaces and not none", () => {
  const given = (reason, line) =>
    expectUnpublished(clean, line, { options: { "digest-reason": reason } });
  for (const reason of [
    "a\nb",
    "a\tb",
    "a\u2028b",
    "a\u202eb",
    "a\u007f",
    "a".repeat(1001),
    " ",
    "\u00a0\u3000 ",
    "none",
  ]) {
    given(reason, "usage: --digest-reason");
  }
  for (const reason of [
    "a",
    " a ",
    "none.",
    "None",
    "a".repeat(1000),
    "Größe: 1 – 2",
    "\u{1f600}".repeat(1000),
  ]) {
    given(reason, "digest-unexplained: --digest-reason: same digest");
  }
});

test("record: --qualification-sha256 is 64 lower-case hex characters", () => {
  for (const digest of ["0".repeat(63), "0".repeat(65), "A".repeat(64), `${"0".repeat(64)}\n`]) {
    const options = recordOptions(clean, { "qualification-sha256": digest });
    checkRefusal(runTool(clean, argsOf(options, "record")), "usage: --qualification-sha256");
  }
});
