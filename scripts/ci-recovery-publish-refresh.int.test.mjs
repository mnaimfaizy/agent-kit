// A published correction through the real pull request refresh: the evidence taken on the old
// head is marked outdated, the risk is reassessed, and a refresh that fails is reported and
// retried without a second push.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import { CLAIM_LEASE_MS, publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import { refreshPullRequest } from "../cli/src/pull-request/refresh-run.mjs";
import { readState } from "../cli/src/pull-request/refresh.mjs";
import { renderStageResult } from "../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";
import { RULES, makeScenario, makeWorld } from "./fixtures/ci-recovery/publish/harness.mjs";

const worlds = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.cleanup();
});

const recordAt = (head) => ({
  version: 1,
  id: "cli-1",
  kind: "cli-output",
  status: "verified",
  base: {
    revision: "1".repeat(40),
    observation: { command: "agent-kit plan", exitCode: 1, output: "x\n" },
  },
  head: { revision: head, observation: { command: "agent-kit plan", exitCode: 1, output: "y\n" } },
  storage: { type: "local-only", access: "this-machine", retention: { policy: "working-folder" } },
});

function fakeGh(world, body, { failFirstWrite = false } = {}) {
  const state = { body, writes: 0, failFirstWrite };
  const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
  const gh = (args, input) => {
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    if (args.includes("PATCH")) {
      if (state.failFirstWrite) {
        state.failFirstWrite = false;
        return { status: 1, stdout: "", stderr: "HTTP 502" };
      }
      state.writes += 1;
      state.body = JSON.parse(input).body;
      return ok({});
    }
    if (path.includes("/contents/")) return ok({ content: Buffer.from(RULES).toString("base64") });
    if (path.includes("/files")) return ok([{ filename: "src/a.js" }]);
    return ok({
      state: "open",
      body: state.body,
      head: { sha: world.tip() },
      base: { ref: "main" },
      changed_files: 1,
      additions: 2,
      deletions: 1,
    });
  };
  return { gh, state };
}

async function setup(options) {
  const w = makeWorld();
  worlds.push(w);
  const s = await makeScenario(w);
  const body = renderStageResult({
    source: "factory",
    issue: 9,
    result: normaliseStageResult({ version: 1, outcome: "complete", title: "t", changes: "c" }),
    head: s.head,
    riskTier: "low",
    requiredEvidence: ["cli-output"],
    revisionEvidence: { head: s.head, records: [recordAt(s.head)] },
    mergeRisk: "Low risk.\n\n**Reversible:** yes — a revert undoes it.",
  }).body;
  const g = fakeGh(w, body, options);
  const input = () => ({
    ...s.input(),
    refresh: async () => refreshPullRequest({ gh: g.gh, repo: "o/r", number: 7 }),
  });
  return { w, s, g, input };
}

it("marks the evidence taken on the old head outdated and records the new head", async () => {
  const { w, g, input } = await setup();
  const out = await publishCorrection(input());
  assert.equal(out.status, "published");
  assert.equal(readState(g.state.body).head, w.tip());
  assert.match(g.state.body, /Outdated:\*\* the head is now/);
});

it("reports a refresh the pull request refused, then finishes it without a second push", async () => {
  const { w, s, g, input } = await setup({ failFirstWrite: true });
  const first = await publishCorrection(input());
  assert.equal(first.status, "pushed-incomplete");
  assert.equal(s.ciCalls.length, 0);
  s.time += CLAIM_LEASE_MS + 1;
  const second = await publishCorrection(input());
  assert.equal(second.status, "published");
  assert.equal(w.count(), 2);
  assert.equal(s.pushes.length, 1);
  assert.equal(readState(g.state.body).head, w.tip());
  assert.equal(s.ciCalls.length, 1);
});
