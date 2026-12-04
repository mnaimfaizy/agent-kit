// The Orchestrate engine's build Stage seam (#522): the engine offers `build` only when
// its Launcher can run a Chief of Staff, so the sweep never claims a build it cannot run.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { gitPushEnv } from "../cli/src/factory/run/gh.mjs";
import { createLauncher } from "../cli/src/factory/run/launch.mjs";
import { createPipelines } from "../cli/src/factory/run/pipelines.mjs";

test("by default the engine runs plan, QA, review and security, and no build", () => {
  assert.deepEqual(Object.keys(createPipelines()).sort(), ["plan", "qa", "review", "security"]);
});

test("with a Launcher that runs a Chief of Staff the engine also runs build, and the sweep may claim it", () => {
  const pipelines = createPipelines({}, { factory: true });
  assert.deepEqual(Object.keys(pipelines).sort(), ["build", "plan", "qa", "review", "security"]);
  const engine = createLocalEngine({ identity: "bot", pipelines, context: () => ({}) });
  assert.ok(engine.stages.includes("build"));
});

test("the real Launcher does not claim to run one yet", () => {
  const launch = createLauncher({ runner: () => ({}), env: {}, cwd: ".", log: () => {} });
  assert.equal(launch.factory, false);
});

test("the push's token travels in the environment, never an argument", () => {
  const env = gitPushEnv("tok-123");
  assert.equal(env.GIT_CONFIG_COUNT, "1");
  assert.match(env.GIT_CONFIG_VALUE_0, /^AUTHORIZATION: basic /);
  assert.ok(!JSON.stringify(Object.keys(env)).includes("tok-123"));
});
