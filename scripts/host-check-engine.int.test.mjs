// The Orchestrate engine and the host's package check: a start without the tool
// reads no secret, and a failed check drains the engine without counting as a
// signal. Integration: the engine in processes of its own with real signals, and
// in this one over a made-up host.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { stateDirOf } from "../cli/src/factory/engine/lockfile.mjs";
import { runFactoryRun } from "../cli/src/factory/run/command.mjs";
import { requestName } from "../cli/src/security/local-request.mjs";
import { accountsOf, makeWorld, toolIn, until, withHost } from "./confidential-audit-fixtures.mjs";
import { ENV, NOW, wholeRunner } from "./factory-run-whole-fixtures.mjs";
import { follows, passed, refused, resultOf, standInTool } from "./host-check-fixtures.mjs";

const PROCESS = fileURLToPath(new URL("host-check-engine-process.mjs", import.meta.url));
const HOST = "AGENT_KIT_CONFIDENTIAL_HOST";
const STARTER = "AGENT_KIT_HOST_PACKAGE";
const DRAINING = "factory run: draining:";
const FAILED = "factory run: a package check failed:";
const AT_ONCE = "factory run: stopping at once";
const SWEPT = "factory sweep:";

const homes = [];
const newHome = () => {
  const home = mkdtempSync(join(tmpdir(), "host-check-engine-suite-"));
  homes.push(home);
  return home;
};
after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

const times = (lines, start) => lines.filter((line) => line.startsWith(start)).length;
const locks = (home) => readdirSync(stateDirOf(home, "o/r")).filter((name) => /lock/.test(name));

