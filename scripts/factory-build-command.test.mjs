// The build Stage's trusted commands (#506), over a fake tracker and a real
// git: build-plan reads the latest plan, build-check refuses a diff outside its
// Allowed paths as one failed Attempt or turns a wider-paths result into a
// Decision Request, build-finish records a Stage that ended with nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  bundleChangedPaths,
  runBuildCheck,
  runBuildFinish,
  runBuildPlan,
} from "../cli/src/factory/build/command.mjs";
import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";

const BOT = "github-actions[bot]";
const HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**", "README.md"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "The page exists", check: "manual", how: "Open it." }],
};
const planComment = (n = 1, header = HEADER) => ({
  id: 100 + n,
  author: BOT,
  body: renderPlanComment({ n, claim: "c1", header, prose: "## Plan\n\nDo it." }),
});

function fakeTracker(comments) {
  const posted = [];
  return {
    posted,
    readComments: () => structuredClone(comments),
    postComment(issue, body) {
      posted.push({ issue, body });
      comments.push({ id: 900 + posted.length, author: BOT, body });
      return { id: 900 + posted.length, url: "https://example.test/c" };
    },
  };
}

const sh = (cwd) => (args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

/** A repository with a base commit, and a bundle of one commit that adds `files`. */
function repoWith(files) {
  const dir = mkdtempSync(join(tmpdir(), "factory-build-"));
  const git = sh(dir);
  const run = (...args) => {
    const r = git(args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.test");
  run("config", "user.name", "t");
  run("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "base.txt"), "base\n");
  run("add", ".");
  run("commit", "-q", "-m", "base");
  const base = run("rev-parse", "HEAD");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  run("add", "-A");
  run("commit", "-q", "-m", "build", "--allow-empty");
  const bundle = join(dir, "branch.bundle");
  run("bundle", "create", "-q", bundle, `^${base}`, "HEAD");
  // The check runs in a checkout that has the base and not the build.
  const work = mkdtempSync(join(tmpdir(), "factory-build-work-"));
  spawnSync("git", ["clone", "-q", dir, work]);
  spawnSync("git", ["-C", work, "reset", "-q", "--hard", base]);
  return { dir, work, base, bundle };
}

function check({ comments, files, result, bundleOverride }) {
  const repo = repoWith(files);
  const tracker = fakeTracker(comments);
  const resultFile = join(repo.dir, "implement.json");
  writeFileSync(resultFile, JSON.stringify(result ?? { title: "Add the page", body: "Done." }));
  const outputs = [];
  const errs = [];
  const code = runBuildCheck({
    gh: () => assert.fail("no gh"),
    git: sh(repo.work),
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      "--issue",
      "7",
      "--claim",
      "b7",
      "--attempt",
      "1",
      "--bundle",
      bundleOverride ?? repo.bundle,
      "--result",
      resultFile,
      "--base-sha",
      repo.base,
    ],
    readFile: (p) => {
      try {
        return readFileSync(p);
      } catch {
        return null;
      }
    },
    appendOutput: (line) => outputs.push(line),
    out: () => {},
    err: (line) => errs.push(line),
    tracker,
  });
  return { code, outputs, errs, tracker };
}

test("a diff inside the Allowed paths is ok, with the bundle's digest", () => {
  const r = check({ comments: [planComment()], files: { "docs/a.md": "a\n", "README.md": "r\n" } });
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.ok(r.outputs.includes("ending=ok"));
  assert.ok(r.outputs.some((l) => /^bundle_sha256=[0-9a-f]{64}$/.test(l)));
  assert.deepEqual(r.tracker.posted, []);
});

test("a diff outside the Allowed paths is one failed Attempt: a note, ending=failed, exit 1", () => {
  const r = check({ comments: [planComment()], files: { "docs/a.md": "a\n", "cli/x.mjs": "x\n" } });
  assert.equal(r.code, 1);
  assert.ok(r.outputs.includes("ending=failed"));
  assert.equal(
    r.outputs.some((l) => l.startsWith("bundle_sha256")),
    false,
  );
  assert.equal(r.tracker.posted.length, 1);
  assert.match(r.tracker.posted[0].body, /^<!-- factory:build-failed claim=b7 -->/);
  assert.match(r.tracker.posted[0].body, /1 path\(s\) outside the plan's Allowed paths/);
  assert.match(r.tracker.posted[0].body, /cli\/x\.mjs/);
  assert.doesNotMatch(r.tracker.posted[0].body, /docs\/a\.md/);
});

test("the latest plan's Allowed paths decide, not an earlier plan's", () => {
  const later = { ...HEADER, allowed_paths: ["cli/**"] };
  const r = check({
    comments: [planComment(1), planComment(2, later)],
    files: { "docs/a.md": "a\n" },
  });
  assert.equal(r.code, 1);
  assert.match(r.tracker.posted[0].body, /docs\/a\.md/);
});

test("a plan written by someone else is no plan", () => {
  const forged = { ...planComment(), author: "mallory" };
  const r = check({ comments: [forged], files: { "docs/a.md": "a\n" } });
  assert.equal(r.code, 1);
  assert.match(r.tracker.posted[0].body, /no valid plan/);
});

test("a build that changes no file is a failed Attempt", () => {
  const r = check({ comments: [planComment()], files: {} });
  assert.equal(r.code, 1);
  assert.match(r.tracker.posted[0].body, /changed no file/);
});

test("a bundle that is not a bundle is a failed Attempt that quotes no git output", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-build-junk-"));
  const junk = join(dir, "junk.bundle");
  writeFileSync(junk, "not a bundle");
  const r = check({
    comments: [planComment()],
    files: { "docs/a.md": "a\n" },
    bundleOverride: junk,
  });
  assert.equal(r.code, 1);
  assert.match(r.tracker.posted[0].body, /could not be read as git objects/);
});

test("a missing or malformed result is a failed Attempt", () => {
  const r = check({
    comments: [planComment()],
    files: { "docs/a.md": "a\n" },
    result: { title: 1 },
  });
  assert.equal(r.code, 1);
  assert.match(r.tracker.posted[0].body, /result is missing or not a title and a body/);
});

test("a wider-paths result posts one Decision Request, pushes nothing and is not a failure", () => {
  const result = {
    title: "wider-paths: the schema lives elsewhere",
    body: 'Why.\n\n```agent-kit-wider-paths\n{"paths":["cli/src/schema/**"],"reason":"The check is there."}\n```\n',
  };
  const comments = [planComment()];
  const r = check({ comments, files: {}, result });
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.ok(r.outputs.includes("ending=wider-paths"));
  assert.equal(r.tracker.posted.length, 1);
  assert.match(
    r.tracker.posted[0].body,
    /^<!-- factory:decision-request kind=wider-paths claim=b7 -->/,
  );
  assert.match(r.tracker.posted[0].body, /cli\/src\/schema\/\*\*/);
  assert.match(r.tracker.posted[0].body, /docs\/\*\*/);
  // Run again for the same Claim: the request is not posted twice.
  const again = check({ comments: r.tracker.readComments(), files: {}, result });
  assert.equal(again.code, 0);
});

test("a wider-paths result that cannot be read is a failed Attempt, not a request", () => {
  const r = check({
    comments: [planComment()],
    files: {},
    result: { title: "wider-paths: x", body: "no block" },
  });
  assert.equal(r.code, 1);
  assert.match(r.tracker.posted[0].body, /exactly one agent-kit-wider-paths block/);
});

test("the paths of a bundle are the paths every commit of it changes", () => {
  const repo = repoWith({ "a.md": "a\n" });
  const found = bundleChangedPaths({ git: sh(repo.work), bundle: repo.bundle, baseSha: repo.base });
  assert.deepEqual(found, { paths: ["a.md"], commits: 1 });
});

test("build-check is a usage error without its options", () => {
  const errs = [];
  const code = runBuildCheck({
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7"],
    err: (l) => errs.push(l),
    tracker: fakeTracker([]),
  });
  assert.equal(code, 2);
  assert.match(errs[0], /--claim is missing/);
});

test("build-plan writes the latest plan and its Allowed paths", () => {
  const files = {};
  const code = runBuildPlan({
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7", "--plan-out", "plan.md", "--paths-out", "paths.txt"],
    writeFile: (p, t) => (files[p] = t),
    out: () => {},
    err: (l) => assert.fail(l),
    tracker: fakeTracker([
      planComment(1),
      planComment(2, { ...HEADER, allowed_paths: ["cli/**"] }),
    ]),
  });
  assert.equal(code, 0);
  assert.equal(files["paths.txt"], "cli/**\n");
  assert.match(files["plan.md"], /^<!-- agent-kit-plan plan=2 claim=c1 -->/);
});

test("build-plan with no valid plan exits 1", () => {
  const code = runBuildPlan({
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7", "--plan-out", "p", "--paths-out", "q"],
    writeFile: () => assert.fail("nothing is written"),
    out: () => {},
    err: () => {},
    tracker: fakeTracker([]),
  });
  assert.equal(code, 1);
});

const finish = (extra, comments = []) => {
  const tracker = fakeTracker(comments);
  const code = runBuildFinish({
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7", "--claim", "b7", "--attempt", "2", ...extra],
    out: () => {},
    err: (l) => assert.fail(l),
    tracker,
  });
  return { code, tracker };
};

test("build-finish leaves nothing after a Stage that ended in a pull request", () => {
  const r = finish(["--launch", "success", "--check", "ok", "--publish", "success"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.tracker.posted, []);
});

test("build-finish records one failed Attempt for a Stage that left nothing", () => {
  const r = finish(["--launch", "failure", "--check", "", "--publish", "skipped"]);
  assert.equal(r.tracker.posted.length, 1);
  assert.match(r.tracker.posted[0].body, /^<!-- factory:build-failed claim=b7 -->/);
  assert.match(r.tracker.posted[0].body, /attempt 2/);
});

test("build-finish does not add a note to a Stage that already left one or asked for wider paths", () => {
  const note = {
    id: 5,
    author: BOT,
    body: "<!-- factory:build-failed claim=b7 -->\nx",
  };
  assert.deepEqual(
    finish(["--launch", "success", "--check", "failed", "--publish", "skipped"], [note]).tracker
      .posted,
    [],
  );
  const request = {
    id: 6,
    author: BOT,
    body: "<!-- factory:decision-request kind=wider-paths claim=b7 -->\nx",
  };
  assert.deepEqual(
    finish(["--launch", "success", "--check", "wider-paths", "--publish", "skipped"], [request])
      .tracker.posted,
    [],
  );
});

test("build-finish records a push or pull-request failure after a good check", () => {
  const r = finish(["--launch", "success", "--check", "ok", "--publish", "failure"]);
  assert.equal(r.tracker.posted.length, 1);
  assert.match(r.tracker.posted[0].body, /push or the pull request failed/);
});
