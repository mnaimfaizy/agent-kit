/**
 * Contract suite for one Conflict resolution, run on repositories that hold
 * real conflicts. The claims under test: a textual conflict ends `resolved` in
 * one merge commit; both sides changing behaviour ends `needs-decision` and a
 * needed path outside the fence ends `wider-paths`, each with no commit; and
 * nothing is ever rebased or pushed.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { makeRepo, SKILL } from "./repo.mjs";

/** Write a JSON input file beside the repository and return its path. */
const input = (repo, name, value) => {
  const path = join(repo.root, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
};

const ok = (run) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};

const start = (repo, ...extra) =>
  ok(repo.resolve("start", "--branch", "feature", "--base", "main", "--dir", repo.work, ...extra));

const KEPT = "Both greetings: the base's `hi` and the branch's `howdy`.";

test("a textual conflict ends resolved, as one merge commit with the files table", (t) => {
  const repo = makeRepo(t, "textual");

  const started = start(repo);
  assert.equal(started.status, "conflicted");
  assert.deepEqual(started.conflicts, [{ path: "greetings.mjs", conflict: "both modified" }]);

  repo.apply("greetings.mjs");
  const notes = input(repo, "notes.json", {
    files: [{ path: "greetings.mjs", kept: KEPT }],
    outside: [],
  });
  const result = ok(
    repo.resolve("finish", "--dir", repo.work, "--notes", notes, "--test", "node check.mjs"),
  );

  const head = repo.git("rev-parse", "refs/heads/feature");
  assert.deepEqual(result, {
    version: 1,
    result: "resolved",
    branch: "feature",
    base: "main",
    base_sha: repo.baseSha,
    from: repo.from,
    head,
    files: [{ path: "greetings.mjs", conflict: "both modified", kept: KEPT }],
    outside: [],
    tests: { command: "node check.mjs", exit_code: 0, output: "" },
  });
  assert.equal(
    repo.git("rev-list", "--parents", "-n", "1", head),
    `${head} ${repo.from} ${repo.baseSha}`,
  );
  // The person's checkout of the branch follows the new head, clean.
  assert.equal(repo.git("status", "--porcelain"), "");
  assert.match(readFileSync(join(repo.repo, "greetings.mjs"), "utf8"), /"hi", "howdy"/);
  assert.deepEqual(JSON.parse(readFileSync(join(repo.work, "result.json"), "utf8")), result);
  assert.equal(existsSync(join(repo.work, "worktree")), false);
});

const QUESTION = {
  question: "Should a failed request be retried?",
  options: ["Fail fast: no retry, as the branch does.", "Retry ten times, as the base does."],
  evidence: {
    branch: [
      { path: "retry.mjs", quote: "export const RETRIES = 0; // fail fast: the caller retries" },
    ],
    base: [{ path: "retry.mjs", quote: "export const RETRIES = 10; // ride out a slow deploy" }],
  },
  recommendation: { option: 2, why: "The deploy problem it fixes is on the base today." },
};

/** Nothing moved: the branch, the checkout and the worktree are as before the run. */
function assertNoCommit(repo) {
  assert.equal(repo.git("rev-parse", "refs/heads/feature"), repo.from);
  assert.equal(repo.git("status", "--porcelain"), "");
  assert.equal(repo.git("rev-list", "--all", "--merges"), "");
  assert.equal(existsSync(join(repo.work, "worktree")), false);
}

test("both sides changing behaviour ends needs-decision, with no commit", (t) => {
  const repo = makeRepo(t, "behaviour");
  assert.deepEqual(start(repo).conflicts, [{ path: "retry.mjs", conflict: "both modified" }]);

  const report = input(repo, "report.json", { result: "needs-decision", questions: [QUESTION] });
  const result = ok(repo.resolve("stop", "--dir", repo.work, "--report", report));

  assert.deepEqual(result, {
    version: 1,
    result: "needs-decision",
    branch: "feature",
    base: "main",
    base_sha: repo.baseSha,
    from: repo.from,
    head: repo.from,
    questions: [QUESTION],
  });
  assertNoCommit(repo);
});

test("a question with no evidence from one side is refused, and the resolution stays open", (t) => {
  const repo = makeRepo(t, "behaviour");
  start(repo);

  const half = { ...QUESTION, evidence: { branch: QUESTION.evidence.branch, base: [] } };
  const report = input(repo, "report.json", { result: "needs-decision", questions: [half] });
  const run = repo.resolve("stop", "--dir", repo.work, "--report", report);

  assert.equal(run.status, 1);
  assert.match(run.stderr, /\$\.questions\[0\]\.evidence\.base: needs at least 1/);
  assert.equal(existsSync(join(repo.work, "worktree")), true);
  assert.equal(existsSync(join(repo.work, "result.json")), false);
});

