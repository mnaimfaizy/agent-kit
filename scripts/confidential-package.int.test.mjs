// The package check around a confidential audit of the engine: one before it,
// one once its process has ended however it ended, and one before a start or a
// sweep hands anything over. Integration: real processes, over a made-up host
// and a made-up package tool.

import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { NOT_ADMITTED_LINE } from "../cli/src/factory/run/confidential-audit.mjs";
import { packageLine, waitsLine } from "../cli/src/factory/run/confidential-handover.mjs";
import { readRecord, runFolder, storeRecord } from "../cli/src/factory/run/confidential-record.mjs";
import { TOOL_REASONS } from "../cli/src/host-check.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import {
  alive,
  audit,
  confidentialOf,
  makeWorld,
  requestOf,
  toolIn,
  until,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import { follows, passed, refused, resultOf } from "./host-check-fixtures.mjs";

const HANG = { "~set -eu": { hang: true } };
const SECOND = "claim-second";
const signal = () => new AbortController().signal;

/** A made-up host, the engine's side over it, and what that side did. */
function hostWith({ plan, engine: over = {}, ...opts } = {}) {
  const world = withHost(makeWorld({ report: fixture("pr-clean"), ...opts }));
  const tool = toolIn(world.root, plan);
  const seen = { lines: [], failed: 0 };
  const engine = confidentialOf(world, {
    log: (line) => seen.lines.push(line),
    onFailedCheck: () => (seen.failed += 1),
    ...over,
  });
  const recordOf = (claim = world.claim) => readRecord(world.at("state"), claim);
  const inSpool = (claim = world.claim) => existsSync(world.at("spool", requestOf(claim)));
  return { world, tool, engine, seen, recordOf, inSpool };
}

/** The check before the audit, and then the audit; `over` as `audit` takes it. */
async function audited({ world, engine, seen }, over = {}) {
  const host = await engine.prepare((line) => seen.lines.push(line), world.run.head);
  return { check: host.check, ...(await audit(world, { check: host.check, ...over })) };
}

/** Options of a second Claim of the same repository. */
const second = (world) => ({ options: { ...world.run.options, claim: SECOND } });

const beforeArgs = (world) => [
  "check",
  "--consumer",
  world.run.options.cwd,
  "--consumer-commit",
  world.run.head,
];
const afterArgs = (world) => [...beforeArgs(world), "--after", resultOf().approval_sha256];
const given = (world) => resultOf({ consumer_commit: world.run.head });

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

/** Two runs that ended well and were not handed over, as a kill right after them leaves. */
async function twoWaiting(host) {
  await audited(host);
  await audited(host, second(host.world));
  return host.tool.calls().length;
}

/** Two admitted runs whose processes are killed, with their sandboxes and their plaintexts. */
async function twoInterrupted(host) {
  const { world } = host;
  for (const over of [{}, second(world)]) {
    let child;
    const running = audited(host, { ...over, onChild: (c) => (child = c) });
    try {
      await world.hanging();
    } finally {
      // The child's whole group, so that nothing of it is removed by itself.
      if (child !== undefined && alive(-child.pid)) process.kill(-child.pid, "SIGKILL");
      await running;
    }
    writeFileSync(world.at("bin", "hanging"), "0");
    // As when the engine was killed with its child: nobody stored how the check after it went.
    const claim = over.options?.claim ?? world.claim;
    const record = host.recordOf(claim);
    delete record.package.after;
    storeRecord(world.at("state"), claim, record);
  }
  assert.ok(world.things().some((name) => name.startsWith("container~")));
  for (const claim of [world.claim, SECOND]) {
    assert.ok(existsSync(join(runFolder(world.at("state"), claim), "plain")), claim);
  }
}

const bothClosed = ({ world, recordOf }) => {
  assert.deepEqual(world.things(), [], "something of a sandbox is left");
  for (const claim of [world.claim, SECOND]) {
    assert.equal(existsSync(join(runFolder(world.at("state"), claim), "plain")), false, claim);
    assert.equal(recordOf(claim).plaintext_gone, true, claim);
    assert.equal(recordOf(claim).teardown, "confirmed", claim);
  }
};

