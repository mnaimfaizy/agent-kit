import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { SHA, git, jobs, makeWorld, pull, run } from "./repo.mjs";

const posix = { skip: process.platform === "win32" && "the fake gh is a shell script" };

function collected(t) {
  const world = makeWorld(t);
  world.answer("/repos/octo/app/pulls/3", pull(3));
  world.answer(`/repos/octo/app/actions/runs?head_sha=${SHA}&per_page=100`, {
    total_count: 1,
    workflow_runs: [run(1, "CI", "failure")],
  });
  world.answer(
    "/repos/octo/app/actions/runs/1/attempts/1/jobs?per_page=100",
    jobs(["Tests", "failure"]),
  );
  return world;
}

test("a diagnosis changes nothing in the repository and starts no model", posix, (t) => {
  const world = collected(t);
  const before = git(world.repo, "rev-parse", "HEAD");
  assert.equal(world.run(["collect", "--dir", world.dir, "--target", "3"]).json.status, "resolved");
  assert.equal(git(world.repo, "status", "--porcelain"), "");
  assert.equal(git(world.repo, "rev-parse", "HEAD"), before);
  assert.deepEqual(readdirSync(world.repo).sort(), [".git", "README.md"]);
  assert.deepEqual(readdirSync(world.dir), ["evidence.json"]);
  const calls = world.calls();
  assert.ok(calls.length > 0);
  for (const call of calls)
    assert.match(call, /^api \/repos\/octo\/app\/(pulls|actions\/runs)/, call);
});

test("it works in a bare repository with no Factory and no Kit files", posix, (t) => {
  const world = collected(t);
  assert.deepEqual(readdirSync(world.repo).sort(), [".git", "README.md"]);
  assert.equal(world.run(["collect", "--dir", world.dir, "--target", "3"]).status, 0);
});
