import { test } from "node:test";
import assert from "node:assert/strict";
import { collect, isRecoveryRun } from "../cli/src/ci-recovery/collect.mjs";
import { createReader } from "../cli/src/ci-recovery/collect-github.mjs";
import { GhError } from "../cli/src/github.mjs";
import { parse } from "../cli/src/ci-recovery/contracts.mjs";

const REPO = "example/repo";
const A = "a".repeat(40);
const B = "b".repeat(40);
const M = "c".repeat(40);
const T0 = Date.parse("2026-12-18T10:00:00Z");
const MIN = 60_000;

const run = (over = {}) => ({
  id: 1,
  name: "CI",
  path: `.github/workflows/${(over.name ?? "CI").toLowerCase()}.yml`,
  event: "pull_request",
  head_sha: A,
  head_branch: "feature",
  run_number: 1,
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
  updated_at: "2026-12-18T10:00:00Z",
  repository: { full_name: REPO },
  pull_requests: [{ number: 7 }],
  ...over,
});
const pull = (over = {}) => ({
  number: 7,
  state: "open",
  draft: false,
  merge_commit_sha: M,
  head: { sha: A, ref: "feature", repo: { full_name: REPO } },
  base: { ref: "main" },
  ...over,
});

function world({ runs = [run()], pulls = [pull()], tips = {}, parents = {}, jobs = {} } = {}) {
  return {
    run: (id) => runs.find((r) => r.id === Number(id)),
    runsForCommit: (sha) => runs.filter((r) => r.head_sha === sha),
    jobs: (id) =>
      jobs[id] ?? [
        { id: id * 10, name: "test", conclusion: runs.find((r) => r.id === id).conclusion },
      ],
    pull: (n) => pulls.find((p) => p.number === n),
    pullsForCommit: (sha) => pulls.filter((p) => p.head.sha === sha),
    branchTip: (b) => tips[b],
    parents: (sha) => parents[sha] ?? [],
  };
}
const go = (w, runId = 1, extra = {}) =>
  collect({ runId }, w, { repository: REPO, now: T0 + 30 * MIN, ...extra });

test("a passing pull request run is observed, and its run record fits the shared contract", () => {
  const out = go(world());
  assert.equal(out.status, "observed");
  assert.equal(out.observation.verdict, "passed");
  assert.deepEqual(out.observation.tested, { sha: A, kind: "head" });
  const owner = { kind: "pull-request", id: "example/repo#7", source: "trusted-record" };
  assert.doesNotThrow(() =>
    parse({ version: 1, run: out.observation.runs[0], owner, findings: [] }),
  );
});

test("out-of-order completions give the same observation as in-order ones", () => {
  const runs = [
    run({ id: 1, name: "CI", conclusion: "failure" }),
    run({ id: 2, name: "Lint", conclusion: "success", updated_at: "2026-12-18T10:01:00Z" }),
  ];
  const first = go(world({ runs }), 1);
  const second = go(world({ runs: [...runs].reverse() }), 2);
  assert.equal(first.status, "observed");
  assert.deepEqual(
    first.observation.runs.map((r) => r.runId).sort(),
    second.observation.runs.map((r) => r.runId).sort(),
  );
  assert.equal(first.observation.verdict, "failed");
  assert.equal(second.observation.verdict, "failed");
});

test("a late event for a run that a newer attempt or run replaced is superseded", () => {
  const rerun = [run({ id: 1, run_attempt: 2, conclusion: "success" })];
  assert.equal(go(world({ runs: [run({ id: 1, run_attempt: 1 })] }), 1).status, "observed");
  const stale = world({ runs: rerun });
  stale.run = () => run({ id: 1, run_attempt: 1, conclusion: "failure" });
  assert.deepEqual(go(stale, 1), { status: "excluded", reason: "superseded-run" });
  const newer = world({ runs: [run({ id: 1 }), run({ id: 2, run_number: 2 })] });
  assert.equal(go(newer, 1).reason, "superseded-run");
});

test("a merge-test commit resolves to the pull request head only when the head is its parent", () => {
  const runs = [run({ head_sha: M })];
  const ok = go(world({ runs, parents: { [M]: [B, A] } }));
  assert.equal(ok.status, "observed");
  assert.deepEqual(ok.observation.tested, { sha: M, kind: "merge-test" });
  assert.equal(ok.observation.head, A);
  const moved = go(world({ runs, parents: { [M]: [B, "d".repeat(40)] } }));
  assert.deepEqual(moved, {
    status: "excluded",
    reason: "superseded-head",
    detail: `pull request head is ${A}`,
  });
});

