// The review Stage's trusted steps (#509): review-target, review-start and
// review-check, over a fake `gh`. Nothing here reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  newestBuildPull,
  runReviewCheck,
  runReviewStart,
  runReviewTarget,
} from "../cli/src/factory/review/command.mjs";

const REPO = "o/r";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const BOT = "github-actions[bot]";
const env = {
  GITHUB_REPOSITORY: REPO,
  GITHUB_RUN_ID: "4242",
  GITHUB_SERVER_URL: "https://github.com",
};

const pull = (attempt, extra = {}) => ({
  number: 10 + attempt,
  state: "open",
  head: { ref: `factory/7/attempt-${attempt}`, sha: HEAD, repo: { full_name: REPO } },
  base: { ref: "main", sha: BASE },
  ...extra,
});

function run(fn, { args, gh, tracker, ghCalls = [] }) {
  const lines = { out: [], err: [], output: [] };
  const code = fn({
    gh: (a) => (ghCalls.push(a), gh ? gh(a) : { status: 0, stdout: "{}", stderr: "" }),
    env,
    args,
    out: (l) => lines.out.push(l),
    err: (l) => lines.err.push(l),
    appendOutput: (l) => lines.output.push(l),
    tracker,
  });
  return { code, ...lines, ghCalls };
}

test("the newest build Attempt's open pull request from this repository is the target", () => {
  const pulls = [
    pull(1),
    pull(3),
    pull(2),
    pull(9, { state: "closed" }),
    pull(8, { head: { ...pull(8).head, repo: { full_name: "evil/r" } } }),
    { ...pull(5), head: { ref: "factory/70/attempt-5", sha: HEAD, repo: { full_name: REPO } } },
    { ...pull(6), head: { ref: "feature/x", sha: HEAD, repo: { full_name: REPO } } },
  ];
  assert.equal(newestBuildPull(pulls, { repo: REPO, issue: 7 }).number, 13);
  assert.equal(newestBuildPull([], { repo: REPO, issue: 7 }), null);
});

test("review-target prints the pull request, its head and its base", () => {
  const r = run(runReviewTarget, {
    args: ["--issue", "7"],
    gh: () => ({ status: 0, stdout: JSON.stringify([[pull(1)]]), stderr: "" }),
  });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(r.output, [
    "pr_number=11",
    `head_sha=${HEAD}`,
    `base_sha=${BASE}`,
    "base_ref=main",
  ]);
});

test("review-target fails with no pull request, and refuses a bad usage", () => {
  const none = run(runReviewTarget, {
    args: ["--issue", "7"],
    gh: () => ({ status: 0, stdout: "[[]]", stderr: "" }),
  });
  assert.equal(none.code, 1);
  assert.deepEqual(none.output, []);
  assert.equal(run(runReviewTarget, { args: [] }).code, 2);
  assert.equal(run(runReviewTarget, { args: ["--issue", "x; rm"] }).code, 2);
});

test("review-start writes the pending Stage check on the head, with the run's link", () => {
  const r = run(runReviewStart, { args: ["--sha", HEAD] });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(r.ghCalls[0], [
    "api",
    `repos/${REPO}/statuses/${HEAD}`,
    "-f",
    "state=pending",
    "-f",
    "context=factory/review",
    "-f",
    "description=review started",
    "-f",
    "target_url=https://github.com/o/r/actions/runs/4242",
  ]);
  assert.equal(run(runReviewStart, { args: ["--sha", "main"] }).code, 2);
});

const HEADER = (result, blocking, head = HEAD) =>
  `<!-- agent-kit-review v=1 result=${result} head=${head} blocking=${blocking} -->`;
const report = (header, runId = "4242") =>
  `**Agent-kit review report** · harness \`codex\` · [run](https://github.com/o/r/actions/runs/${runId}) · result \`abc\`\n${header}\n\n## Standards\n\nNo findings.\n`;