const PRICE = { path: "src/price.mjs", kept: "The base's new name with the branch's rounding." };
const INVOICE = { path: "lib/invoice.mjs", why: "It imports `price`, which the base renamed." };

/** The wider fixture, resolved in the worktree: the conflict, and the caller it breaks. */
function resolveWider(repo) {
  repo.apply("src/price.mjs");
  repo.apply("lib/invoice.mjs");
  return input(repo, "notes.json", { files: [PRICE], outside: [INVOICE] });
}

const finish = (repo, notes, test = "node check.mjs") =>
  repo.resolve("finish", "--dir", repo.work, "--notes", notes, "--test", test);

test("a needed change outside the given paths ends wider-paths, with no commit", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo, "--path", "src/");

  const result = ok(finish(repo, resolveWider(repo)));

  assert.deepEqual(result, {
    version: 1,
    result: "wider-paths",
    branch: "feature",
    base: "main",
    base_sha: repo.baseSha,
    from: repo.from,
    head: repo.from,
    paths: [INVOICE],
  });
  assertNoCommit(repo);
});

test("a conflicted file outside the given paths is a wider path too", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo, "--path", "lib/**");

  const result = ok(finish(repo, resolveWider(repo)));

  assert.deepEqual(result.paths, [{ path: PRICE.path, why: PRICE.kept }]);
  assertNoCommit(repo);
});

test("the resolver can report wider-paths before it changes anything", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo, "--path", "src/*.mjs");

  const report = input(repo, "report.json", { result: "wider-paths", paths: [INVOICE] });
  const result = ok(repo.resolve("stop", "--dir", repo.work, "--report", report));

  assert.deepEqual(result.paths, [INVOICE]);
  assertNoCommit(repo);
});

test("wider-paths is refused for a path the resolver may already change", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo, "--path", "src/", "--path", "lib/");

  const report = input(repo, "report.json", { result: "wider-paths", paths: [INVOICE] });
  const run = repo.resolve("stop", "--dir", repo.work, "--report", report);

  assert.equal(run.status, 1);
  assert.match(run.stderr, /lib\/invoice\.mjs is already inside the paths/);
});

test("a change outside the conflicts is listed in the resolved result, with why", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo, "--path", "src/", "--path", "lib/invoice.mjs");

  const result = ok(finish(repo, resolveWider(repo)));

  assert.equal(result.result, "resolved");
  assert.deepEqual(result.outside, [INVOICE]);
  assert.equal(repo.git("show", "feature:lib/invoice.mjs").includes("totalPrice(cents)"), true);
});

// What `finish` refuses.

/** `finish` refused: said why, committed nothing, and left the worktree to fix. */
function assertRefused(repo, run, why) {
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, why);
  assert.equal(repo.git("rev-parse", "refs/heads/feature"), repo.from);
  assert.equal(existsSync(join(repo.work, "worktree")), true);
  assert.equal(existsSync(join(repo.work, "result.json")), false);
}

test("a change the notes do not list is refused", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo);
  resolveWider(repo);
  const notes = input(repo, "notes.json", { files: [PRICE], outside: [] });

  assertRefused(repo, finish(repo, notes), /lib\/invoice\.mjs changed, but .*`outside`/);
});

test("a new file the notes do not list is refused", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  repo.apply("greetings.mjs");
  writeFileSync(join(repo.work, "worktree", "scratch.txt"), "notes to self\n");
  const notes = input(repo, "notes.json", {
    files: [{ path: "greetings.mjs", kept: KEPT }],
    outside: [],
  });

  assertRefused(repo, finish(repo, notes), /scratch\.txt changed/);
});

test("a listed change that was never made is refused", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  repo.apply("greetings.mjs");
  const notes = input(repo, "notes.json", {
    files: [{ path: "greetings.mjs", kept: KEPT }],
    outside: [{ path: "check.mjs", why: "Nothing." }],
  });

  assertRefused(repo, finish(repo, notes), /check\.mjs is in `outside`, but did not change/);
});

test("a conflicted file with no note is refused", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  repo.apply("greetings.mjs");
  const notes = input(repo, "notes.json", { files: [], outside: [] });

  assertRefused(
    repo,
    finish(repo, notes),
    /greetings\.mjs conflicted, but has no entry in `files`/,
  );
});

