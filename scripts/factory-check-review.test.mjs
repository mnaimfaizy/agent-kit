// The review Stage check (#509, ADR 0035): a pure function from the Review
// report to the `factory/review` commit status, driven through its public input
// with one fixture per case. A new surprise in the field becomes a new fixture
// in scripts/fixtures/factory/review/, not a new `if`. With it, the plain Stage
// check writer and reader that QA and security will share.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { parseReviewHeader, reviewStageCheck } from "../cli/src/factory/checks/review.mjs";
import {
  engineStageCheck,
  STAGE_CHECK_DESCRIPTION_CAP,
  validStageCheck,
  writeStageCheck,
} from "../cli/src/factory/checks/stage-check.mjs";

const DIR = new URL("./fixtures/factory/review/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

test("there is a fixture for each state", () => {
  for (const state of ["pending", "success", "failure", "error"]) {
    assert.ok(
      fixtures.some((f) => f.expect.state === state),
      state,
    );
  }
  assert.ok(fixtures.length >= 15);
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file.replace(/\.json$/, "")}`, () => {
    const before = JSON.stringify(fixture.input);
    assert.deepEqual(reviewStageCheck(fixture.input), fixture.expect, fixture.note);
    assert.equal(JSON.stringify(fixture.input), before, "the check must not change its input");
    assert.ok(validStageCheck(reviewStageCheck(fixture.input)), "it is always writable");
  });
}

test("the header is read only when it is the one line of the report", () => {
  const head = "c".repeat(40);
  const line = `<!-- agent-kit-review v=1 result=pass head=${head} blocking=4 -->`;
  assert.deepEqual(parseReviewHeader(`title\n${line}\nbody`), {
    result: "pass",
    head,
    blocking: 4,
  });
  assert.equal(parseReviewHeader(undefined), null);
  assert.equal(parseReviewHeader(`${line}\n${line}`), null);
});

test("the held marker is read only as one valid line whose count is the header's blocking", () => {
  const head = "c".repeat(40);
  const header = `<!-- agent-kit-review v=1 result=fail head=${head} blocking=2 -->`;
  const held = (count) => `<!-- factory:review-held v=1 count=${count} -->`;
  const plain = { result: "fail", head, blocking: 2 };
  assert.deepEqual(parseReviewHeader(`${header}\n${held(2)}\nbody`), { ...plain, held: 2 });
  // No marker: the key is absent, so an older reader sees the same shape as before.
  assert.deepEqual(parseReviewHeader(`${header}\nbody`), plain);
  // A count that is not the blocking count, a second marker, a quoted one, or a
  // padded one is not the sweep's signal.
  assert.deepEqual(parseReviewHeader(`${header}\n${held(1)}`), plain);
  assert.deepEqual(parseReviewHeader(`${header}\n${held(2)}\n${held(2)}`), plain);
  assert.deepEqual(parseReviewHeader(`${header}\nsee ${held(2)}`), plain);
  assert.deepEqual(parseReviewHeader(`${header}\n${held("02")}`), plain);
  assert.deepEqual(parseReviewHeader(`${header}\n${held(0)}`), plain);
  // The check itself is the same with or without it.
  const input = (report) => ({ report, head });
  assert.deepEqual(
    reviewStageCheck(input(`${header}\n${held(2)}`)),
    reviewStageCheck(input(header)),
  );
  // An older reader's header pattern, as shipped before the marker, still reads the report.
  const OLD =
    /^<!-- agent-kit-review v=1 result=(pass|fail) head=([0-9a-f]{40}) blocking=(0|[1-9][0-9]{0,5}) -->$/;
  const lines = `${header}\n${held(2)}`.split("\n").filter((l) => l.includes("agent-kit-review"));
  assert.equal(lines.length, 1);
  assert.ok(OLD.test(lines[0]));
});

test("a Stage that left no report is an error whatever else it was given", () => {
  assert.equal(reviewStageCheck({}).state, "error");
  assert.equal(reviewStageCheck().state, "error");
});

// --- the shared writer and reader

const HEAD = "d".repeat(40);
const okGh = (calls) => (args) => {
  calls.push(args);
  return { status: 0, stdout: "{}", stderr: "" };
};

test("the writer posts one commit status with the context, state and description", () => {
  const calls = [];
  writeStageCheck({
    gh: okGh(calls),
    repo: "o/r",
    sha: HEAD,
    check: { context: "factory/review", state: "success", description: "passed" },
    targetUrl: "https://github.com/o/r/actions/runs/1",
  });
  assert.deepEqual(calls, [
    [
      "api",
      `repos/o/r/statuses/${HEAD}`,
      "-f",
      "state=success",
      "-f",
      "context=factory/review",
      "-f",
      "description=passed",
      "-f",
      "target_url=https://github.com/o/r/actions/runs/1",
    ],
  ]);
});

test("the writer refuses what is not a Stage check, before any call", () => {
  const calls = [];
  const gh = okGh(calls);
  const good = { context: "factory/qa", state: "pending", description: "started" };
  const refused = [
    { gh, repo: "o/r", sha: "abc", check: good },
    { gh, repo: "not a repo", sha: HEAD, check: good },
    { gh, repo: "o/r", sha: HEAD, check: { ...good, context: "ci/build" } },
    { gh, repo: "o/r", sha: HEAD, check: { ...good, state: "neutral" } },
    { gh, repo: "o/r", sha: HEAD, check: { ...good, description: "" } },
    { gh, repo: "o/r", sha: HEAD, check: { ...good, description: "two\nlines" } },
    {
      gh,
      repo: "o/r",
      sha: HEAD,
      check: { ...good, description: "x".repeat(STAGE_CHECK_DESCRIPTION_CAP + 1) },
    },
    { gh, repo: "o/r", sha: HEAD, check: good, targetUrl: "javascript:alert(1)" },
  ];
  for (const input of refused)
    assert.throws(() => writeStageCheck(input), undefined, String(input.repo));
  assert.deepEqual(calls, []);
});

test("the writer reports a refused write", () => {
  assert.throws(
    () =>
      writeStageCheck({
        gh: () => ({ status: 1, stdout: "", stderr: "HTTP 403" }),
        repo: "o/r",
        sha: HEAD,
        check: { context: "factory/review", state: "error", description: "no valid review result" },
      }),
    /writing factory\/review failed: HTTP 403/,
  );
});

const isEngine = (login) => login.replace(/\[bot\]$/, "") === "github-actions";

test("the reader trusts a status only from the engine's identity", () => {
  const statuses = [
    { context: "factory/review", state: "success", creator: "mallory", description: "passed" },
    {
      context: "factory/review",
      state: "failure",
      creator: "github-actions[bot]",
      description: "no",
    },
    { context: "factory/qa", state: "success", creator: "github-actions[bot]" },
  ];
  assert.deepEqual(engineStageCheck(statuses, "factory/review", isEngine), {
    state: "failure",
    description: "no",
  });
  assert.equal(engineStageCheck(statuses.slice(0, 1), "factory/review", isEngine), null);
  assert.equal(engineStageCheck([], "factory/review", isEngine), null);
  assert.equal(engineStageCheck(undefined, "factory/review", isEngine), null);
  assert.equal(
    engineStageCheck(
      [{ context: "factory/review", state: "weird", creator: "github-actions[bot]" }],
      "factory/review",
      isEngine,
    ),
    null,
  );
});
