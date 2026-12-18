import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SHA, git, jobs, makeWorld, pull, run } from "./repo.mjs";

const posix = { skip: process.platform === "win32" && "the fake gh is a shell script" };
const RUNS = `/repos/octo/app/actions/runs?head_sha=${SHA}&per_page=100`;
const JOBS = "/repos/octo/app/actions/runs/1/attempts/1/jobs?per_page=100";
const OPEN = "/repos/octo/app/pulls?state=open&head=octo%3Afeature&per_page=100";

function failingRun(world) {
  world.answer(RUNS, { total_count: 1, workflow_runs: [run(1, "CI", "failure")] });
  world.answer(
    JOBS,
    jobs(
      [
        "Tests",
        "failure",
        [
          ["Run tests", "failure"],
          ["Set up", "success"],
        ],
      ],
      ["Lint", "success"],
    ),
  );
}

test("no pull request: diagnoses the branch's head commit and says so", posix, (t) => {
  const world = makeWorld(t);
  const head = git(world.repo, "rev-parse", "HEAD");
  world.answer(OPEN, []);
  world.answer(`/repos/octo/app/actions/runs?head_sha=${head}&per_page=100`, {
    total_count: 1,
    workflow_runs: [run(1, "CI", "failure", { head_sha: head })],
  });
  world.answer(JOBS, jobs(["Tests", "failure"]));
  const { json } = world.run(["collect", "--dir", world.dir]);
  assert.equal(json.status, "resolved");
  assert.equal(json.evidence.subject.kind, "branch");
  assert.equal(json.evidence.head, head);
  assert.deepEqual(
    json.evidence.unavailable.map((u) => u.kind),
    ["logs-not-read", "other-ci-not-read", "no-pull-request"],
  );
});

test("no pull request and no runs is reported as a gap, not a pass", posix, (t) => {
  const world = makeWorld(t);
  const head = git(world.repo, "rev-parse", "HEAD");
  world.answer(OPEN, []);
  world.answer(`/repos/octo/app/actions/runs?head_sha=${head}&per_page=100`, {
    total_count: 0,
    workflow_runs: [],
  });
  const { json } = world.run(["collect", "--dir", world.dir]);
  assert.deepEqual(json.evidence.failed, []);
  assert.ok(json.evidence.unavailable.some((u) => u.kind === "no-runs"));
});