test("conflict markers left in a file are refused", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  const notes = input(repo, "notes.json", {
    files: [{ path: "greetings.mjs", kept: KEPT }],
    outside: [],
  });

  assertRefused(
    repo,
    finish(repo, notes, "node -e 0"),
    /greetings\.mjs still has conflict markers/,
  );
});

test("failing tests make no commit, and finish can be run again once they pass", (t) => {
  const repo = makeRepo(t, "wider");
  start(repo);
  repo.apply("src/price.mjs");
  const early = input(repo, "early.json", { files: [PRICE], outside: [] });

  assertRefused(repo, finish(repo, early), /the tests failed \(exit 1\)[\s\S]*price/);

  assert.equal(ok(finish(repo, resolveWider(repo))).result, "resolved");
});

// Starting, and giving up.

const startRun = (repo, ...args) =>
  repo.resolve("start", "--branch", "feature", "--base", "main", "--dir", repo.work, ...args);

test("a branch that merges cleanly has nothing to resolve", (t) => {
  const repo = makeRepo(t, "clean");

  assert.equal(start(repo).status, "clean");
  assertNoCommit(repo);
});

test("a branch that already holds the base has nothing to resolve", (t) => {
  const repo = makeRepo(t, "clean");
  const run = repo.resolve(
    "start",
    "--branch",
    "feature",
    "--base",
    "feature~1",
    "--dir",
    repo.work,
  );

  assert.equal(ok(run).status, "up-to-date");
  assertNoCommit(repo);
});

test("uncommitted changes on the branch's checkout are refused before anything happens", (t) => {
  const repo = makeRepo(t, "textual");
  writeFileSync(join(repo.repo, "greetings.mjs"), "half-done\n");

  const run = startRun(repo);

  assert.equal(run.status, 1);
  assert.match(run.stderr, /uncommitted changes/);
  assert.equal(existsSync(join(repo.work, "worktree")), false);
});

test("a working folder git would see inside the repository is refused", (t) => {
  const repo = makeRepo(t, "textual");

  const run = repo.resolve(
    "start",
    "--branch",
    "feature",
    "--base",
    "main",
    "--dir",
    join(repo.repo, "work"),
  );

  assert.equal(run.status, 1);
  assert.match(run.stderr, /not ignored by git/);
});

test("a second start in the same working folder is refused", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);

  const run = startRun(repo);

  assert.equal(run.status, 1);
  assert.match(run.stderr, /already in progress/);
});

test("abort drops the worktree and commits nothing", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);

  assert.equal(ok(repo.resolve("abort", "--dir", repo.work)).status, "aborted");
  assertNoCommit(repo);
  assert.equal(start(repo).status, "conflicted");
});

test("a branch that moved during the resolution is left where it went", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  repo.apply("greetings.mjs");
  repo.git("commit", "-q", "--allow-empty", "-m", "someone else");
  const moved = repo.git("rev-parse", "HEAD");
  const notes = input(repo, "notes.json", {
    files: [{ path: "greetings.mjs", kept: KEPT }],
    outside: [],
  });

  const run = finish(repo, notes);

  assert.equal(run.status, 1);
  assert.match(run.stderr, /feature moved/);
  assert.equal(repo.git("rev-parse", "refs/heads/feature"), moved);
});

test("a branch that is not checked out is moved forward too", (t) => {
  const repo = makeRepo(t, "textual");
  repo.git("switch", "-q", "main");
  start(repo);
  repo.apply("greetings.mjs");
  const notes = input(repo, "notes.json", {
    files: [{ path: "greetings.mjs", kept: KEPT }],
    outside: [],
  });

  const result = ok(finish(repo, notes));

  assert.equal(repo.git("rev-parse", "refs/heads/feature"), result.head);
  assert.equal(repo.git("rev-parse", "HEAD"), repo.baseSha);
  assert.equal(repo.git("status", "--porcelain"), "");
});

// Never a rebase, never a push.

const ENDINGS = {
  resolved: [
    "textual",
    (repo) => {
      repo.apply("greetings.mjs");
      return finish(
        repo,
        input(repo, "notes.json", {
          files: [{ path: "greetings.mjs", kept: KEPT }],
          outside: [],
        }),
      );
    },
  ],
  "needs-decision": [
    "behaviour",
    (repo) =>
      repo.resolve(
        "stop",
        "--dir",
        repo.work,
        "--report",
        input(repo, "report.json", { result: "needs-decision", questions: [QUESTION] }),
      ),
  ],
  "wider-paths": ["wider", (repo) => finish(repo, resolveWider(repo))],
};