test("a moving pull request supersedes the result on the old head, and a moving branch the push", () => {
  const moved = world({
    pulls: [pull({ head: { sha: B, ref: "feature", repo: { full_name: REPO } } })],
  });
  assert.equal(go(moved).reason, "superseded-head");
  const push = [run({ event: "push", head_branch: "main", pull_requests: [] })];
  assert.equal(go(world({ runs: push, tips: { main: B } })).reason, "superseded-head");
  assert.equal(go(world({ runs: push, tips: { main: A } })).status, "observed");
});

test("a draft and a fork are observed with their flags, not excluded", () => {
  const draft = go(world({ pulls: [pull({ draft: true })] }));
  assert.equal(draft.observation.pullRequest.draft, true);
  const fork = go(
    world({
      pulls: [pull({ head: { sha: A, ref: "feature", repo: { full_name: "someone/repo" } } })],
      runs: [run({ pull_requests: [] })],
    }),
  );
  assert.equal(fork.observation.pullRequest.fork, true);
  assert.equal(fork.observation.pullRequest.number, 7);
});

test("a closed, absent or ambiguous pull request excludes the run", () => {
  assert.equal(go(world({ pulls: [pull({ state: "closed" })] })).reason, "pull-request-closed");
  assert.equal(go(world({ pulls: [] })).reason, "no-pull-request");
  const two = world({
    runs: [run({ pull_requests: [{ number: 7 }, { number: 8 }] })],
    pulls: [pull(), pull({ number: 8 })],
  });
  assert.equal(go(two).reason, "ambiguous-pull-request");
});

test("a cancelled run proves nothing", () => {
  const out = go(world({ runs: [run({ conclusion: "cancelled" })] }));
  assert.equal(out.observation.verdict, "unproven");
  assert.equal(out.observation.runs[0].conclusion, "cancelled");
});

test("a missing expected workflow waits within the bound, then times out unproven", () => {
  const w = world({ runs: [run()] });
  const waiting = go(w, 1, { workflows: ["CI", "Lint"], now: T0 + MIN });
  assert.equal(waiting.status, "waiting");
  assert.deepEqual(waiting.missing, ["Lint"]);
  assert.equal(waiting.retryAt, T0 + 10 * MIN);
  const late = go(w, 1, { workflows: ["CI", "Lint"], now: T0 + 11 * MIN });
  assert.equal(late.status, "observed");
  assert.equal(late.observation.verdict, "unproven");
  assert.equal(late.observation.timedOut, true);
  assert.deepEqual(late.observation.missing, ["Lint"]);
});

test("a pending sibling is never counted as a pass, and a failure still reports once timed out", () => {
  const runs = [run(), run({ id: 2, name: "Lint", status: "in_progress", conclusion: null })];
  assert.equal(go(world({ runs }), 1, { now: T0 + MIN }).status, "waiting");
  const out = go(world({ runs }), 1);
  assert.equal(out.observation.verdict, "unproven");
  assert.deepEqual(out.observation.pending, ["Lint"]);
  const failing = [run({ conclusion: "failure" }), runs[1]];
  assert.equal(go(world({ runs: failing })).observation.verdict, "failed");
});

test("recovery runs are never observed, and never count as a check of the group", () => {
  const recovery = run({ id: 3, name: "CI recovery", path: ".github/workflows/ci-recovery.yml" });
  assert.deepEqual(go(world({ runs: [run(), recovery] }), 3), {
    status: "excluded",
    reason: "recovery-run",
  });
  const out = go(world({ runs: [run(), recovery] }), 1);
  assert.deepEqual(out.observation.expected, ["CI"]);
  assert.equal(
    isRecoveryRun(run({ path: ".github/workflows/x.yml" }), [".github/workflows/x.yml"]),
    true,
  );
});

test("the payload is never trusted: a run of another repository, or an unsupported event, is excluded", () => {
  assert.equal(
    go(world({ runs: [run({ repository: { full_name: "evil/repo" } })] })).reason,
    "repository-mismatch",
  );
  assert.equal(go(world({ runs: [run({ event: "schedule" })] })).reason, "unsupported-event");
  assert.equal(
    go(world({ runs: [run({ status: "in_progress", conclusion: null })] })).reason,
    "not-completed",
  );
});

