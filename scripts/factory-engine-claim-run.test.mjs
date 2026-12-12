// isClaimRun(): the one rule that finds a Stage's Actions run by its Claim. `cancelStage()` and the
// Factory dashboard both use it (#718).
import assert from "node:assert/strict";
import { test } from "node:test";

import { createWorkflowEngine, isClaimRun } from "../cli/src/factory/engine/workflow-engine.mjs";

test("a run is the Claim's when its run-name ends with exactly ` claim=<nonce>`", () => {
  assert.equal(isClaimRun({ display_title: "Build #7 claim=n7" }, "n7"), true);
  assert.equal(isClaimRun({ display_title: "Build #7 claim=n77" }, "n7"), false);
  assert.equal(isClaimRun({ display_title: "Build #7 claim=n7 and more" }, "n7"), false);
  assert.equal(
    isClaimRun({ display_title: "claim=n7" }, "n7"),
    false,
    "the space is part of the suffix",
  );
  assert.equal(isClaimRun({ display_title: "Build xclaim=n7" }, "n7"), false);
});

test("a run with no title, or no run, is nobody's", () => {
  assert.equal(isClaimRun({}, "n7"), false);
  assert.equal(isClaimRun({ display_title: null }, "n7"), false);
  assert.equal(isClaimRun(undefined, "n7"), false);
});

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

test("the Workflow engine starts and cancels the review-respond Stage by its hyphenated Caller, and still refuses a name that is not plain", () => {
  const calls = [];
  const engine = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: (a) => {
      calls.push(a);
      return a[1]?.includes("/runs?") ? ok(JSON.stringify({ workflow_runs: [] })) : ok();
    },
  });
  engine.startStage({ issue: 7, stage: "review-respond", attempt: 1, claim: "abc" });
  assert.ok(calls[0].includes("repos/o/r/actions/workflows/factory-review-respond.yml/dispatches"));
  assert.ok(calls[0].includes("inputs[claim]=abc"));
  assert.deepEqual(engine.cancelStage({ stage: "review-respond", claim: "abc" }), []);
  assert.ok(calls.some((a) => a[1]?.includes("factory-review-respond.yml/runs?status=queued")));
  for (const stage of ["review--respond", "-review", "review-", "Review-respond", "../x"]) {
    assert.throws(
      () => engine.startStage({ issue: 7, stage, attempt: 1, claim: "a" }),
      /not a Stage name/,
      stage,
    );
  }
});

test("a dispatch the API answers 404 is a missing Caller; any other failure stays a plain error", () => {
  const dispatch = (stderr) =>
    createWorkflowEngine({
      repo: "o/r",
      ref: () => "main",
      gh: () => ({ status: 1, stdout: "", stderr }),
    }).startStage({ issue: 7, stage: "review-respond", attempt: 1, claim: "abc" });
  assert.throws(() => dispatch("gh: Not Found (HTTP 404)"), {
    name: "CallerMissingError",
    file: "factory-review-respond.yml",
  });
  assert.throws(
    () => dispatch("gh: Resource not accessible by integration (HTTP 403)"),
    (error) => error.name === "Error" && /HTTP 403/.test(error.message),
  );
});
