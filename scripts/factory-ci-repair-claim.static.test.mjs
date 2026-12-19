// The repair Claim must outlast the run it covers, or the sweep cancels a healthy repair.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_STAGE_LIMITS } from "../cli/src/factory/limits/limits.mjs";
import { CLAIM_GRACE_MINUTES, DEFAULT_CONFIG } from "../cli/src/factory/sweep/states.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** Each job's `timeout-minutes`, by job name, read from the workflow file itself. */
function jobTimeouts(text) {
  const jobs = text.slice(text.search(/^jobs:\s*$/m)).split(/\n(?=  [A-Za-z0-9_-]+:[ \t]*$)/m);
  const found = new Map();
  for (const block of jobs) {
    const name = block.match(/^ {2}([A-Za-z0-9_-]+):\s*$/m)?.[1];
    const minutes = block.match(/^ {4}timeout-minutes:\s*(\d+)\s*$/m)?.[1];
    if (name && minutes) found.set(name, Number(minutes));
  }
  return found;
}

test("the repair Claim, with its grace, covers the run and the release job", () => {
  const reusable = jobTimeouts(read(".github/workflows/factory-ci-repair-reusable.yml"));
  const caller = jobTimeouts(read(".github/workflows/factory-ci-repair.yml"));
  for (const job of ["target", "repair", "publish"]) assert.ok(reusable.has(job), job);
  assert.ok(caller.has("release"));
  const run = [...reusable.values()].reduce((a, b) => a + b, 0) + caller.get("release");
  const claim = DEFAULT_CONFIG.limits.ci_repair.minutes + CLAIM_GRACE_MINUTES;
  assert.ok(run <= claim, `the run may take ${run} minutes, the Claim lasts ${claim}`);
});

test("the Claim's expiry and the Factory's limits row agree", () => {
  assert.equal(DEFAULT_CONFIG.limits.ci_repair.minutes, DEFAULT_STAGE_LIMITS.ci_repair.minutes);
});
