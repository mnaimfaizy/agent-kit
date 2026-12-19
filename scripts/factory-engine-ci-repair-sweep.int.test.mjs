// The sweep's decisions for a red head, replayed with the Workflow engine's description and the
// Orchestrate engine's: the same facts must give the same actions, and an installation that has not
// opted in decides exactly as before.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { renderInheritedFailure } from "../cli/src/factory/sweep/inherited-hold.mjs";
import { repairSupport } from "../cli/src/factory/sweep/repair-support.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a".repeat(40);
const LIVE = "2026-12-02T11:00:00Z";
const PLAN =
  '<!-- agent-kit-plan plan=1 claim=c7 -->**Plan 1**\n```agent-kit-plan\n{\n  "plan_version": 1,\n  "risk": "low",\n  "risk_reason": "Docs only.",\n  "allowed_paths": ["docs/**"],\n  "size": "s",\n  "qa": "none",\n  "test_plan": [{ "criterion": "The page exists", "check": "manual", "how": "Open it." }]\n}\n```\n\n## Agent plan\n\nDo it.';
const marker = (engine, c, stage, expires, released) =>
  `<!-- factory:claim v=1 engine=${engine} claim=${c} stage=${stage} attempt=1 run=9 expires=${expires}${released ? ` released=${released}` : ""} -->`;
const comment = (id, body, extra = {}) => ({
  id,
  author: BOT,
  body,
  createdAt: "2026-12-02T08:00:00Z",
  ...extra,
});

const noop = async () => ({});
const ENGINES = {
  workflow: { name: "workflow", identity: BOT },
  orchestrate: createLocalEngine({
    identity: BOT,
    pipelines: { plan: noop, build: noop, "ci-repair": noop },
    context: () => ({}),
  }),
};
const withoutStage = createLocalEngine({
  identity: BOT,
  pipelines: { plan: noop, build: noop },
  context: () => ({}),
});

const red = (engine) => ({
  number: 7,
  title: "Issue 7",
  labels: ["factory:building"],
  comments: [
    comment(1, marker(engine, "c7", "plan", "2026-12-02T07:00:00Z", "done")),
    comment(2, PLAN),
    comment(3, marker(engine, "b1", "build", LIVE)),
  ],
  pulls: [{ number: 12, state: "OPEN", branch: "factory/7/attempt-1", ci: "FAILURE", head: HEAD }],
});

const decide = (engine, { enabled, caller = "name: x\n", over = engine } = {}) => {
  const support = repairSupport({
    enabled,
    engine: over,
    readCaller: () => caller,
    labelExists: () => true,
  });
  return sweep({
    read: { issues: [red(engine.name)] },
    config: enabled === undefined ? {} : { ci_repair: { enabled } },
    killSwitch: "true",
    now: "2026-12-02T10:00:00Z",
    ctx: {
      engine: { name: engine.name, identity: BOT },
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
      capabilities: { ciRepair: support.ciRepair },
    },
  })
    .filter((a) => a.type !== "notice")
    .map((a) => a.type + (a.reason ? `:${a.reason}` : ""));
};

test("with ci_repair unset, a red head is rebuilt the same way on both engines", () => {
  const workflow = decide(ENGINES.workflow);
  assert.deepEqual(decide(ENGINES.orchestrate), workflow);
  assert.ok(workflow.includes("set-state:ci-failed"));
  assert.ok(!workflow.includes("claim") && !workflow.includes("start-stage"));
});

test("with ci_repair on and the Stage listed, both engines hand the head to a repair", () => {
  const workflow = decide(ENGINES.workflow, { enabled: true });
  assert.deepEqual(decide(ENGINES.orchestrate, { enabled: true }), workflow);
  assert.ok(workflow.includes("start-stage"));
});

test("an engine that leaves the Stage out falls back to the rebuild before any Claim", () => {
  const got = decide(ENGINES.orchestrate, { enabled: true, over: withoutStage });
  assert.deepEqual(got, decide(ENGINES.orchestrate));
  assert.ok(!got.includes("claim"));
});

test("the Orchestrate engine passes the capability check with no Caller on the default branch, the Workflow engine does not", () => {
  const facts = (engine) =>
    repairSupport({ enabled: true, engine, readCaller: () => null, labelExists: () => true });
  assert.equal(facts(ENGINES.orchestrate).ciRepair, true);
  assert.equal(facts({ name: "workflow", stages: ["ci-repair"] }).ciRepair, false);
  assert.equal(
    repairSupport({
      enabled: true,
      engine: withoutStage,
      readCaller: () => null,
      labelExists: () => true,
    }).ciRepair,
    false,
  );
  assert.equal(
    repairSupport({
      enabled: true,
      engine: ENGINES.orchestrate,
      readCaller: () => null,
      labelExists: () => false,
    }).ciRepair,
    false,
  );
});

