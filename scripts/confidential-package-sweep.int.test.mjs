// The package check before a start or a sweep hands anything over, and what it
// leaves when it fails. Integration: real processes, over a made-up host and a
// made-up package tool.

import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { packageLine, waitsLine } from "../cli/src/factory/run/confidential-handover.mjs";
import { runFolder, storeRecord } from "../cli/src/factory/run/confidential-record.mjs";
import { alive, toolIn, until } from "./confidential-audit-fixtures.mjs";
import {
  audited,
  HANG,
  hostWith,
  second,
  SECOND,
  signal,
} from "./confidential-package-fixtures.mjs";
import { follows, refused } from "./host-check-fixtures.mjs";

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
