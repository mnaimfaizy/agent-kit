// Setup's closing steps (`init`'s manualSteps) name the implementation scope mode and the risk rules
// a pipeline Consumer starts with, and say doctor reports both.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manualSteps } from "../cli/src/init.mjs";

const steps = (flows) =>
  manualSteps({
    flows,
    tag: "v1.0.0",
    kitRepo: "mnaimfaizy/agent-kit",
    serverUrl: "https://github.com",
  }).join("\n");

describe("setup's steps for the implementation scope and risk rules", () => {
  it("say a pipeline starts restricted and how to allow more, and that doctor reports it", () => {
    const text = steps(["pipeline"]);
    assert.match(text, /Implementation scope is `restricted` until you say otherwise/);
    assert.match(text, /\.github\/agent-kit\/implementation\.json/);
    assert.match(text, /"mode": "supervised"/);
    assert.match(text, /\.github\/factory\/risk-rules\.json/);
    assert.match(text, /`doctor` reports both/);
  });

  it("are not printed for a checkout that sets up no pipeline", () => {
    assert.doesNotMatch(steps(["audit"]), /Implementation scope/);
  });
});
