// How a confidential audit of the engine ends before it is admitted, and what
// the child process gets. Nothing is kept then, and only a refusal's line or
// the engine's own is printed. Integration: real processes over the suites' own
// child, and the shipped one where it can come no further.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { CREDENTIAL_VARS } from "../cli/src/deep-scan/credential.mjs";
import { childEnv, NOT_ADMITTED_LINE } from "../cli/src/factory/run/confidential-audit.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { alive, audit, engineProcess, makeWorld, until } from "./confidential-audit-fixtures.mjs";
import { PRIVATE_TEXT } from "./reporting-eligibility-fixtures.mjs";

describe("before the admission", () => {
  it("a refusal prints today's line, and keeps no record", async () => {
    for (const [given, reason] of [
      // The shipped gate refuses every confidential audit.
      [{ scenario: { reason: "production" } }, "dormant"],
      [{ policy: PRIVATE_TEXT }, "not-in-force"],
      [{ scenario: { reason: "admitted" } }, "admitted"],
    ]) {
      const world = makeWorld(given);
      const { answer, lines } = await audit(world);
      assert.deepEqual(answer, { started: true, admitted: false, code: 20 });
      assert.deepEqual(lines, [`REFUSED  reporting eligibility: ${reason}`]);
      assert.deepEqual(world.left(), ["confidential"]);
      assert.deepEqual(world.calls(), [], "no runtime was asked anything");
    }
  });

  it("every other end prints the engine's own line alone, and keeps no record", async () => {
    const canary = `CANARY-${randomBytes(6).toString("hex")}`;
    const crash = { scenario: { crash: "gate", canary } };
    for (const [given, change, code, over] of [
      [crash, () => {}, 1],
      [{}, (world) => (world.run.options.briefPath = world.at(canary)), 2],
      [{}, (world) => delete world.run.stageEnv.ANTHROPIC_API_KEY, 1],
      // The shipped child, which takes no age binary but the pinned one.
      [{}, () => {}, 1, { module: undefined, startChild: undefined }],
    ]) {
      const world = makeWorld(given);
      change(world);
      const { answer, lines } = await audit(world, over);
      assert.deepEqual(answer, { started: true, admitted: false, code });
      assert.deepEqual(lines, [NOT_ADMITTED_LINE]);
      assert.deepEqual(world.left(), ["confidential"]);
    }
  });

  it("a cancel ends a child that has not begun, and nothing is kept", async () => {
    const world = makeWorld();
    const stopping = new AbortController();
    const { answer, lines } = await audit(world, {
      signal: stopping.signal,
      onChild: () => setImmediate(() => stopping.abort()),
    });
    assert.equal(answer.admitted, false);
    assert.deepEqual(lines, [NOT_ADMITTED_LINE]);
    assert.deepEqual(world.left(), ["confidential"]);
    assert.deepEqual((await audit(world, { signal: stopping.signal })).answer, { started: false });
  });

  it("a Claim, a source or a commit without its form starts nothing and stores nothing", async () => {
    for (const change of [
      { claim: "../other" },
      { claim: ".hidden" },
      { claim: "a+b" },
      { claim: "x".repeat(200) },
      { repositoryId: 0 },
      { base: "main" },
      { issue: "none" },
    ]) {
      const world = makeWorld();
      Object.assign(world.run.options, change);
      const { answer, lines, child } = await audit(world);
      assert.deepEqual([answer, lines, child], [{ started: false }, [], undefined]);
      assert.deepEqual(world.left(), []);
    }
  });

  it("a child that does not come up leaves nothing", async () => {
    for (const startChild of [
      () => {
        throw new Error("no process");
      },
      () => ({ on() {}, pid: undefined }),
    ]) {
      const world = makeWorld();
      const { answer } = await audit(world, { startChild });
      assert.deepEqual(answer, { started: false });
      assert.deepEqual(world.left(), ["confidential"]);
    }
  });
});

/** Every name that a credential can have in the engine's environment, and names that are no credential. */
const PLANTED = Object.fromEntries(
  [
    ...CREDENTIAL_VARS,
    "AGENT_KIT_GITHUB_TOKEN",
    "AGENT_KIT_REPORTING_TOKEN",
    "AGENT_KIT_TRANSFER_IDENTITIES",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
    "NODE_DEBUG",
    "AGENT_KIT_CONFIDENTIAL_HOST",
    "A_NAME_NOBODY_KNOWS",
  ].map((name) => [name, randomBytes(8).toString("hex")]),
);

describe("the child's environment", () => {
  it("holds nothing else in the process that really runs", async () => {
    const world = makeWorld({
      report: fixture("pr-clean"),
      extra: { "~set -eu": { hang: true } },
    });
    const passed = { DOCKER_HOST: "unix:///made/up", LANG: "C" };
    const engine = engineProcess(world, { env: { ...PLANTED, ...passed } });
    let pid;
    try {
      await world.hanging();
      pid = world.record().child.pid;
      const environ = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean);
      const got = Object.fromEntries(
        environ.map((pair) => [
          pair.slice(0, pair.indexOf("=")),
          pair.slice(pair.indexOf("=") + 1),
        ]),
      );
      // Node's own two, which name the channel.
      const channel = Object.keys(got).filter((name) => name.startsWith("NODE_CHANNEL_"));
      for (const name of channel) delete got[name];
      assert.deepEqual(got, { ...passed, ...world.run.env, ...world.run.stageEnv });
      for (const [name, value] of Object.entries(PLANTED)) {
        assert.ok(!environ.join("\n").includes(value), name);
      }
    } finally {
      engine.kill("SIGKILL");
      if (pid !== undefined) await until(() => !alive(-pid));
    }
  });

  it("holds the Stage's own and the named variables, and no credential of the engine", () => {
    const planted = { ...PLANTED, NODE_OPTIONS: randomBytes(8).toString("hex") };
    const held = { ANTHROPIC_API_KEY: randomBytes(8).toString("hex"), PATH: "/made/up" };
    const passed = { DOCKER_HOST: "unix:///made/up", TMPDIR: "/made/tmp", https_proxy: "http://p" };
    assert.deepEqual(childEnv(held, { ...planted, ...passed, PATH: "/other" }), {
      ...passed,
      ...held,
    });
  });
});
