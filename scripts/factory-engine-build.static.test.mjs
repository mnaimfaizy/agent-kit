// The Orchestrate engine's build Stage seam (#522): the engine offers `build` only when
// its Launcher can run a Chief of Staff, so the sweep never claims a build it cannot run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { gitPushEnv } from "../cli/src/factory/run/gh.mjs";
import { createLauncher, signalsOf } from "../cli/src/factory/run/launch.mjs";
import { createPipelines } from "../cli/src/factory/run/pipelines.mjs";
import { releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";

test("by default the engine runs plan, QA, review, security, resolve and ci-repair, and no build", () => {
  assert.deepEqual(Object.keys(createPipelines()).sort(), [
    "ci-repair",
    "plan",
    "qa",
    "resolve",
    "review",
    "security",
  ]);
});

test("with a Launcher that runs a Chief of Staff the engine also runs build, and the sweep may claim it", () => {
  const pipelines = createPipelines({}, { factory: true });
  assert.deepEqual(Object.keys(pipelines).sort(), [
    "build",
    "ci-repair",
    "plan",
    "qa",
    "resolve",
    "review",
    "security",
  ]);
  const engine = createLocalEngine({ identity: "bot", pipelines, context: () => ({}) });
  assert.ok(engine.stages.includes("build"));
});

// The host's `sbx` and `docker`, as the Launcher's runtime choice sees them.
const out = (status, stdout = "") => ({
  status,
  stdout: Buffer.from(stdout),
  stderr: Buffer.from(""),
});
const sbxHost = (cmd, args) =>
  cmd === "sbx" && args[0] === "version"
    ? out(0, "sbx version v0.56.0 abcdef" + String.fromCharCode(10))
    : out(1);
const gvisorHost = (cmd, args) => {
  if (cmd === "sbx") return out(1);
  if (cmd === "docker" && args[0] === "info") {
    return out(
      0,
      JSON.stringify({
        OperatingSystem: "Ubuntu",
        ServerVersion: "28.1.0",
        Runtimes: { runsc: {} },
      }),
    );
  }
  return out(0, "runsc version release-20261102.0" + String.fromCharCode(10));
};

test("on sbx, which runs a non-root harness, the Launcher sets factory and the engine offers build", () => {
  const launch = createLauncher({
    runner: sbxHost,
    env: {},
    cwd: ".",
    log: () => {},
    platform: "linux",
  });
  assert.equal(launch.factory, true);
  assert.ok(Object.hasOwn(createPipelines({}, { factory: launch.factory }), "build"));
});

test("on a Docker (gVisor) runtime, whose driver runs the agent as uid 1000, the Launcher sets factory and the engine offers build", () => {
  const launch = createLauncher({
    runner: gvisorHost,
    env: {},
    cwd: ".",
    log: () => {},
    platform: "linux",
  });
  assert.equal(launch.factory, true);
  assert.ok(Object.hasOwn(createPipelines({}, { factory: launch.factory }), "build"));
});

test("on a host with no accepted runtime, the Launcher leaves factory unset and build is not offered", () => {
  const launch = createLauncher({
    runner: () => out(1, ""),
    env: {},
    cwd: ".",
    log: () => {},
    platform: "linux",
  });
  assert.notEqual(launch.factory, true);
  assert.ok(!Object.hasOwn(createPipelines({}, { factory: launch.factory }), "build"));
});

// ---- a task moves planned -> building -> reviewing on the Launcher's engine ----

const DEV = "dev-user";
const T0 = Date.parse("2026-12-02T10:00:00Z");
const FIXTURES = new URL("./fixtures/factory/sweep/", import.meta.url);
const fixtureIssue = (name) =>
  JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")).read.issues[0];

/** The one-issue tracker the sweep reads and acts on: just enough of it. */
function tracker(issue) {
  let next = 500;
  const calls = [];
  return {
    calls,
    issue,
    readState: () => ({ issues: [structuredClone(issue)], truncated: [] }),
    setState(_n, from, to) {
      calls.push(["setState", from, to]);
      issue.labels = issue.labels.filter((l) => l !== `factory:${from}`).concat(`factory:${to}`);
    },
    claim(_n, body) {
      const id = next++;
      issue.comments.push({ id, author: DEV, body });
      return id;
    },
    readClaim: () => structuredClone(issue.comments),
    release(id, reason) {
      calls.push(["release", id, reason]);
      for (const c of issue.comments) if (c.id === id) c.body = releaseClaimBody(c.body, reason);
    },
    addAssignee() {},
    comment: () => 0,
    readControl: () => ({ number: 1, comments: [] }),
    postComment: () => ({ id: next++ }),
    editComment() {},
  };
}

const sweepOnce = (t, engine) =>
  runSweep({
    tracker: t,
    engine,
    killSwitch: "true",
    clock: () => T0,
    run: "local-1",
    nonce: (n, a) => `n${n}a${a}`,
  });

test("with the Launcher's factory set, a planned task is built and moves on to reviewing", async () => {
  const launch = createLauncher({
    runner: sbxHost,
    env: {},
    cwd: ".",
    log: () => {},
    platform: "linux",
  });
  const planned = fixtureIssue("planned-with-a-valid-plan-claims-the-build.json");
  planned.comments = planned.comments.map((c) => ({ ...c, author: DEV }));
  const t = tracker(planned);
  const started = [];
  // The real pipelines for the Launcher's `factory`, with the build Stage's work stubbed:
  // what is under test is that the engine offers it, and the sweep moves the task.
  const pipelines = {
    ...createPipelines({}, { factory: launch.factory }),
    build: async (ctx) => started.push([ctx.issue, ctx.stage, ctx.claim]),
  };
  const engine = createLocalEngine({ identity: DEV, pipelines, context: () => ({}) });
  assert.ok(engine.stages.includes("build"));

  sweepOnce(t, engine);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(t.calls.slice(0, 1), [["setState", "planned", "building"]]);
  assert.deepEqual(started, [[7, "build", "n7a1"]]);

  // The Chief of Staff's pull request is open on the Attempt's branch with green CI.
  t.issue.pulls = [
    {
      number: 9,
      state: "OPEN",
      branch: "factory/7/attempt-1",
      head: "a".repeat(40),
      ci: "SUCCESS",
    },
  ];
  sweepOnce(t, engine);
  assert.deepEqual(
    t.calls.filter((c) => c[0] === "setState"),
    [
      ["setState", "planned", "building"],
      ["setState", "building", "reviewing"],
    ],
  );
  assert.ok(t.calls.some((c) => c[0] === "release" && c[2] === "done"));
});

test("an engine whose Launcher cannot run a Chief of Staff leaves the planned task where it is", () => {
  const planned = fixtureIssue("planned-with-a-valid-plan-claims-the-build.json");
  planned.comments = planned.comments.map((c) => ({ ...c, author: DEV }));
  const t = tracker(planned);
  const engine = createLocalEngine({
    identity: DEV,
    pipelines: createPipelines({}, { factory: false }),
    context: () => ({}),
  });
  sweepOnce(t, engine);
  assert.deepEqual(t.calls, []);
  assert.ok(t.issue.labels.includes("factory:planned"));
});

test("the push's token travels in the environment, never an argument", () => {
  const env = gitPushEnv("tok-123");
  assert.equal(env.GIT_CONFIG_COUNT, "1");
  assert.match(env.GIT_CONFIG_VALUE_0, /^AUTHORIZATION: basic /);
  assert.ok(!JSON.stringify(Object.keys(env)).includes("tok-123"));
});

test("a cancelled build run's abort reaches the Launcher as the interrupt that tears its sandbox down", () => {
  const controller = new AbortController();
  const signals = signalsOf(controller.signal);
  const heard = [];
  signals.on("SIGINT", (name) => heard.push(["SIGINT", name]));
  signals.on("SIGTERM", (name) => heard.push(["SIGTERM", name]));
  controller.abort();
  assert.deepEqual(heard, [
    ["SIGINT", "SIGTERM"],
    ["SIGTERM", "SIGTERM"],
  ]);
});