test("a GitHub request that fails is a refusal, never an empty result", posix, (t) => {
  const world = makeWorld(t);
  world.answer(OPEN, []);
  const result = world.run(["collect", "--dir", world.dir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GET .* failed/);
});

test("the current branch's one open pull request is the target", posix, (t) => {
  const world = makeWorld(t);
  world.answer(OPEN, [pull(7), pull(8, { ref: "other" })]);
  failingRun(world);
  const { json } = world.run(["collect", "--dir", world.dir]);
  assert.equal(json.evidence.subject.number, 7);
  assert.deepEqual(json.evidence.failed, ["CI / Tests"]);
  assert.deepEqual(json.evidence.checks[0].failedSteps, ["Run tests"]);
});

test(
  "two open pull requests on one branch name are ambiguous and nothing is collected",
  posix,
  (t) => {
    const world = makeWorld(t);
    world.answer(OPEN, [pull(7), { ...pull(9), base: { ref: "release" } }]);
    const { json } = world.run(["collect", "--dir", world.dir]);
    assert.equal(json.status, "ambiguous");
    assert.deepEqual(
      json.candidates.map((c) => c.number),
      [7, 9],
    );
    assert.equal(world.calls().length, 1, "no run or job was read");
    assert.equal(existsSync(join(world.dir, "evidence.json")), false);
  },
);

test("an explicit run URL needs no pull request and no matching branch", posix, (t) => {
  const world = makeWorld(t);
  world.answer(
    "/repos/octo/app/actions/runs/1",
    run(1, "CI", "failure", { head_branch: "elsewhere" }),
  );
  world.answer(JOBS, jobs(["Tests", "failure"]));
  const { json } = world.run([
    "collect",
    "--dir",
    world.dir,
    "--target",
    "https://github.com/octo/app/actions/runs/1/job/5",
  ]);
  assert.equal(json.evidence.subject.kind, "run");
  assert.equal(json.evidence.subject.branch, "elsewhere");
  assert.ok(json.evidence.unavailable.some((u) => u.kind === "no-pull-request"));
  assert.ok(!world.calls().some((c) => c.includes("/pulls")));
});

test("a run URL for another repository is read there, not from origin", posix, (t) => {
  const world = makeWorld(t);
  world.answer("/repos/other/lib/actions/runs/5", run(5, "CI", "failure"));
  world.answer(
    "/repos/other/lib/actions/runs/5/attempts/1/jobs?per_page=100",
    jobs(["Tests", "failure"]),
  );
  const { json } = world.run([
    "collect",
    "--dir",
    world.dir,
    "--target",
    "https://github.com/other/lib/actions/runs/5",
  ]);
  assert.equal(json.evidence.repository, "other/lib");
});

test("a fork's pull request is marked, and its logs are named as never read", posix, (t) => {
  const world = makeWorld(t);
  world.answer("/repos/octo/app/pulls/12", pull(12, { repo: "mallory/app" }));
  failingRun(world);
  const { json } = world.run(["collect", "--dir", world.dir, "--target", "12"]);
  assert.equal(json.evidence.subject.fork, true);
  assert.ok(json.evidence.unavailable.some((u) => u.kind === "fork"));
});

test("a pull request whose head repository was deleted counts as a fork", posix, (t) => {
  const world = makeWorld(t);
  const gone = pull(12);
  gone.head.repo = null;
  world.answer("/repos/octo/app/pulls/12", gone);
  failingRun(world);
  assert.equal(
    world.run(["collect", "--dir", world.dir, "--target", "12"]).json.evidence.subject.fork,
    true,
  );
});

test("a truncated run list is a gap", posix, (t) => {
  const world = makeWorld(t);
  world.answer("/repos/octo/app/pulls/12", pull(12));
  world.answer(RUNS, { total_count: 150, workflow_runs: [run(1, "CI", "failure")] });
  world.answer(JOBS, jobs(["Tests", "failure"]));
  const { json } = world.run(["collect", "--dir", world.dir, "--target", "octo/app#12"]);
  assert.ok(json.evidence.unavailable.some((u) => u.kind === "truncated"));
});

test(
  "a detached head with no target, and a checkout with no GitHub origin, stop with a reason",
  posix,
  (t) => {
    const detached = makeWorld(t);
    detached.answer(OPEN, []);
    git(detached.repo, "checkout", "-q", "--detach");
    assert.equal(detached.run(["collect", "--dir", detached.dir]).json.status, "no-branch");
    const bare = makeWorld(t, { remote: "" });
    assert.equal(bare.run(["collect", "--dir", bare.dir]).json.status, "no-repository");
  },
);

test("targets that are not a number, pull request URL or run URL are refused", posix, (t) => {
  const world = makeWorld(t);
  for (const target of [
    "0",
    "-1",
    "abc",
    "https://evil.example/octo/app/pull/1",
    "octo/app#x",
    "https://github.com/a/b/actions/runs/1;id",
  ]) {
    const result = world.run(["collect", "--dir", world.dir, "--target", target]);
    assert.equal(result.status, 1, target);
  }
  assert.equal(world.calls().length, 0);
});

test("a fork's pull request with the local branch's name is never the target", posix, (t) => {
  const world = makeWorld(t);
  const head = git(world.repo, "rev-parse", "HEAD");
  world.answer(OPEN, [pull(9, { repo: "mallory/app" })]);
  world.answer(`/repos/octo/app/actions/runs?head_sha=${head}&per_page=100`, {
    total_count: 0,
    workflow_runs: [],
  });
  const { json } = world.run(["collect", "--dir", world.dir]);
  assert.equal(json.evidence.subject.kind, "branch");
  assert.equal(json.evidence.head, head);
});

test("a run that fails before any job starts is itself a failing check", posix, (t) => {
  const world = makeWorld(t);
  world.answer("/repos/octo/app/pulls/12", pull(12));
  world.answer(RUNS, { total_count: 1, workflow_runs: [run(1, "CI", "startup_failure")] });
  world.answer(JOBS, jobs());
  const { json } = world.run(["collect", "--dir", world.dir, "--target", "12"]);
  assert.deepEqual(json.evidence.failed, ["CI"]);
});

test("a run whose job failed is not counted twice", posix, (t) => {
  const world = makeWorld(t);
  world.answer("/repos/octo/app/pulls/12", pull(12));
  failingRun(world);
  assert.deepEqual(
    world.run(["collect", "--dir", world.dir, "--target", "12"]).json.evidence.failed,
    ["CI / Tests"],
  );
});

test("the evidence always says only GitHub Actions was read", posix, (t) => {
  const world = makeWorld(t);
  world.answer("/repos/octo/app/pulls/12", pull(12));
  failingRun(world);
  const { json } = world.run(["collect", "--dir", world.dir, "--target", "12"]);
  assert.ok(json.evidence.unavailable.some((u) => u.kind === "other-ci-not-read"));
});
