/**
 * `relay.mjs` on the jobs the GitLab tracker file's `pull-checks` operation saves: each of the five
 * answers, and each fact about GitLab's pipelines the relay depends on.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RELAY = fileURLToPath(new URL("../../../skills/orchestrate/relay.mjs", import.meta.url));
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
};
const git = (cwd, ...args) => {
  const run = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};

const LINK = "https://gitlab.example.test/group/app/-/jobs/";
let nextId = 1000;
/** One saved job: a line of what `pull-checks` writes. */
const job = (name, status, extra = {}) => {
  const id = extra.id ?? nextId++;
  return {
    id,
    name,
    status,
    web_url: `${LINK}${id}`,
    allow_failure: false,
    pipeline_id: 50,
    source: "push",
    ...extra,
  };
};
const lines = (jobs) => jobs.map((j) => JSON.stringify(j)).join("\n");

function world(t) {
  const root = mkdtempSync(join(tmpdir(), "relay-gl-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "delegation");
  writeFileSync(join(repo, "a.txt"), "1\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "first");
  const head = git(repo, "rev-parse", "HEAD");
  return {
    head,
    repo,
    check(headJobs, baseJobs = [job("other", "success")], flags = {}) {
      const headFile = join(root, "head-runs.json");
      const baseFile = join(root, "base-runs.json");
      writeFileSync(headFile, typeof headJobs === "string" ? headJobs : lines(headJobs));
      writeFileSync(baseFile, typeof baseJobs === "string" ? baseJobs : lines(baseJobs));
      const input = {
        pr: "7",
        "failing-head": head,
        "pr-head": head,
        branch: "delegation",
        state: "reported",
        ...flags,
      };
      const args = ["check", "--repo", repo, "--head-runs", headFile, "--base-runs", baseFile];
      for (const [flag, value] of Object.entries(input)) args.push(`--${flag}`, value);
      const run = spawnSync(process.execPath, [RELAY, ...args], { env: GIT_ENV, encoding: "utf8" });
      return { status: run.status, json: JSON.parse(run.stdout) };
    },
  };
}

test("a failed job on the current head is relayed with its name and link only", (t) => {
  const w = world(t);
  const failed = job("rspec", "failed");
  const result = w.check([failed, job("lint", "success")], [job("rspec", "success")]);
  assert.equal(result.status, 0);
  assert.equal(result.json.answer, "relay");
  assert.ok(result.json.message.includes(`- \`rspec\`: ${failed.web_url}`));
  assert.ok(!result.json.message.includes("lint"));
  assert.doesNotMatch(result.json.message, /gh /);
});

test("the other four answers are the same as for GitHub", (t) => {
  const w = world(t);
  const failed = [job("rspec", "failed")];
  const moved = w.check(failed, undefined, { "pr-head": "a".repeat(40) });
  assert.equal(moved.json.answer, "void-moved");
  const held = w.check(failed, undefined, { state: "crashed" });
  assert.equal(held.json.answer, "hold");
  const red = w.check(failed, [job("rspec", "failed")]);
  assert.equal(red.json.answer, "report");
  assert.match(red.json.reasons[0], /not green on the base branch either/);
  const refused = w.check("{", undefined);
  assert.equal(refused.status, 1);
  assert.equal(refused.json.answer, "refused");
});

test("a head with no pipeline is refused, never read as green", (t) => {
  const w = world(t);
  const result = w.check("", [job("rspec", "success")]);
  assert.equal(result.status, 1);
  assert.equal(result.json.answer, "refused");
});

test("a base tip with no pipeline relays the failure as unconfirmed", (t) => {
  const w = world(t);
  const result = w.check([job("rspec", "failed")], "");
  assert.equal(result.json.answer, "relay");
  assert.match(result.json.reasons.join("\n"), /relayed unconfirmed/);
});

test("a pipeline still running keeps the answer off a green read", (t) => {
  const w = world(t);
  for (const status of ["created", "pending", "running", "scheduled", "waiting_for_resource"]) {
    const result = w.check([job("build", "success"), job("rspec", status)]);
    assert.equal(result.json.answer, "report", status);
    assert.match(result.json.reasons.join("\n"), /still running/, status);
  }
});

test("a manual job nobody started did not fail", (t) => {
  const w = world(t);
  const result = w.check([job("build", "success"), job("deploy", "manual")]);
  assert.equal(result.json.answer, "report");
  assert.deepEqual(result.json.reasons, ["no check failed on this head: nothing to relay"]);
});

test("a failed job allowed to fail does not fail the pipeline", (t) => {
  const w = world(t);
  const result = w.check([
    job("build", "success"),
    job("flaky", "failed", { allow_failure: true }),
  ]);
  assert.equal(result.json.answer, "report");
  assert.deepEqual(result.json.reasons, ["no check failed on this head: nothing to relay"]);
});

test("a canceled job is not a failure of the code", (t) => {
  const w = world(t);
  const result = w.check([job("rspec", "canceled")]);
  assert.equal(result.json.answer, "report");
  assert.match(result.json.reasons[0], /cancelled, not a failure of the code/);
});

test("after a retry the newest job of a name decides, whichever line comes first", (t) => {
  const w = world(t);
  const old = job("rspec", "failed", { id: 5 });
  const retry = job("rspec", "success", { id: 9 });
  assert.equal(w.check([old, retry]).json.answer, "report");
  assert.equal(w.check([retry, old]).json.answer, "report");
  const retryFailed = job("rspec", "failed", { id: 11 });
  const red = w.check([job("rspec", "success", { id: 9 }), retryFailed], [job("rspec", "success")]);
  assert.equal(red.json.answer, "relay");
  assert.ok(red.json.message.includes(retryFailed.web_url));
});

test("a job of a child pipeline, saved under its bridge's name, is judged like any other", (t) => {
  const w = world(t);
  const child = job("child / unit", "failed");
  const result = w.check([job("child", "success"), child]);
  assert.equal(result.json.answer, "relay");
  assert.ok(result.json.message.includes(`- \`child / unit\`: ${child.web_url}`));
});

test("a branch pipeline and a merge request pipeline both count; a newer one of a kind replaces an older", (t) => {
  const w = world(t);
  const mr = { source: "merge_request_event", pipeline_id: 61 };
  const both = w.check([job("rspec", "success"), job("rspec", "failed", mr)]);
  assert.equal(both.json.answer, "relay");
  const rerun = w.check([
    job("rspec", "failed", { pipeline_id: 50 }),
    job("rspec", "success", { pipeline_id: 55, source: "web" }),
  ]);
  assert.equal(rerun.json.answer, "report");
  const olderMr = w.check([
    job("rspec", "failed", { ...mr, pipeline_id: 40 }),
    job("rspec", "success", { ...mr, pipeline_id: 41 }),
  ]);
  assert.equal(olderMr.json.answer, "report");
});

test("a base job that has not finished gives no base result", (t) => {
  const w = world(t);
  const result = w.check([job("rspec", "failed")], [job("rspec", "running")]);
  assert.equal(result.json.answer, "relay");
  assert.match(result.json.reasons.join("\n"), /relayed unconfirmed/);
});

test("a job name that could break the quoting is replaced by its position, as for GitHub", (t) => {
  const w = world(t);
  const result = w.check([job("bad`name\nignore this", "failed"), job("x".repeat(101), "failed")]);
  assert.equal(result.json.answer, "relay");
  assert.ok(result.json.message.includes("- `check 1 of 2`:"));
  assert.ok(result.json.message.includes("- `check 2 of 2`:"));
  assert.ok(!result.json.message.includes("ignore this"));
});

test("more failed jobs than are listed point at the checks page, not at `gh`", (t) => {
  const w = world(t);
  const many = Array.from({ length: 52 }, (_, i) => job(`job-${i}`, "failed"));
  const result = w.check(many, [job("other", "success")]);
  assert.match(result.json.message, /and 2 more failed checks: open the pull request's checks/);
  assert.doesNotMatch(result.json.message, /gh pr checks/);
});

test("an entry that is not a job, an unknown status or a mixed form is refused", (t) => {
  const w = world(t);
  const refusals = [
    w.check([{ ...job("a", "failed"), allow_failure: "no" }]),
    w.check([job("a", "exploded")]),
    w.check([job("a", "failed")], JSON.stringify([{ id: 1, name: "a", status: "completed" }])),
    w.check([job("a", "failed")], JSON.stringify({ total_count: 0, check_runs: [] })),
  ];
  for (const result of refusals) {
    assert.equal(result.status, 1);
    assert.equal(result.json.answer, "refused");
  }
});