const checkWith = (comments) =>
  run(runReviewCheck, {
    args: ["--pr", "11", "--sha", HEAD, "--run-id", "4242"],
    tracker: { readComments: () => comments },
  });
const stateWritten = (r) => r.ghCalls.map((a) => a.find((x) => x.startsWith("state="))?.slice(6));

test("review-check turns the engine's report into the Stage check", () => {
  const passed = checkWith([{ author: BOT, body: report(HEADER("pass", 0)) }]);
  assert.deepEqual(stateWritten(passed), ["success"]);
  assert.deepEqual(passed.output, ["state=success"]);
  const failed = checkWith([{ author: BOT, body: report(HEADER("fail", 2)) }]);
  assert.deepEqual(stateWritten(failed), ["failure"]);
});

test("review-check writes error when the run left no valid report", () => {
  for (const comments of [
    [],
    [{ author: BOT, body: "something else" }],
    // A report of another run, a header for another commit, a malformed header.
    [{ author: BOT, body: report(HEADER("pass", 0), "9999") }],
    [{ author: BOT, body: report(HEADER("pass", 0, "c".repeat(40))) }],
    [{ author: BOT, body: report("<!-- agent-kit-review v=1 result=pass -->") }],
  ]) {
    const r = checkWith(comments);
    assert.equal(r.code, 0);
    assert.deepEqual(stateWritten(r), ["error"], JSON.stringify(comments));
  }
});

test("review-check reads no report that the engine did not write", () => {
  const forged = checkWith([{ author: "mallory", body: report(HEADER("pass", 0)) }]);
  assert.deepEqual(stateWritten(forged), ["error"]);
  // The newest of the engine's reports of the run is the one read.
  const both = checkWith([
    { author: BOT, body: report(HEADER("pass", 0)) },
    { author: "mallory", body: report(HEADER("pass", 0)) },
    { author: BOT, body: report(HEADER("fail", 1)) },
  ]);
  assert.deepEqual(stateWritten(both), ["failure"]);
});

test("review-check fails when the status cannot be written, and refuses bad usage", () => {
  const r = run(runReviewCheck, {
    args: ["--pr", "11", "--sha", HEAD, "--run-id", "4242"],
    tracker: { readComments: () => [] },
    gh: () => ({ status: 1, stdout: "", stderr: "HTTP 403" }),
  });
  assert.equal(r.code, 1);
  assert.match(r.err.join("\n"), /HTTP 403/);
  assert.equal(run(runReviewCheck, { args: ["--pr", "11"] }).code, 2);
  assert.equal(
    run(runReviewCheck, { args: ["--pr", "11", "--sha", HEAD, "--run-id", "x"] }).code,
    2,
  );
});

const descriptionWritten = (r) =>
  r.ghCalls.map((a) => a.find((x) => x.startsWith("description="))?.slice(12));

test("review-check writes the refusal description when the reusable refused the run (#687)", () => {
  for (const [refused, description] of [
    ["credential:openai_api_key", "needs secret openai_api_key"],
    ["harness:opencode", "harness opencode not wired"],
  ]) {
    const r = run(runReviewCheck, {
      args: ["--pr", "11", "--sha", HEAD, "--run-id", "4242", "--refused", refused],
      tracker: { readComments: () => [] },
    });
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.deepEqual(stateWritten(r), ["error"]);
    assert.deepEqual(descriptionWritten(r), [description]);
  }
});

test("review-check keeps the generic description for an empty or unknown refusal (#687)", () => {
  for (const refused of ["", "credential:unknown_key", "findings: 3", "harness:nonesuch"]) {
    const r = run(runReviewCheck, {
      args: ["--pr", "11", "--sha", HEAD, "--run-id", "4242", "--refused", refused],
      tracker: { readComments: () => [] },
    });
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.deepEqual(descriptionWritten(r), ["no valid review result"], refused);
  }
});