// A confirmed inherited failure on the base is no regression of the task's own: the sweep reads one
// note of the engine's, whichever engine it is, so no repair Claim and no rebuild may follow.
const inherited = (engine, extra = []) => ({
  number: 7,
  title: "Issue 7",
  labels: ["factory:planned"],
  comments: [
    comment(1, marker(engine, "c7", "plan", "2026-12-02T07:00:00Z", "done")),
    comment(2, PLAN),
    ...extra,
    comment(9, renderInheritedFailure("i1"), { createdAt: "2026-12-02T09:00:00Z" }),
  ],
  pulls: [],
});
const actionsOf = (engine, config, capabilities) =>
  sweep({
    read: { issues: [inherited(engine.name)] },
    config,
    killSwitch: "true",
    now: "2026-12-02T10:00:00Z",
    ctx: {
      engine: { name: engine.name, identity: BOT },
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
      capabilities,
    },
  }).map((a) => a.type + (a.reason ? `:${a.reason}` : ""));

test("an inherited failure decides the same on both engines and claims and charges nothing", () => {
  for (const [name, config] of [
    ["holds on", { inherited_holds: { enabled: true } }],
    ["holds off, the sweep asks at once", { inherited_holds: { enabled: false } }],
    [
      "holds on with ci_repair on",
      { inherited_holds: { enabled: true }, ci_repair: { enabled: true } },
    ],
  ]) {
    const workflow = actionsOf(ENGINES.workflow, config, { ciRepair: true });
    const orchestrate = actionsOf(ENGINES.orchestrate, config, { ciRepair: true });
    assert.deepEqual(orchestrate, workflow, name);
    for (const kind of ["claim", "start-stage", "release"]) {
      assert.ok(!workflow.some((a) => a.startsWith(kind)), `${name}: no ${kind}`);
    }
  }
  const asked = actionsOf(ENGINES.orchestrate, { inherited_holds: { enabled: false } });
  assert.ok(asked.includes("post-decision-request"));
  assert.ok(!asked.some((a) => a.includes("ci-failed")), "no failed Attempt");
});

// A repair Stage refused before it started pauses the task the same way on both engines, with the
// repair Claim released `paused` and no Attempt charged.
const refusedRepair = (engine) => {
  const m = (c, stage, released) =>
    `<!-- factory:claim v=1 engine=${engine} claim=${c} stage=${stage} attempt=1 run=9 expires=${LIVE}${released ? ` released=${released}` : ""} -->`;
  return {
    number: 7,
    title: "Issue 7",
    labels: ["factory:repairing-ci"],
    comments: [
      comment(1, marker(engine, "c7", "plan", "2026-12-02T07:00:00Z", "done")),
      comment(2, PLAN),
      comment(3, m("b1", "build", "deferred")),
      comment(
        4,
        `<!-- factory:handoff v=1 claim=b1 repair=r1 head=${HEAD} -->\nFactory handoff: the failed head ${HEAD} passed to a repair Claim.`,
      ),
      comment(
        5,
        `${m("r1", "ci-repair")}\n<!-- factory:repair-link v=1 origin=b1 head=${HEAD} -->`,
      ),
      comment(
        6,
        "<!-- factory:release v=1 claim=r1 stage=ci-repair attempt=1 outcome=failed tokens=0 -->\nFactory release: ci-repair stage, attempt 1, outcome failed, tokens 0.\nRefused: credential:anthropic_api_key",
      ),
    ],
    pulls: [
      { number: 12, state: "OPEN", branch: "factory/7/attempt-1", ci: "FAILURE", head: HEAD },
    ],
  };
};

test("a refused repair pauses the task with the same actions on both engines", () => {
  const decide = (engine) =>
    sweep({
      read: { issues: [refusedRepair(engine.name)] },
      config: { max_attempts: 1, ci_repair: { enabled: true } },
      killSwitch: "true",
      now: "2026-12-02T10:00:00Z",
      ctx: {
        engine: { name: engine.name, identity: BOT },
        run: "1",
        nonce: (i, a) => `n${i}a${a}`,
        capabilities: { ciRepair: true },
      },
    }).filter((a) => a.type !== "notice");
  const workflow = decide(ENGINES.workflow);
  const orchestrate = decide(ENGINES.orchestrate);
  assert.deepEqual(
    workflow.map((a) => a.type + (a.reason ? `:${a.reason}` : "")),
    ["comment", "add-label:refused", "release:paused"],
  );
  assert.deepEqual(
    orchestrate.map((a) => a.type + (a.reason ? `:${a.reason}` : "")),
    ["comment", "add-label:refused", "release:paused"],
  );
  assert.match(workflow[0].body, /repository secret/);
  assert.match(orchestrate[0].body, /engine's environment/);
});
