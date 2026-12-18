// The QA Stage's trusted steps (#510): qa-target, qa-start and qa-check, over a
// fake `gh`. Nothing here reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { runQaCheck, runQaStart, runQaTarget } from "../cli/src/factory/qa/command.mjs";
import { readState } from "../cli/src/pull-request/refresh.mjs";
import { kitBody } from "./fixtures/factory/gate/kit-body.mjs";

const REPO = "o/r";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const BOT = "github-actions[bot]";
const env = {
  GITHUB_REPOSITORY: REPO,
  GITHUB_RUN_ID: "4242",
  GITHUB_SERVER_URL: "https://github.com",
};

const pull = (attempt) => ({
  number: 10 + attempt,
  state: "open",
  head: { ref: `factory/7/attempt-${attempt}`, sha: HEAD, repo: { full_name: REPO } },
  base: { ref: "main", sha: BASE },
});

function run(fn, { args, gh, tracker, ghCalls = [] }) {
  const lines = { out: [], err: [], output: [] };
  const code = fn({
    gh: (a, input) => (
      ghCalls.push(a),
      gh ? gh(a, input) : { status: 0, stdout: "{}", stderr: "" }
    ),
    env,
    args,
    out: (l) => lines.out.push(l),
    err: (l) => lines.err.push(l),
    appendOutput: (l) => lines.output.push(l),
    tracker,
  });
  return { code, ...lines, ghCalls };
}

test("qa-target prints the newest build Attempt's pull request and its head", () => {
  const r = run(runQaTarget, {
    args: ["--issue", "7"],
    gh: () => ({ status: 0, stdout: JSON.stringify([[pull(1), pull(2)]]), stderr: "" }),
  });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(r.output, ["pr_number=12", `head_sha=${HEAD}`]);
});

test("qa-target fails with no pull request, and refuses a bad usage", () => {
  const none = run(runQaTarget, {
    args: ["--issue", "7"],
    gh: () => ({ status: 0, stdout: "[[]]", stderr: "" }),
  });
  assert.equal(none.code, 1);
  assert.deepEqual(none.output, []);
  assert.equal(run(runQaTarget, { args: [] }).code, 2);
  assert.equal(run(runQaTarget, { args: ["--issue", "x; rm"] }).code, 2);
});

test("qa-start writes the pending Stage check on the head, with the run's link", () => {
  const r = run(runQaStart, { args: ["--sha", HEAD] });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(r.ghCalls[0], [
    "api",
    `repos/${REPO}/statuses/${HEAD}`,
    "-f",
    "state=pending",
    "-f",
    "context=factory/qa",
    "-f",
    "description=qa started",
    "-f",
    "target_url=https://github.com/o/r/actions/runs/4242",
  ]);
  assert.equal(run(runQaStart, { args: ["--sha", "main"] }).code, 2);
});

const passed = (head = HEAD, left = 0) =>
  `<!-- qa-report -->\nQA Report: result=passed; commit=${head}; left-for-person=${left}; deferred=0\n\nBody\n`;
const checkWith = (comments) =>
  run(runQaCheck, {
    args: ["--pr", "11", "--sha", HEAD],
    tracker: { readComments: () => comments },
  });
const written = (r) =>
  r.ghCalls
    .filter((a) => a.some((x) => x.startsWith("state=")))
    .map((a) => [
      a.find((x) => x.startsWith("state="))?.slice(6),
      a.find((x) => x.startsWith("description="))?.slice(12),
    ]);

test("qa-check turns the engine's QA Report into the Stage check", () => {
  const ok = checkWith([{ author: BOT, body: passed() }]);
  assert.deepEqual(written(ok), [["success", "passed"]]);
  assert.deepEqual(ok.output, ["state=success"]);
  assert.deepEqual(written(checkWith([{ author: BOT, body: passed(HEAD, 2) }])), [
    ["success", "passed; held 2"],
  ]);
  const failed = checkWith([
    {
      author: BOT,
      body: `<!-- qa-report -->\nQA Report: result=failed; commit=${HEAD}; left-for-person=0; deferred=0\n`,
    },
  ]);
  assert.deepEqual(written(failed), [["failure", "failed"]]);
});

test("qa-check writes error when there is no valid report for this head", () => {
  for (const comments of [
    [],
    [{ author: BOT, body: "something else" }],
    [{ author: BOT, body: passed("c".repeat(40)) }],
    [{ author: BOT, body: "<!-- qa-report -->\nQA Report: result=passed" }],
  ]) {
    const r = checkWith(comments);
    assert.equal(r.code, 0);
    assert.equal(written(r)[0][0], "error", JSON.stringify(comments));
  }
});

test("qa-check reads no report that the engine did not write, and takes the newest", () => {
  assert.equal(written(checkWith([{ author: "mallory", body: passed() }]))[0][0], "error");
  const both = checkWith([
    { author: BOT, body: passed() },
    { author: "mallory", body: passed() },
    { author: BOT, body: passed(HEAD, 1) },
  ]);
  assert.deepEqual(written(both), [["success", "passed; held 1"]]);
  // A newer report for an old head is the newest: it is for another commit.
  const stale = checkWith([
    { author: BOT, body: passed() },
    { author: BOT, body: passed("d".repeat(40)) },
  ]);
  assert.equal(written(stale)[0][0], "error");
});

test("qa-check fails when the status cannot be written, and refuses bad usage", () => {
  const r = run(runQaCheck, {
    args: ["--pr", "11", "--sha", HEAD],
    tracker: { readComments: () => [] },
    gh: () => ({ status: 1, stdout: "", stderr: "HTTP 403" }),
  });
  assert.equal(r.code, 1);
  assert.match(r.err.join("\n"), /HTTP 403/);
  assert.equal(run(runQaCheck, { args: ["--pr", "11"] }).code, 2);
  assert.equal(run(runQaCheck, { args: ["--pr", "x", "--sha", HEAD] }).code, 2);
});

test("a QA result refreshes the pull request text for the head QA judged, and a refresh that fails does not fail the check", () => {
  let body = kitBody({ head: "c".repeat(40), issue: 7 });
  const gh = (args, input) => {
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
    if (args.includes("PATCH")) {
      body = JSON.parse(input).body;
      return ok({});
    }
    if (path.includes("/contents/")) return { status: 1, stdout: "", stderr: "HTTP 404" };
    if (path.includes("/files")) return ok([{ filename: "docs/a.md" }]);
    if (path.includes("/pulls/11"))
      return ok({
        state: "open",
        body,
        head: { sha: HEAD },
        base: { ref: "main" },
        changed_files: 1,
      });
    return ok({});
  };
  const r = run(runQaCheck, {
    args: ["--pr", "11", "--sha", HEAD],
    tracker: { readComments: () => [{ author: BOT, body: passed() }] },
    gh,
  });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.equal(readState(body).head, HEAD);
  const broken = run(runQaCheck, {
    args: ["--pr", "11", "--sha", HEAD],
    tracker: { readComments: () => [{ author: BOT, body: passed() }] },
    gh: (args) =>
      args.some((a) => String(a).includes("/pulls/11"))
        ? { status: 1, stdout: "", stderr: "HTTP 500" }
        : { status: 0, stdout: "{}", stderr: "" },
  });
  assert.equal(broken.code, 0);
  assert.match(broken.out.join("\n"), /notice: the pull request text was not refreshed/);
});