describe("factory run on a host that is set up", () => {
  async function start(env) {
    const seen = { read: [], lines: [], err: [], runs: 0, signals: [] };
    const code = await runFactoryRun({
      env: new Proxy(env, {
        get: (target, name) => (seen.read.push(name), target[name]),
      }),
      runner: () => ((seen.runs += 1), { status: 1, stdout: "", stderr: "" }),
      signals: { on: (name) => seen.signals.push(name), off: () => {} },
      out: (line) => seen.lines.push(line),
      err: (line) => seen.err.push(line),
    });
    return { ...seen, code };
  }

  it("exits 1 with one line before it reads anything, when the tool did not start it", async () => {
    for (const host of ["/made/up/host.json", ""]) {
      for (const starter of [undefined, "1", `0${process.ppid}`]) {
        const env = { ...ENV, [HOST]: host, ...(starter && { [STARTER]: starter }) };
        const got = await start(env);
        assert.equal(got.code, 1);
        assert.deepEqual([got.lines, got.runs, got.signals], [[], 0, []]);
        assert.equal(got.err.length, 1);
        assert.match(got.err[0], new RegExp(`${HOST} is set, and .* did not start this engine`));
        assert.doesNotMatch(got.err[0], /\//);
        assert.deepEqual([...new Set(got.read)], [HOST, STARTER]);
      }
    }
  });

  it("goes on when the tool started it, and asks nothing without the setting", async () => {
    const started = await start({ ...ENV, [HOST]: "/made/up", [STARTER]: String(process.ppid) });
    assert.ok(started.runs > 0 && started.signals.length === 2);
    const without = await start({ ...ENV, [STARTER]: "1" });
    assert.ok(without.runs > 0);
  });

  it("does so through the CLI", async () => {
    const err = [];
    const code = await main(["factory", "run", "--once"], {
      env: { ...ENV, [HOST]: "/made/up" },
      stdout: () => {},
      stderr: (line) => err.push(line),
      runner: () => assert.fail("a command"),
    });
    assert.deepEqual([code, err.length], [1, 1]);
  });
});

/** The engine in a process of its own, ended whatever a test does. */
async function engine(
  {
    once: isOnce = false,
    drain = "10m",
    plan = [refused("package")],
    checks = 1,
    stays = true,
    loses,
    fast,
    plans,
    late,
  },
  drive,
) {
  const home = newHome();
  const tool = standInTool(home, plan);
  const env = {
    PATH: process.env.PATH,
    ...ENV,
    [HOST]: join(home, "host.json"),
    [STARTER]: String(process.pid),
  };
  const given = {
    home,
    env,
    args: [...(isOnce ? ["--once"] : []), "--drain", drain],
    hostTool: tool.path,
    checks,
    stays,
    loses,
    fast,
    plans,
    late,
  };
  const child = spawn(process.execPath, [PROCESS, JSON.stringify(given)], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  child.stdout.on("data", (data) => (text += data));
  child.stderr.on("data", (data) => (text += data));
  const ended = once(child, "close");
  const lines = () => text.split("\n");
  const limit = AbortSignal.timeout(30_000);
  const shows = async (start) => {
    while (times(lines(), start) === 0) {
      assert.ok(!limit.aborted && child.exitCode === null, `no ${start} in:\n${text}`);
      await sleep(20);
    }
  };
  try {
    const leave = (name) => () => writeFileSync(join(home, name), "");
    await drive?.({ child, shows, lines, end: leave("end"), check: leave("check") });
    const late = sleep(30_000, "late", { ref: false });
    const got = await Promise.race([ended, late]);
    assert.notEqual(got, "late", text);
    return { code: got[0], lines: lines(), home, calls: tool.calls() };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

/** The labels that the engine put on the planned task when it moved it back. */
const movedBack = (lines) =>
  lines.flatMap((line) => /^task 8: .*labels\[\]=(factory:queued)/.exec(line)?.[1] ?? []);

/** Nothing of the engine's Claims or tasks is touched without the lease, and one line says so. */
function assertKept(lines) {
  const kept = "factory run: the Engine lease is lost or cannot be read: no Claim is released";
  assert.equal(times(lines, "drain: released"), 0);
  assert.deepEqual(movedBack(lines), []);
  assert.equal(times(lines, kept), 1);
}

for (const isOnce of [false, true]) {
  describe(`a failed package check, ${isOnce ? "with" : "without"} --once`, () => {
    it("drains: no new sweep, the running Stage goes on, and the exit is 1", async () => {
      const got = await engine({ once: isOnce }, async ({ shows, lines, end }) => {
        await shows(FAILED);
        await shows("stage: package");
        await sleep(200);
        assert.equal(times(lines(), "stage: cancelled"), 0);
        end();
      });
      assert.equal(got.code, 1);
      assert.equal(times(got.lines, FAILED), 1);
      assert.equal(times(got.lines, SWEPT), 1);
      assert.equal(times(got.lines, "stage: done"), 1);
      assert.equal(times(got.lines, DRAINING), 0);
      assert.equal(times(got.lines, "drain: released"), 0);
      assert.equal(times(got.lines, "factory run: stopped"), 1);
      assert.deepEqual(locks(got.home), []);
    });

    it("cuts the Stage after the drain time, and releases its Claim as stopped", async () => {
      const got = await engine({ once: isOnce, drain: "300ms", plans: true });
      assert.equal(got.code, 1);
      assert.equal(times(got.lines, "stage: cancelled"), 1);
      assert.equal(times(got.lines, "drain: released security Claim claim-7-1"), 1);
      assert.equal(times(got.lines, "drain: released plan Claim"), 1);
      assert.deepEqual(movedBack(got.lines), ["factory:queued"]);
    });

    for (const to of ["another", "unreadable"]) {
      it(`releases no Claim when the lease is ${to === "another" ? "another engine's" : to} by the end of the drain`, async () => {
        const given = { once: isOnce, drain: "300ms", plans: true, loses: { to } };
        const got = await engine(given);
        assert.equal(got.code, 1, got.lines.join("\n"));
        assert.equal(times(got.lines, "stage: cancelled"), 1);
        assertKept(got.lines);
      });
    }

    it("releases no Claim and moves no task after one Ctrl-C during that drain", async () => {
      const given = { once: isOnce, drain: "1s", plans: true, loses: { to: "another" } };
      const got = await engine(given, async ({ child, shows }) => {
        await shows(FAILED);
        child.kill("SIGINT");
        await shows(DRAINING);
      });
      assert.equal(got.code, 1, got.lines.join("\n"));
      assert.equal(times(got.lines, AT_ONCE), 0);
      assert.equal(times(got.lines, "plan: cancelled"), 1);
      assertKept(got.lines);
    });

    it("nor when the check fails during the drain of a Ctrl-C after the loss", async () => {
      const given = {
        once: isOnce,
        drain: "1s",
        plans: true,
        loses: { to: "another" },
        late: true,
      };
      const got = await engine(given, async ({ child, shows, check }) => {
        await shows("stage: waits");
        await shows(SWEPT);
        child.kill("SIGINT");
        await shows(DRAINING);
        check();
        await shows(FAILED);
      });
      assert.equal(got.code, 1, got.lines.join("\n"));
      assert.equal(times(got.lines, "plan: cancelled"), 1);
      assertKept(got.lines);
    });

    it("releases no Claim after a loss that only the keep-alive saw", async () => {
      const loses = { to: "another", back: true };
      const got = await engine({ once: isOnce, drain: "1s", plans: true, loses, fast: true });
      assert.equal(got.code, 1, got.lines.join("\n"));
      assert.equal(times(got.lines, "stage: the lease is back after a look"), 1);
      assertKept(got.lines);
    });

    it("counts a later signal as the first one", async () => {
      const got = await engine({ once: isOnce }, async ({ child, shows, lines, end }) => {
        await shows(FAILED);
        child.kill("SIGINT");
        await shows(DRAINING);
        await sleep(200);
        assert.equal(times(lines(), AT_ONCE), 0);
        assert.equal(times(lines(), "stage: cancelled"), 0);
        end();
      });
      assert.equal(got.code, 1);
      assert.equal(times(got.lines, "stage: done"), 1);
    });

    it("stops at once only at the second signal after it, with 130", async () => {
      const got = await engine({ once: isOnce }, async ({ child, shows }) => {
        await shows(FAILED);
        child.kill("SIGTERM");
        await shows(DRAINING);
        child.kill("SIGINT");
      });
      assert.equal(got.code, 130);
      assert.equal(times(got.lines, AT_ONCE), 1);
      assert.equal(times(got.lines, "stage: cancelled"), 1);
      assert.equal(times(got.lines, "drain: released"), 0);
    });

    it("exits 1 when the Stage ends at the same moment", async () => {
      const got = await engine({ once: isOnce, stays: false });
      assert.equal(got.code, 1);
      assert.equal(times(got.lines, "stage: done"), 1);
      assert.equal(times(got.lines, SWEPT), 1);
    });

    it("says so once, whatever fails after it", async () => {
      const got = await engine({ once: isOnce, checks: 2, stays: false });
      assert.equal(got.code, 1);
      assert.equal(times(got.lines, "stage: package"), 2);
      assert.equal(times(got.lines, FAILED), 1);
    });
  });
}

describe("which failures stop the engine", () => {
  it("goes on when the Consumer alone does not fit", async () => {
    const got = await engine({ once: true, plan: [refused("consumer")], stays: false });
    assert.equal(got.code, 0);
    assert.equal(times(got.lines, "stage: consumer"), 1);
    assert.equal(times(got.lines, FAILED), 0);
  });

  it("goes on after a check that passes", async () => {
    const got = await engine({ once: true, plan: [passed()], stays: false });
    assert.equal(got.code, 0);
    assert.equal(times(got.lines, "stage: passed"), 1);
    assert.equal(times(got.lines, FAILED), 0);
  });

  // Older than the check, and left as it was: a Ctrl-C asks for no lease before it releases.
  it("asks no lease at a Ctrl-C without a failed check", async () => {
    const given = { plan: [passed()], drain: "300ms", loses: { to: "another" } };
    const got = await engine(given, async ({ child, shows }) => {
      await shows("stage: passed");
      await sleep(100);
      child.kill("SIGINT");
    });
    assert.equal(got.code, 0, got.lines.join("\n"));
    assert.equal(times(got.lines, "drain: released security Claim claim-7-1"), 1);
    assert.equal(times(got.lines, "factory run: the Engine lease is lost or cannot be read"), 0);
  });

  it("stops at every other reason", async () => {
    const plans = [refused("clone"), passed({ package_root: "/made/up" }), { status: 1 }];
    for (const plan of plans) {
      const got = await engine({ once: true, plan: [plan], stays: false });
      assert.equal(got.code, 1);
      assert.equal(times(got.lines, FAILED), 1);
    }
  });
});

// The second sweep's clean-up is what runs when the check fails: the look at the
// host's settings file, between two records, is where the test makes it fail.
describe("a check that fails while a clean-up runs", () => {
  it("lets the clean-up end, and starts no further sweep", async () => {
    const home = newHome();
    const hostFile = join(home, "host.json");
    writeFileSync(hostFile, "{}");
    chmodSync(hostFile, 0o600);
    const confidentialDir = join(stateDirOf(home, "o/r"), "confidential");
    const record = (claim, more = {}) => {
      mkdirSync(join(confidentialDir, claim), { recursive: true, mode: 0o700 });
      writeFileSync(
        join(confidentialDir, claim, "record.json"),
        JSON.stringify({
          version: 1,
          source: 515151,
          key: `orchestrate:515151:${claim}`,
          issue: 7,
          head: "a".repeat(40),
          base: "b".repeat(40),
          harness: "claude-code",
          kit: "1.0.0",
          started_at: NOW,
          ...more,
        }),
      );
    };
    const delivered = {
      destination: 1,
      transfer_key: `sha256:${"a".repeat(64)}`,
      state: "cancelled",
      ended_at: NOW,
      plaintext_gone: true,
      handed_over: true,
    };
    const unadmitted = ["b1", "b2", "b3", "b4", "b5", "b6"];
    const env = {
      ...ENV,
      [HOST]: hostFile,
      [STARTER]: String(process.ppid),
    };
    const lines = [];
    let stage;
    let broke = false;
    let release;
    let leftWhenItBroke;
    const signals = { on: () => {}, off: () => {} };
    const code = await runFactoryRun({
      repo: "o/r",
      cwd: home,
      runner: wholeRunner(),
      env,
      clock: () => NOW,
      nonce: (issue, attempt) => `claim-${issue}-${attempt}`,
      signals,
      host: "alpha",
      home,
      pid: process.pid,
      uuid: () => "me",
      platform: "linux",
      sleep: (_, signal) => sleep(20, undefined, { signal }).catch(() => {}),
      pipelines: {
        security: ({ confidential }) =>
          new Promise((resolve) => {
            record("a1", delivered);
            for (const claim of unadmitted) record(claim);
            stage = confidential;
            release = resolve;
          }),
      },
      accounts: {
        look(path, info) {
          if (path === hostFile && stage !== undefined && !broke) {
            broke = true;
            leftWhenItBroke = unadmitted.filter((claim) =>
              existsSync(join(confidentialDir, claim)),
            );
            env[STARTER] = "1";
            stage.checkBefore().then(() => release());
          }
          return info;
        },
      },
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    });
    assert.equal(broke, true);
    assert.deepEqual(leftWhenItBroke, unadmitted, "it failed before the clean-up was done");
    assert.equal(code, 1, lines.join("\n"));
    assert.equal(times(lines, FAILED), 1);
    assert.equal(times(lines, SWEPT), 1, "no sweep after it");
    for (const claim of unadmitted) assert.ok(!existsSync(join(confidentialDir, claim)), claim);
  });
});

describe("a check that fails while the engine waits for its next sweep", () => {
  it("wakes it, and no clean-up and no sweep follow", async () => {
    const home = newHome();
    const hostFile = join(home, "host.json");
    writeFileSync(hostFile, "{}");
    chmodSync(hostFile, 0o600);
    const env = { ...ENV, [HOST]: hostFile, [STARTER]: String(process.ppid) };
    const lines = [];
    let failed = false;
    let looks = 0;
    const code = await runFactoryRun({
      repo: "o/r",
      cwd: home,
      runner: wholeRunner(),
      env,
      clock: () => NOW,
      nonce: (issue, attempt) => `claim-${issue}-${attempt}`,
      signals: { on: () => {}, off: () => {} },
      host: "alpha",
      home,
      pid: process.pid,
      uuid: () => "me",
      platform: "linux",
      // Only an abort ends a wait: nothing else wakes the engine here.
      sleep: (_, signal) => sleep(60_000, undefined, { signal }).catch(() => {}),
      pipelines: {
        async security({ confidential }) {
          // Work for a next clean-up, which would look at the settings file.
          mkdirSync(join(stateDirOf(home, "o/r"), "confidential"), { recursive: true });
          env[STARTER] = "1";
          await confidential.checkBefore();
          failed = true;
        },
      },
      accounts: {
        look(path, info) {
          if (failed) looks += 1;
          return info;
        },
      },
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    });
    assert.equal(code, 1, lines.join("\n"));
    assert.equal(looks, 0, "no clean-up after it");
    assert.equal(times(lines, SWEPT), 1);
  });
});

// An admitted run that waits to be handed over: the start's second pass checks for it.
describe("the check before a start hands anything over", () => {
  const WAITING = "claim-waiting";
  const openClaim = {
    engine: "orchestrate",
    claim: "cut7",
    stage: "security",
    attempt: 1,
    run: "901",
    expires: new Date(NOW + 3_600_000).toISOString().replace(/\.\d+Z$/, "Z"),
  };

  /** `factory run` over a made-up host; `during` runs while the tool is at its check. */
  async function started(plan, over = {}) {
    const { during, clock = () => NOW, fails = () => false, late = false, drainMs = 300 } = over;
    const stage = { cancelled: false };
    const world = withHost(makeWorld());
    const tool = toolIn(world.root, plan);
    const home = newHome();
    const run = join(stateDirOf(home, "o/r"), "confidential", WAITING);
    // With `late` the run waits only from the first Stage on, so that a sweep finds it.
    const wait = () => (
      mkdirSync(run, { recursive: true, mode: 0o700 }),
      writeFileSync(
        join(run, "record.json"),
        JSON.stringify({
          version: 1,
          source: 515151,
          key: `orchestrate:515151:${WAITING}`,
          issue: 7,
          head: "a".repeat(40),
          base: "b".repeat(40),
          harness: "claude-code",
          kit: "1.0.0",
          started_at: NOW,
          destination: 1,
          transfer_key: `sha256:${"a".repeat(64)}`,
          state: "cancelled",
          ended_at: NOW,
          plaintext_gone: true,
          package: { result: resultOf(), after: "passed" },
        }),
      )
    );
    if (!late) wait();
    const lines = [];
    const commands = [];
    const under = wholeRunner((_, ...command) => commands.push(command.join(" ")), {
      // A Claim left open would pause the task, and no Stage would start.
      ...(late ? { queued: 8 } : { openClaim }),
    });
    const refuses = { status: 1, stdout: "", stderr: "made up" };
    const runner = (cmd, args, ...rest) => (fails(args) ? refuses : under(cmd, args, ...rest));
    runner.start = under.start;
    const signals = new EventEmitter();
    const running = runFactoryRun({
      repo: "o/r",
      cwd: home,
      once: !late,
      drainMs,
      runner,
      env: { ...ENV, [HOST]: world.at("host.json"), [STARTER]: String(process.ppid) },
      clock,
      nonce: (issue, attempt) => `claim-${issue}-${attempt}`,
      signals,
      host: "alpha",
      home,
      pid: process.pid,
      uuid: () => "me",
      platform: "linux",
      // Only the drain's limit keeps its length: every other wait is short.
      sleep: (ms, signal) => sleep(ms === drainMs ? ms : 20, undefined, { signal }).catch(() => {}),
      pipelines: {
        // With `late` the Stage runs until it is cancelled.
        security: late
          ? ({ signal }) => {
              wait();
              return new Promise((resolve) =>
                signal.addEventListener("abort", () => ((stage.cancelled = true), resolve({}))),
              );
            }
          : async () => ({}),
        ...(late
          ? {
              plan: ({ signal }) =>
                new Promise((resolve) => signal.addEventListener("abort", () => resolve({}))),
            }
          : {}),
      },
      accounts: accountsOf(world.root),
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    });
    let code;
    try {
      if (during) {
        await until(() => tool.calls().length === 1).catch((error) => {
          throw new Error(`${error.message}: ${lines.join("\n")}`);
        });
        await during(signals, lines);
      }
      code = await running;
    } finally {
      // An engine that a failed step left running ends at the second signal.
      if (code === undefined) {
        signals.emit("SIGINT");
        signals.emit("SIGINT");
      }
    }
    const record = JSON.parse(readFileSync(join(run, "record.json"), "utf8"));
    const handed = existsSync(world.at("spool", requestName(`orchestrate:515151:${WAITING}`)));
    assert.equal(record.handed_over === true, handed);
    return { code, lines, commands, handed, home, stage, calls: tool.calls() };
  }

  const released = "restart: released security Claim cut7 on #7 (engine-restart)";
  const movedIn = (commands) =>
    commands.filter((command) => /issues\/8\/labels.*labels\[\]=factory:queued/.test(command))
      .length;
  const cleaned = (commands) => commands.some((command) => command.startsWith("docker "));

  it("hands over after a check that passes", async () => {
    const got = await started([follows()]);
    assert.equal(got.code, 0, got.lines.join("\n"));
    assert.equal(got.handed, true);
    assert.deepEqual(
      got.calls.map(({ args }) => args),
      [["check"]],
    );
  });

  it("that fails: nothing is handed over, the rest of the start follows, and no sweep", async () => {
    const got = await started([refused("package")]);
    assert.equal(got.code, 1, got.lines.join("\n"));
    assert.equal(got.handed, false);
    assert.equal(times(got.lines, "Confidential audit: the package check failed: package."), 1);
    assert.equal(times(got.lines, FAILED), 1);
    assert.equal(times(got.lines, released), 1);
    assert.ok(cleaned(got.commands), "the engine's own clean-up of sandboxes");
    assert.equal(times(got.lines, SWEPT), 0);
    assert.equal(times(got.lines, "factory run: stopped"), 1);
    assert.deepEqual(locks(got.home), []);
  });

  it("hands nothing over when a stop comes during it", async () => {
    const got = await started([{ ...follows(), delay: 1000 }], {
      during: (signals) => signals.emit("SIGINT"),
    });
    assert.equal(got.code, 0, got.lines.join("\n"));
    assert.equal(got.handed, false);
    assert.equal(times(got.lines, SWEPT), 0);
  });

  /** A sweep's clean-up finds the run, its check fails, and the lease is lost meanwhile. */
  function lostInASweep(over = {}) {
    let lost = false;
    let now = NOW;
    let readsAfter = 0;
    return started([{ ...refused("package"), delay: 1000 }], {
      late: true,
      clock: () => now,
      fails: (args) => {
        const refuse = lost && args.includes("number=1");
        if (refuse) readsAfter += 1;
        return refuse;
      },
      ...over,
      during: async (signals, lines) => {
        lost = true;
        now += 3_600_000;
        await over.during?.(signals, lines);
      },
    }).then((got) => ({ ...got, readsAfter }));
  }

  it("drains without renewing or releasing when the lease is lost with the failed check", async () => {
    const got = await lostInASweep();
    assert.equal(got.code, 1, got.lines.join("\n"));
    assert.equal(times(got.lines, FAILED), 1);
    assert.equal(times(got.lines, "factory run: the Engine lease is about to lapse"), 1);
    assert.equal(got.stage.cancelled, true, "the drain cut the Stage at its limit");
    assert.equal(got.readsAfter, 1, "nothing renews the lost lease");
    assert.equal(times(got.lines, "drain: released"), 0);
    assert.equal(movedIn(got.commands), 0);
    assert.equal(times(got.lines, "factory run: the Engine lease is lost or cannot be read"), 1);
  });

  it("still takes both signals during that drain", async () => {
    const got = await lostInASweep({
      // Not the length of a poll, which is shortened.
      drainMs: 90_000,
      during: async (signals, lines) => {
        await until(() => times(lines, "factory run: the Engine lease is about to lapse") === 1);
        signals.emit("SIGINT");
        assert.equal(times(lines, DRAINING), 1);
        signals.emit("SIGINT");
      },
    });
    assert.equal(got.code, 130, got.lines.join("\n"));
    assert.equal(got.stage.cancelled, true);
    assert.equal(times(got.lines, AT_ONCE), 1);
    assert.equal(times(got.lines, "drain: released"), 0);
    assert.equal(movedIn(got.commands), 0);
  });

  it("hands nothing over when the lease is lost during it", async () => {
    let lost = false;
    let now = NOW;
    const got = await started([{ ...follows(), delay: 1000 }], {
      clock: () => now,
      // The lease cannot be renewed, and by then it is about to lapse.
      fails: (args) => lost && args.includes("number=1"),
      during: () => ((lost = true), (now += 3_600_000)),
    });
    assert.equal(got.code, 1, got.lines.join("\n"));
    assert.equal(got.handed, false);
    assert.equal(times(got.lines, "factory run: the Engine lease is about to lapse"), 1);
  });
});
