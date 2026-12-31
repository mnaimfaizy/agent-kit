// The package check around a confidential audit of the engine: one before it,
// and one once its process has ended however it ended. Integration: real
// processes, over a made-up host and a made-up package tool.

import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { describe, it } from "node:test";
import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { NOT_ADMITTED_LINE } from "../cli/src/factory/run/confidential-audit.mjs";
import { packageLine } from "../cli/src/factory/run/confidential-handover.mjs";
import { TOOL_REASONS } from "../cli/src/host-check.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { audit, confidentialOf } from "./confidential-audit-fixtures.mjs";
import {
  afterArgs,
  audited,
  beforeArgs,
  given,
  HANG,
  hostWith,
  second,
  signal,
} from "./confidential-package-fixtures.mjs";
import { follows, passed, refused, resultOf } from "./host-check-fixtures.mjs";

describe("the check before a confidential audit", () => {
  const STOPS = [
    ...TOOL_REASONS.filter((reason) => reason !== "consumer").map((reason) => [
      reason,
      { plan: [refused(reason, "/made/up/place")] },
      reason,
    ]),
    ["an answer that is none", { plan: [{ stdout: "made up\n" }] }, "no-answer"],
    ["another package's root", { plan: [follows({ package_root: "/made/up" })] }, "other-root"],
    ["a result for no Consumer", { plan: [passed()] }, "no-answer"],
    ["an engine that the tool did not start", { starter: "1" }, "starter"],
  ];
  for (const [what, { plan, starter }, reason] of [
    ...STOPS,
    ["a Consumer that does not fit", { plan: [refused("consumer")] }, "consumer"],
  ]) {
    it(`holds the audit for ${what}, with one line that says the reason`, async () => {
      const host = hostWith({ plan });
      if (starter) {
        host.engine = confidentialOf(host.world, {
          env: {
            AGENT_KIT_CONFIDENTIAL_HOST: host.world.at("host.json"),
            [STARTER_VAR]: starter,
          },
          log: (line) => host.seen.lines.push(line),
          onFailedCheck: () => (host.seen.failed += 1),
        });
      }
      const printed = [];
      const got = await host.engine.prepare((line) => printed.push(line), host.world.run.head);
      assert.equal(got, null);
      assert.deepEqual(printed, [packageLine(reason)]);
      assert.doesNotMatch(printed[0], /\//);
      assert.deepEqual(host.seen.lines, []);
      assert.equal(host.seen.failed, reason === "consumer" ? 0 : 1);
      assert.deepEqual(host.world.calls(), [], "nothing of a sandbox");
      assert.equal(host.tool.calls().length, starter ? 0 : 1);
    });
  }

  it("asks about the engine's folder at the trusted commit, and gives the audit no result", async () => {
    const host = hostWith();
    const prepared = await host.engine.prepare(assert.fail, host.world.run.head);
    assert.deepEqual(Object.keys(prepared), ["options", "check"]);
    assert.deepEqual(prepared.options, { agePath: host.world.at("age") });
    assert.deepEqual(prepared.check.result, given(host.world));
    assert.deepEqual(
      host.tool.calls().map(({ args }) => args),
      [beforeArgs(host.world)],
    );
  });

  it("is what an audit cannot begin without", async () => {
    for (const check of [
      undefined,
      { after: assert.fail },
      { result: {}, after: assert.fail },
      { result: resultOf({ more: 1 }), after: assert.fail },
    ]) {
      const { world } = hostWith();
      const { answer } = await audit(world, {
        check,
        startChild: () => assert.fail("a child was started"),
      });
      assert.deepEqual(answer, { started: false });
      assert.equal(existsSync(world.folder), false);
    }
  });
});

describe("the check after a confidential audit", () => {
  const ENDS = {
    "a good end": {},
    "a failure": { scenario: { crash: "seal", canary: "made-up" } },
    "a cancel": { extra: HANG, cancels: true },
    "a child that is killed": { extra: HANG, kills: true },
  };
  for (const [what, { cancels, kills, ...opts }] of Object.entries(ENDS)) {
    for (const [word, later, plan] of [
      ["passed", "passes", [follows()]],
      ["failed", "fails", [follows(), refused("approval-changed")]],
    ]) {
      it(`is made after ${what}, and the record says that it ${later}`, async () => {
        const host = hostWith({ ...opts, plan });
        const { world, seen } = host;
        const stopping = new AbortController();
        let child;
        let endedBefore;
        const prepared = await host.engine.prepare(assert.fail, world.run.head);
        const check = {
          ...prepared.check,
          after() {
            endedBefore = [child.exitCode !== null || child.signalCode !== null, child.connected];
            return prepared.check.after();
          },
        };
        const sent = [];
        const running = audit(world, {
          check,
          signal: stopping.signal,
          onChild(c) {
            child = c;
            const send = c.send.bind(c);
            c.send = (message, ...rest) => (sent.push(message), send(message, ...rest));
          },
        });
        if (cancels || kills) {
          try {
            await world.hanging();
          } finally {
            if (kills) process.kill(-child.pid, "SIGKILL");
            else stopping.abort();
          }
        }
        const { answer } = await running;
        assert.equal(answer.admitted, true);
        assert.deepEqual(endedBefore, [true, false]);
        assert.deepEqual(world.record().package, { result: given(world), after: word });
        assert.deepEqual(
          host.tool.calls().map(({ args }) => args),
          [beforeArgs(world), afterArgs(world)],
        );
        assert.doesNotMatch(JSON.stringify(sent), /approval_sha256|package_root/);
        const failed = word === "failed";
        assert.deepEqual(seen.lines, failed ? [packageLine("approval-changed")] : []);
        assert.equal(seen.failed, failed ? 1 : 0);
      });
    }
  }

  it("is made after a second stop, which cancels every Stage, and is stored", async () => {
    const host = hostWith({ extra: HANG });
    const { world } = host;
    const { check } = await host.engine.prepare(assert.fail, world.run.head);
    const stages = createLocalEngine({
      identity: "dev",
      context: () => ({}),
      pipelines: { security: ({ signal }) => audit(world, { check, signal }) },
    });
    stages.startStage({ issue: 7, stage: "security", attempt: 1, claim: world.claim });
    try {
      await world.hanging();
    } finally {
      stages.cancelAll();
    }
    await stages.idle();
    assert.equal(host.recordOf().package.after, "passed");
    assert.equal(host.tool.calls().length, 2);
  });

  it("is made for a run that was never admitted, of which nothing is kept", async () => {
    const plan = [follows(), refused("package")];
    const host = hostWith({ plan, scenario: { reason: "production" } });
    const { answer, lines } = await audited(host);
    assert.equal(answer.admitted, false);
    assert.deepEqual(lines, ["REFUSED  reporting eligibility: dormant"]);
    assert.deepEqual(host.seen.lines, [packageLine("package")]);
    assert.equal(host.seen.failed, 1);
    assert.equal(host.tool.calls().length, 2);
    assert.deepEqual(host.world.left(), ["confidential"]);
  });

  it("is made for a run that ended before it was admitted", async () => {
    const host = hostWith({ scenario: { crash: "gate", canary: "made-up" } });
    const { lines } = await audited(host);
    assert.deepEqual(lines, [NOT_ADMITTED_LINE]);
    assert.equal(host.tool.calls().length, 2);
  });

  it("fails for an answer that differs in one key, which also stops the engine", async () => {
    const other = follows({ archive: { sha256: "9".repeat(64) } });
    const host = hostWith({ plan: [follows(), other] });
    await audited(host);
    assert.equal(host.recordOf().package.after, "failed");
    assert.deepEqual(host.recordOf().package.result, given(host.world));
    assert.deepEqual(host.seen.lines, [packageLine("no-answer")]);
    assert.equal(host.seen.failed, 1);
  });

  it("does not hold back the report of the Stage, which hands it over", async () => {
    const host = hostWith({ plan: [follows(), refused("approval")] });
    await audited(host);
    assert.match(host.engine.finish(host.world.claim), /"tokens"/);
    assert.equal(host.inSpool(), true);
    assert.equal(host.recordOf().handed_over, true);
    assert.equal(host.tool.calls().length, 2, "no further check");
  });

  it("is not undone by a cancel that comes during it", async () => {
    const stopping = new AbortController();
    const host = hostWith();
    const prepared = await host.engine.prepare(assert.fail, host.world.run.head);
    const check = {
      ...prepared.check,
      after() {
        stopping.abort();
        return prepared.check.after();
      },
    };
    await audit(host.world, { check, signal: stopping.signal });
    const { state, word, cancelled, package: around } = host.recordOf();
    assert.deepEqual(
      [state, word, cancelled, around.after],
      ["ended", "clean", undefined, "passed"],
    );
  });

  it("that could not be stored leaves a run for a start to call missing, and then hand over", async () => {
    const host = hostWith();
    const { world, engine, recordOf, inSpool } = host;
    const prepared = await engine.prepare(assert.fail, world.run.head);
    const check = {
      ...prepared.check,
      after() {
        chmodSync(world.folder, 0o500);
        return prepared.check.after();
      },
    };
    try {
      await audit(world, { check });
    } finally {
      chmodSync(world.folder, 0o700);
    }
    assert.equal(recordOf().package.after, undefined);
    engine.finish(world.claim);
    assert.equal(inSpool(), false, "a run without its second check is not handed over");
    assert.equal(recordOf().handed_over, undefined);
    await engine.atStart(signal());
    assert.equal(recordOf().package.after, "missing");
    assert.equal(recordOf().handed_over, true);
    assert.equal(inSpool(), true);
  });
});