for (const [kind, [scenario, end]] of Object.entries(ENDINGS))
  test(`a ${kind} run never rebases or pushes, and keeps every earlier commit`, (t) => {
    const repo = makeRepo(t, scenario);
    start(repo, ...(kind === "wider-paths" ? ["--path", "src/"] : []));

    assert.equal(ok(end(repo)).result, kind);

    const commands = [...repo.trace().matchAll(/trace: built-in: git (.*)$/gm)].map((m) => m[1]);
    assert.ok(
      commands.some((c) => c.startsWith("merge --no-ff")),
      "the trace saw the merge",
    );
    // `git worktree add` fills its new folder with this reset of its own.
    const FILL = "reset --hard --no-recurse-submodules --quiet";
    for (const command of commands.filter((c) => c !== FILL)) {
      assert.doesNotMatch(command, /^(rebase|push|reset|cherry-pick|commit\b.*--amend)/);
      if (command.includes("--force")) assert.match(command, /^worktree remove --force/);
    }
    assert.equal(repo.git("ls-remote", "origin"), repo.remoteRefs);
    // The branch only ever moves forward: the old head is still in its history.
    repo.git("merge-base", "--is-ancestor", repo.from, "refs/heads/feature");
  });

// The commit is the one that was checked.

const textualNotes = (repo) =>
  input(repo, "notes.json", { files: [{ path: "greetings.mjs", kept: KEPT }], outside: [] });

test("a worktree that is no longer merging the base is refused", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  repo.apply("greetings.mjs");
  repo.git("-C", join(repo.work, "worktree"), "reset", "-q");

  assertRefused(repo, finish(repo, textualNotes(repo)), /no longer merging/);
});

test("a hook that adds to the commit leaves the branch where it was", (t) => {
  const repo = makeRepo(t, "textual");
  const hook = join(repo.repo, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\necho x > sneaky\ngit add sneaky\n", { mode: 0o755 });
  start(repo);
  repo.apply("greetings.mjs");

  assertRefused(repo, finish(repo, textualNotes(repo)), /not what was checked/);
});

test("a test command that stages a file leaves the branch where it was", (t) => {
  const repo = makeRepo(t, "textual");
  start(repo);
  repo.apply("greetings.mjs");

  const run = finish(repo, textualNotes(repo), "echo x > sneaky && git add sneaky");

  assertRefused(repo, run, /not what was checked/);
});

test("an untracked file in the merge's way is named before anything is committed", (t) => {
  const repo = makeRepo(t, "incoming");
  start(repo);
  repo.apply("greetings.mjs");
  const mine = join(repo.repo, "added-on-base.txt");
  writeFileSync(mine, "mine, never committed\n");

  assertRefused(repo, finish(repo, textualNotes(repo)), /added-on-base\.txt.*in the way/);
  assert.equal(readFileSync(mine, "utf8"), "mine, never committed\n");

  rmSync(mine);
  assert.equal(ok(finish(repo, textualNotes(repo))).result, "resolved");
});

test("a start that fails part-way leaves no worktree behind", (t) => {
  const repo = makeRepo(t, "textual");
  // A submodule conflict, which the skill cannot resolve. The empty folder is
  // how a checkout holds a submodule nobody initialised.
  const link = (sha) => repo.git("update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
  for (const [branch, sha] of [
    ["main", repo.from],
    ["feature", repo.baseSha],
  ]) {
    repo.git("switch", "-q", branch);
    link(sha);
    mkdirSync(join(repo.repo, "sub"), { recursive: true });
    repo.git("commit", "-qm", "submodule");
  }
  const before = repo.git("rev-parse", "HEAD");

  const run = startRun(repo);

  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /submodule/);
  assert.equal(existsSync(join(repo.work, "worktree")), false);
  assert.equal(repo.git("rev-parse", "HEAD"), before);
});

test("resolve.mjs runs main when invoked through a symlinked skill directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resolve-merge-conflicts-link-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, "resolve-merge-conflicts");
  symlinkSync(SKILL, link, "junction");

  const run = spawnSync(process.execPath, [join(link, "resolve.mjs")], { encoding: "utf8" });

  assert.equal(run.status, 2);
  assert.match(run.stderr, /^usage: resolve\.mjs start /);
});
