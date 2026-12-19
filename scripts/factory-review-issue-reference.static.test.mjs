// The review workflow finds a pull request's issue in its body with one grep.
// The renderer writes `Closes #N` for complete work and `Related to #N` for
// the rest, so the reader and the writer are held to each other here: every
// outcome's body must give the issue back, and nothing else may.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { renderStageResult } from "../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/agent-review-reusable.yml", import.meta.url),
  "utf8",
);
const line = workflow.split("\n").find((l) => l.includes("ISSUE=$(printf '%s' \"$PR_BODY\""));
assert.ok(line, "the review workflow no longer reads the issue from the body");
const pattern = /grep -oiE '([^']+)'/.exec(line)[1];

/** The issue the workflow's first grep and its digits step would take from `body`. */
function issueOf(body) {
  const first = spawnSync("grep", ["-oiE", pattern], { input: body, encoding: "utf8" });
  const digits = spawnSync("grep", ["-oE", "[0-9]+"], { input: first.stdout, encoding: "utf8" });
  return digits.stdout.split("\n").filter(Boolean)[0] ?? "";
}
const body = (outcome, extra = {}) =>
  renderStageResult({
    source: "factory",
    issue: 123,
    result: normaliseStageResult({
      version: 1,
      outcome,
      title: "t",
      changes: "c",
      ...(outcome === "complete" ? {} : { outstanding: ["the rest"] }),
      ...(outcome === "failed" ? { diagnostic: "stopped" } : {}),
      ...extra,
    }),
  }).body;

describe("the review workflow's issue reader", () => {
  for (const outcome of ["complete", "partial", "blocked", "failed"]) {
    it(`gives the issue back from a ${outcome} body`, () => {
      assert.equal(issueOf(body(outcome)), "123");
    });
  }

  it("reads a closing keyword as before", () => {
    for (const word of ["Closes", "closed", "Fixes", "resolved", "Resolve"]) {
      assert.equal(issueOf(`## Issues\n\n${word} #45\n`), "45", word);
    }
  });

  it("takes the first reference in the body, whichever kind", () => {
    assert.equal(issueOf("Related to #8\n\nCloses #9\n"), "8");
  });

  it("reads nothing from a body that names no issue, or a bare number", () => {
    assert.equal(issueOf("## Issues\n\nSee #7.\n"), "");
    assert.equal(issueOf("related to 7"), "");
  });
});
