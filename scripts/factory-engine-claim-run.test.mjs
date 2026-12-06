// isClaimRun(): the one rule that finds a Stage's Actions run by its Claim. `cancelStage()` and the
// Factory dashboard both use it (#718).
import assert from "node:assert/strict";
import { test } from "node:test";

import { isClaimRun } from "../cli/src/factory/engine/workflow-engine.mjs";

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