test("the reader asks read-only endpoints and refuses malformed identifiers", () => {
  const calls = [];
  const reader = createReader(
    {
      getJson: (e) => (calls.push(e), { object: { sha: A }, parents: [{ sha: B }] }),
      getLines: (e) => (calls.push(e), []),
    },
    REPO,
  );
  assert.equal(reader.branchTip("release/1.x"), A);
  assert.deepEqual(reader.parents(M), [B]);
  reader.runsForCommit(A);
  reader.jobs(5, 2);
  assert.deepEqual(calls, [
    `/repos/${REPO}/git/ref/heads/release/1.x`,
    `/repos/${REPO}/commits/${M}`,
    `/repos/${REPO}/actions/runs?head_sha=${A}&per_page=100`,
    `/repos/${REPO}/actions/runs/5/attempts/2/jobs?per_page=100`,
  ]);
  const gone = createReader(
    {
      getJson: () => {
        throw new GhError("gone", { status: 404 });
      },
    },
    REPO,
  );
  assert.equal(gone.pull(7), null);
  assert.throws(() => reader.run("1; rm"), /run id/);
  assert.throws(() => reader.pullsForCommit("main"), /SHA/);
  assert.throws(() => reader.branchTip("a/../b"), /branch/);
  assert.throws(() => createReader({}, "not a repo"), /repository/);
});

test("a failure is reported at once while a sibling is still missing", () => {
  const out = go(world({ runs: [run({ conclusion: "failure" })] }), 1, {
    workflows: ["CI", "Lint"],
    now: T0 + MIN,
  });
  assert.equal(out.status, "observed");
  assert.equal(out.observation.verdict, "failed");
  assert.equal(out.observation.timedOut, false);
});

test("two workflow files sharing a name are both in the group, and a failure in either fails it", () => {
  const runs = [
    run({ id: 1, path: ".github/workflows/a.yml", conclusion: "failure" }),
    run({ id: 2, path: ".github/workflows/b.yml", conclusion: "success" }),
  ];
  for (const id of [1, 2]) {
    for (const workflows of [undefined, ["CI"]]) {
      const out = go(world({ runs }), id, { workflows });
      assert.equal(out.observation.verdict, "failed");
      assert.equal(out.observation.runs.length, 2);
    }
  }
});

test("timedOut is true only once the wait has really expired", () => {
  const w = world();
  assert.equal(
    go(w, 1, { workflows: ["CI", "Lint"], now: T0 + 11 * MIN }).observation.timedOut,
    true,
  );
  assert.equal(go(w, 1, { workflows: ["Lint"], now: T0 }).observation.timedOut, false);
  assert.equal(go(w, 1).observation.timedOut, false);
});

test("an unreadable timestamp or an empty group fails closed instead of waiting", () => {
  const bad = go(world({ runs: [run({ updated_at: "nope" })] }), 1, {
    workflows: ["CI", "Lint"],
    now: T0,
  });
  assert.equal(bad.observation.verdict, "unproven");
  const none = go(world(), 1, { workflows: ["Lint"], now: T0 });
  assert.equal(none.observation.verdict, "unproven");
  assert.deepEqual(none.observation.runs, []);
});

test("a push and a pull request run of one workflow do not supersede each other, nor do two files sharing a name", () => {
  const runs = [
    run({ id: 1 }),
    run({ id: 2, event: "push", run_number: 9, head_branch: "feature" }),
    run({ id: 3, path: ".github/workflows/other.yml", run_number: 5 }),
  ];
  assert.equal(go(world({ runs, tips: { feature: A } }), 1).status, "observed");
  assert.equal(go(world({ runs, tips: { feature: A } }), 3).status, "observed");
});

test("a stacked pull request that merely contains the commit is not a candidate", () => {
  const stacked = pull({ number: 9, head: { sha: B, ref: "next", repo: { full_name: REPO } } });
  const w = world({ pulls: [pull(), stacked] });
  w.pullsForCommit = () => [pull(), stacked];
  assert.equal(go(w).observation.pullRequest.number, 7);
});

test("a deleted branch, a path-less run and a case-different repository name are handled", () => {
  const push = [run({ event: "push", head_branch: "gone", pull_requests: [] })];
  assert.equal(go(world({ runs: push, tips: { gone: null } })).reason, "branch-gone");
  assert.equal(go(world({ runs: [run({ path: undefined })] })).reason, "recovery-run");
  assert.equal(
    go(world({ runs: [run({ repository: { full_name: "Example/Repo" } })] })).status,
    "observed",
  );
});