describe("what a start and a sweep hand over", () => {
  it("is checked once for the whole pass, with no Consumer and no approval", async () => {
    const host = hostWith();
    const before = await twoWaiting(host);
    await host.engine.atSweep(signal());
    assert.deepEqual(
      host.tool
        .calls()
        .slice(before)
        .map(({ args }) => args),
      [["check"]],
    );
    assert.deepEqual([host.inSpool(), host.inSpool(SECOND)], [true, true]);
    await host.engine.atSweep(signal());
    assert.equal(host.tool.calls().length, before + 1, "nothing is ready: no call");
  });

  it("stays when the check fails, and goes at a later one that passes", async () => {
    const host = hostWith();
    await twoWaiting(host);
    toolIn(host.world.root, [refused("clone")]);
    await host.engine.atStart(signal());
    assert.deepEqual(host.seen.lines, [packageLine("clone")]);
    assert.equal(host.seen.failed, 1);
    assert.deepEqual([host.inSpool(), host.inSpool(SECOND)], [false, false]);
    assert.equal(host.recordOf().handed_over, undefined);
    assert.equal(host.recordOf().package.after, "passed");

    toolIn(host.world.root);
    await host.engine.atSweep(signal());
    assert.deepEqual([host.inSpool(), host.inSpool(SECOND)], [true, true]);
  });

  it("stays when a stop or a lost lease comes during the check", async () => {
    const host = hostWith();
    await twoWaiting(host);
    const tool = toolIn(host.world.root, [{ ...follows(), delay: 1000 }]);
    const ending = new AbortController();
    const swept = host.engine.atSweep(ending.signal);
    await until(() => tool.calls().length === 1);
    ending.abort();
    await swept;
    assert.deepEqual([host.inSpool(), host.inSpool(SECOND)], [false, false]);
    assert.equal(host.recordOf().handed_over, undefined);
    assert.equal(tool.calls().length, 1);
    assert.deepEqual([host.seen.lines, host.seen.failed], [[], 0]);
  });

  it("asks no tool while no run is ready", async () => {
    for (const hold of [
      ({ world }) => chmodSync(world.at("spool"), 0o700),
      ({ world, recordOf }) => {
        const record = { ...recordOf(), teardown: "unconfirmed" };
        delete record.sandbox;
        storeRecord(world.at("state"), world.claim, record);
      },
    ]) {
      const host = hostWith();
      await audited(host);
      const before = host.tool.calls().length;
      hold(host);
      await host.engine.atSweep(signal());
      assert.equal(host.tool.calls().length, before);
      assert.equal(host.inSpool(), false);
    }
  });

  it("is not a run of a Stage that still runs", async () => {
    const host = hostWith({ engine: { isRunning: () => true } });
    await audited(host);
    const before = host.tool.calls().length;
    await host.engine.atSweep(signal());
    assert.equal(host.inSpool(), false);
    assert.equal(host.tool.calls().length, before);
  });

  it("is not a run whose record has no check after it", async () => {
    const host = hostWith({ engine: { isRunning: (claim) => claim !== SECOND } });
    await audited(host);
    const record = host.recordOf();
    delete record.package.after;
    storeRecord(host.world.at("state"), host.world.claim, record);
    host.engine.finish(host.world.claim);
    await host.engine.atSweep(signal());
    assert.equal(host.inSpool(), false);
    assert.equal(host.recordOf().package.after, undefined, "its Stage still runs");
    assert.deepEqual(host.seen.lines, []);
  });
});

describe("two interrupted runs, and a check that fails", () => {
  const interrupted = () => hostWith({ extra: HANG, remembers: true });

  it("leaves nothing of either sandbox or plaintext, and hands nothing over", async () => {
    const host = interrupted();
    await twoInterrupted(host);
    toolIn(host.world.root, [refused("package")]);
    host.seen.lines.length = 0;
    await host.engine.atStart(signal());
    bothClosed(host);
    for (const claim of [host.world.claim, SECOND]) {
      assert.equal(host.recordOf(claim).package.after, "missing", claim);
      assert.equal(host.recordOf(claim).handed_over, undefined, claim);
      assert.equal(host.inSpool(claim), false, claim);
    }
    assert.deepEqual(host.seen.lines, [packageLine("package")]);
  });

  it("does so also while a Stage's own check fails during the first pass", async () => {
    let stage;
    const host = hostWith({
      extra: HANG,
      remembers: true,
      engine: {
        onRemoval: () => (stage ??= host.engine.checkBefore()),
      },
    });
    await twoInterrupted(host);
    const tool = toolIn(host.world.root, [refused("approval")]);
    host.seen.lines.length = 0;
    host.seen.failed = 0;
    await host.engine.atStart(signal());
    assert.deepEqual(await stage, { failed: "approval" });
    bothClosed(host);
    assert.deepEqual([host.inSpool(), host.inSpool(SECOND)], [false, false]);
    assert.equal(host.seen.failed, 2, "the Stage's and the one before a hand-over");
    assert.equal(tool.calls().length, 2);
    assert.ok(!host.seen.lines.includes(waitsLine(host.world.claim)));
  });
});

it("no line and no record holds a path or a secret of the host", async () => {
  const host = hostWith({ plan: [follows(), refused("secrets-file", "/made/up/secrets")] });
  const { world } = host;
  const { lines } = await audited(host);
  host.engine.finish(world.claim);
  await host.engine.atSweep(signal());
  const said = JSON.stringify([host.seen.lines, lines]);
  assert.doesNotMatch(said, /\/made|\/tmp|\/home/);
  const secret = world.run.stageEnv.ANTHROPIC_API_KEY;
  assert.ok(!JSON.stringify([host.recordOf(), host.tool.calls(), said]).includes(secret));
  assert.ok(host.tool.calls().every(({ env }) => Object.keys(env).join() === "PATH"));
});
