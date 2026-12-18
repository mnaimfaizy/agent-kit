// Contract for `agent-kit stage build` (cli/src/stage/build.mjs): the factory-mode Chief of
// Staff Stage the engine's Launcher runs (ADRs 0039 and 0040). The Snapshot goes in read-only,
// the Outbox is written by the agent and read by the host while the run is going, and the
// sandbox holds no GitHub token. The sandbox drivers are mountless, so both are copies
// through the driver (cli/src/stage/factory-live.mjs).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { tarOf } from "../cli/src/deep-scan/tar.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { StepFailed } from "../cli/src/deep-scan/steps.mjs";
import { runStage } from "../cli/src/stage.mjs";
import {
  createLiveLink,
  outboxFiles,
  readTree,
  snapshotTar,
} from "../cli/src/stage/factory-live.mjs";
import {
  MAX_OUTBOX_FILE_BYTES,
  MAX_SNAPSHOT_BYTES,
  prepareScript,
  sandboxBrief,
} from "../cli/src/stage/build.mjs";
import { IDENTITY } from "../cli/src/stage/implement.mjs";
import {
  fakeTimers,
  makeRepo,
  REAL_KEY,
  spawnAsyncFor,
  spawnFor,
  shimCalls,
  tarEntries,
} from "./cli-deep-scan-fixtures.mjs";
import { stageHost } from "./cli-stage-fixtures.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "stage-build-test-"));
const outboxTar = (files) =>
  tarOf([
    { path: ".", dir: true },
    ...Object.entries(files).map(([name, text]) => ({ path: name, data: Buffer.from(text) })),
  ]);
const modeOf = (tar, name) => {
  for (let o = 0; o + 512 <= tar.length;) {
    const h = tar.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const n = h.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(h.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim(), 8);
    if (n === name) return parseInt(h.subarray(100, 108).toString("utf8").replace(/\0.*$/s, ""), 8);
    o += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
};

/** A driver that records what it is asked and answers the Outbox read from `outbox`. */
function fakeDriver(state) {
  const calls = [];
  return {
    calls,
    async copyIn(tar) {
      calls.push(["copyIn", tar]);
    },
    async exec(script, opts) {
      calls.push(["exec", script, opts]);
      return state.execStatus ? { status: state.execStatus(script, opts) } : { status: 0 };
    },
    async carryOut(script) {
      calls.push(["carryOut", script]);
      const skip = new Set([...script.matchAll(/--exclude=(\S+)/g)].map((m) => m[1]));
      return {
        data: outboxTar(
          Object.fromEntries(Object.entries(state.outbox).filter(([n]) => !skip.has(n))),
        ),
      };
    },
  };
}

describe("the factory-mode Stage's live link", () => {
  it("copies the Snapshot in read-only, and makes the Outbox writable", async () => {
    const snapshotDir = scratch();
    const outboxDir = scratch();
    mkdirSync(join(snapshotDir, "delegations"));
    writeFileSync(join(snapshotDir, "task.json"), '{"issue":1}');
    writeFileSync(join(snapshotDir, "delegations", "d1.bundle"), "bundle");
    const driver = fakeDriver({ outbox: {} });
    const link = createLiveLink({ driver, snapshotDir, outboxDir, timers: fakeTimers(), out() {} });
    await link.prepare();
    const tar = driver.calls.find(([k]) => k === "copyIn")[1];
    const names = tarEntries(tar).map((e) => e.name);
    assert.ok(names.includes("agent-kit/snapshots/1/task.json"));
    assert.ok(names.includes("agent-kit/snapshots/1/delegations/d1.bundle"));
    for (const name of ["agent-kit/snapshots/1/task.json", "agent-kit/snapshots/1/delegations/"]) {
      assert.equal(modeOf(tar, name) & 0o222 & ~0o200, 0, `${name} is writable by group or others`);
    }
    const scripts = driver.calls.filter(([k]) => k === "exec").map(([, s]) => s);
    assert.ok(
      scripts.some((s) => /chmod -R a-w\S* \/agent-kit\/snapshots\/1/.test(s)),
      scripts.join("\n"),
    );
    assert.ok(
      scripts.some((s) => /ln -sfn \/agent-kit\/snapshots\/1 \/agent-kit\/snapshot\b/.test(s)),
    );
    assert.ok(scripts.some((s) => /chmod 1777 \/agent-kit\/outbox/.test(s)));
  });

  it("throws before the agent when the first root link script fails", async () => {
    const snapshotDir = scratch();
    writeFileSync(join(snapshotDir, "task.json"), "{}");
    const driver = fakeDriver({ outbox: {}, execStatus: (s) => (/ln -sfn/.test(s) ? 1 : 0) });
    const link = createLiveLink({
      driver,
      snapshotDir,
      outboxDir: scratch(),
      timers: fakeTimers(),
      out() {},
    });
    await assert.rejects(link.prepare(), /first Snapshot could not be put in place/);
  });

  it("throws before the agent when the first Snapshot is over the cap", async () => {
    const snapshotDir = scratch();
    writeFileSync(join(snapshotDir, "big.bin"), Buffer.alloc(MAX_SNAPSHOT_BYTES + 1));
    const driver = fakeDriver({ outbox: {} });
    const link = createLiveLink({
      driver,
      snapshotDir,
      outboxDir: scratch(),
      timers: fakeTimers(),
      out() {},
    });
    await assert.rejects(link.prepare(), /first Snapshot could not be put in place/);
    assert.ok(!driver.calls.some(([k]) => k === "copyIn"));
  });

  it("re-copies the Snapshot only when the engine rewrote it", async () => {
    const snapshotDir = scratch();
    writeFileSync(join(snapshotDir, "task.json"), "1");
    const driver = fakeDriver({ outbox: {} });
    const link = createLiveLink({
      driver,
      snapshotDir,
      outboxDir: scratch(),
      timers: fakeTimers(),
      out() {},
    });
    await link.prepare();
    await link.pump();
    assert.equal(driver.calls.filter(([k]) => k === "copyIn").length, 1);
    writeFileSync(join(snapshotDir, "task.json"), "2");
    await link.pump();
    const copies = driver.calls.filter(([k]) => k === "copyIn");
    assert.equal(copies.length, 2);
    assert.ok(tarEntries(copies[1][1]).some((e) => e.name === "agent-kit/snapshots/2/task.json"));
  });

  it("makes an Outbox entry readable on the host while the run is going, whole and in order", async () => {
    const outboxDir = scratch();
    const state = { outbox: { "1-push.json": '{"kind":"push"}', "1-work.bundle": "BUNDLE" } };
    const timers = fakeTimers();
    const link = createLiveLink({
      driver: fakeDriver(state),
      snapshotDir: scratch(),
      outboxDir,
      timers,
      pumpMs: 2000,
      out() {},
    });
    await link.prepare();
    link.start();
    // The agent is still running: pump twice and the entry is on the host.
    timers.fire(2000);
    await new Promise((r) => setImmediate(r));
    assert.equal(
      existsSync(join(outboxDir, "1-push.json")),
      false,
      "a file seen once may be half written",
    );
    timers.fire(2000);
    await new Promise((r) => setImmediate(r));
    assert.equal(readFileSync(join(outboxDir, "1-push.json"), "utf8"), '{"kind":"push"}');
    assert.equal(readFileSync(join(outboxDir, "1-work.bundle"), "utf8"), "BUNDLE");
    await link.finish();
  });

  it("reads once more when the agent has exited, and never replaces a file it wrote", async () => {
    const outboxDir = scratch();
    const state = { outbox: { "1-result.json": '{"kind":"result"}' } };
    const link = createLiveLink({
      driver: fakeDriver(state),
      snapshotDir: scratch(),
      outboxDir,
      timers: fakeTimers(),
      out() {},
    });
    await link.prepare();
    await link.finish();
    assert.equal(readFileSync(join(outboxDir, "1-result.json"), "utf8"), '{"kind":"result"}');
    state.outbox["1-result.json"] = "CHANGED";
    await link.finish();
    assert.equal(readFileSync(join(outboxDir, "1-result.json"), "utf8"), '{"kind":"result"}');
  });

  it("refuses what the agent could use to reach outside the Outbox", () => {
    const tar = tarOf([
      { path: "ok.json", data: Buffer.from("{}") },
      { path: "link.json", link: "/etc/passwd" },
      { path: "sub/inner.json", data: Buffer.from("{}") },
      { path: "..x", data: Buffer.from("{}") },
    ]);
    const { files, refused } = outboxFiles(tar);
    assert.deepEqual(
      files.map((f) => f.name),
      ["ok.json"],
    );
    assert.ok(refused.some((r) => r.name === "link.json" && r.why === "not a plain file"));
  });

  it("runs the Snapshot and Outbox setup as root, and says why when it fails, once per reason", async () => {
    const state = { outbox: {}, execStatus: (script, opts) => (opts?.user === "root" ? 1 : 0) };
    const snapshotDir = scratch();
    writeFileSync(join(snapshotDir, "task.json"), "{}");
    const out = [];
    const driver = fakeDriver(state);
    const link = createLiveLink({
      driver,
      snapshotDir,
      outboxDir: scratch(),
      timers: fakeTimers(),
      out: (l) => out.push(l),
    });
    await assert.rejects(link.prepare(), (e) => e instanceof StepFailed);
    assert.ok(driver.calls.filter(([k]) => k === "exec").every(([, , o]) => o.user === "root"));
    // The same failure again is not said twice; a different one still is.
    writeFileSync(join(snapshotDir, "task.json"), '{"n":1}');
    state.execStatus = () => 0;
    await link.pump();
    state.execStatus = (script) => (script.includes("ln -sfn") ? 1 : 0);
    writeFileSync(join(snapshotDir, "task.json"), '{"n":2}');
    await link.pump();
    writeFileSync(join(snapshotDir, "task.json"), '{"n":3}');
    await link.pump();
    assert.equal(out.filter((l) => /could not be put in place/.test(l)).length, 1);
  });

  describe("refuses a whole read whose header size no tar writes", () => {
    /** A tar of `ok.json` then `bad.json`, the second's size field set to `size`, its type to `type`. */
    const withSize = (size, type = "0") => {
      const tar = tarOf([
        { path: "ok.json", data: Buffer.from("{}") },
        { path: "bad.json", data: Buffer.from("{}") },
      ]);
      const h = tar.subarray(1024, 1536);
      h.write(`${size}\0`.padEnd(12, "\0"), 124, "latin1");
      h.write(type, 156, "latin1");
      return tar;
    };
    for (const [what, tar] of [
      ["a negative size on a file", withSize("-1000")],
      ["a negative size on a PAX header", withSize("-1000", "x")],
      ["a size that is not octal", withSize("9z")],
      ["a size past the end of the read", withSize("77777")],
    ]) {
      it(what, () => {
        const { files, refused } = outboxFiles(tar);
        assert.deepEqual(files, []);
        assert.deepEqual(
          refused.map((r) => `${r.name}:${r.why}`),
          ["bad.json:malformed"],
        );
      });
    }
  });

  it("says which reason refused an Outbox entry", () => {
    const { refused } = outboxFiles(
      tarOf([
        { path: "huge.bundle", data: Buffer.alloc(MAX_OUTBOX_FILE_BYTES + 1) },
        { path: "link.json", link: "/etc/passwd" },
      ]),
    );
    assert.deepEqual(refused.map((r) => `${r.name}:${r.why}`).sort(), [
      "huge.bundle:cap",
      "link.json:not a plain file",
    ]);
  });

  it("warns once per refusal reason, with the cap named when that is the reason", async () => {
    const state = { outbox: { "huge.bundle": "x".repeat(MAX_OUTBOX_FILE_BYTES + 1) } };
    const out = [];
    const link = createLiveLink({
      driver: fakeDriver(state),
      snapshotDir: scratch(),
      outboxDir: scratch(),
      timers: fakeTimers(),
      out: (l) => out.push(l),
    });
    await link.prepare();
    await link.pump();
    state.outbox["huge2.bundle"] = "x".repeat(MAX_OUTBOX_FILE_BYTES + 1);
    await link.pump();
    const lines = out.filter((l) => /refused/.test(l));
    assert.equal(lines.length, 1, out.join(", "));
    assert.match(lines[0], /over the Outbox cap/);
    assert.doesNotMatch(lines[0], /not a plain file/);
  });

  it("delivers a result entry that follows a file over the per-file cap, pump after pump", async () => {
    const outboxDir = scratch();
    const state = { outbox: { "2-work.bundle": "x".repeat(MAX_OUTBOX_FILE_BYTES + 1) } };
    const driver = fakeDriver(state);
    const link = createLiveLink({
      driver,
      snapshotDir: scratch(),
      outboxDir,
      timers: fakeTimers(),
      out() {},
    });
    await link.prepare();
    await link.pump();
    state.outbox["2-result.json"] = '{"kind":"result"}';
    await link.pump();
    await link.pump();
    assert.equal(readFileSync(join(outboxDir, "2-result.json"), "utf8"), '{"kind":"result"}');
    assert.ok(!existsSync(join(outboxDir, "2-work.bundle")));
    const reads = driver.calls.filter(([k]) => k === "carryOut");
    assert.match(reads.at(-1)[1], /--exclude=2-work\.bundle/);
  });

  it("counts only what is still to be delivered against the Outbox cap", async () => {
    const big = Buffer.alloc(100 * 1024 * 1024);
    const tar = tarOf([
      ...[1, 2, 3].map((n) => ({ path: `${n}-a.bundle`, data: big })),
      { path: "4-result.json", data: Buffer.from("{}") },
    ]);
    // The one that would pass the total is refused; the small result after it still fits.
    const first = outboxFiles(tar);
    assert.deepEqual(
      first.refused.map((r) => r.name),
      ["3-a.bundle"],
    );
    assert.ok(first.files.some((f) => f.name === "4-result.json"));
    const later = outboxFiles(tar, new Set(["1-a.bundle", "2-a.bundle", "3-a.bundle"]));
    assert.deepEqual(
      later.files.map((f) => f.name),
      ["4-result.json"],
    );
    assert.deepEqual(later.refused, []);
  });

  it("leaves the files already delivered out of the next Outbox read", async () => {
    const state = { outbox: { "1-result.json": "{}" } };
    const driver = fakeDriver(state);
    const link = createLiveLink({
      driver,
      snapshotDir: scratch(),
      outboxDir: scratch(),
      timers: fakeTimers(),
      out() {},
    });
    await link.prepare();
    await link.pump();
    await link.pump();
    await link.pump();
    const reads = driver.calls.filter(([k]) => k === "carryOut").map(([, c]) => c);
    // GNU tar ignores (and exits 2 on) an option after the `.` operand.
    assert.ok(reads.at(-1).includes("--exclude=1-result.json"), reads.at(-1));
    assert.ok(reads.at(-1).endsWith(" ."), reads.at(-1));
    assert.ok(reads.at(-1).indexOf("--exclude=") < reads.at(-1).lastIndexOf(" ."), reads.at(-1));
  });

  it("counts a Delegation's bundles apart from the Snapshot's facts", () => {
    const dir = scratch();
    mkdirSync(join(dir, "delegations"));
    writeFileSync(join(dir, "snapshot.json"), "12345");
    writeFileSync(join(dir, "delegations", "d1.bundle"), Buffer.alloc(40));
    assert.equal(readTree(dir, 10, 100).length, 2);
    assert.equal(readTree(dir, 10, 30), null);
    assert.equal(readTree(dir, 4, 100), null);
  });

  it("gives the agent the sandbox's paths and no host path in its brief", () => {
    const win = "C:\\run\\outbox";
    const brief = `/orchestrate --factory /home/x/run/snapshot\n\nYour Outbox is ${win}.\n`;
    const text = sandboxBrief(brief, { snapshotDir: "/home/x/run/snapshot", outboxDir: win });
    assert.match(text, /--factory \/agent-kit\/snapshot\n/);
    assert.match(text, /Outbox is \/agent-kit\/outbox\./);
    assert.ok(!text.includes("/home/x") && !text.includes("C:"));
  });

  it("snapshotTar names one generation", () => {
    const names = tarEntries(snapshotTar([{ path: "a/b.txt", data: Buffer.from("x") }], 3))
      .filter((e) => e.type === "0")
      .map((e) => e.name);
    assert.deepEqual(names, ["agent-kit/snapshots/3/a/b.txt"]);
  });
});

/** `agent-kit stage build` in this process, as the Launcher runs it, on the shared fake host. */
async function runBuild({ host, signals = new EventEmitter(), onSpawn, options = {} } = {}) {
  const dir = makeRepo({ committed: { "src/app.js": "app code\n" }, adopted: false }).valueOf();
  const work = scratch();
  const snapshotDir = join(work, "snapshot");
  const outboxDir = join(work, "outbox");
  mkdirSync(snapshotDir);
  mkdirSync(outboxDir);
  writeFileSync(join(snapshotDir, "task.json"), '{"stage":"build"}');
  writeFileSync(join(work, "brief.md"), "/orchestrate --factory snapshot\n");
  const out = [];
  const err = [];
  const calls = [];
  const envs = [];
  const h = host ?? stageHost();
  const code = await runStage({
    cwd: dir,
    runner: runnerFor("deep-scan", {
      spawn: spawnFor(h, calls, envs),
      spawnAsync: spawnAsyncFor(h, calls, onSpawn, envs),
    }),
    stage: "build",
    factory: true,
    briefPath: join(work, "brief.md"),
    snapshotDir,
    outboxDir,
    transcriptPath: join(work, "session.log"),
    errorLogPath: join(work, "cli.log"),
    provingRun: true,
    platform: h.platform,
    env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
    signals,
    modelApi: "http://127.0.0.1:9",
    timers: fakeTimers(),
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    ...options,
  });
  return {
    code,
    out: out.join("\n"),
    err: err.join("\n"),
    calls,
    envs,
    host: h,
    outboxDir,
    snapshotDir,
  };
}

describe("agent-kit stage build", () => {
  const outboxAnswer = (files) => ({
    "~tar -c -f - -C /agent-kit/outbox .": {
      status: 0,
      base64: outboxTar(files).toString("base64"),
    },
  });

  it("runs the Chief of Staff with the Snapshot read-only and the Outbox out on the host", async () => {
    const res = await runBuild({
      host: stageHost({
        extra: outboxAnswer({ "1-result.json": '{"kind":"result","result":"done"}' }),
      }),
    });
    assert.equal(res.code, 0, `${res.out}\n${res.err}`);
    assert.equal(
      readFileSync(join(res.outboxDir, "1-result.json"), "utf8"),
      '{"kind":"result","result":"done"}',
    );
    const docker = shimCalls(res.host).filter(([cli]) => cli === "docker");
    const copyIns = docker.filter((a) => a.includes("-x") && a.includes("-i"));
    assert.ok(copyIns.length >= 3);
    const text = JSON.stringify(docker);
    assert.match(text, /chmod -R a-w\S* \/agent-kit\/snapshots\/1/);
    assert.match(text, /chmod 1777 \/agent-kit\/outbox/);
    assert.match(res.out, /Outbox: copied out/);
  });

  it("on a Docker runtime runs every step of the build Stage as uid 1000, the id -u check included", async () => {
    const res = await runBuild({
      host: stageHost({
        extra: outboxAnswer({ "1-result.json": '{"kind":"result","result":"done"}' }),
      }),
    });
    assert.equal(res.code, 0, `${res.out}\n${res.err}`);
    const execs = shimCalls(res.host)
      .filter(([cli, verb]) => cli === "docker" && verb === "exec")
      .map((a) => a.slice(1).filter((x) => typeof x === "string"));
    const idCheck = execs.find((a) => a.at(-1) === "id -u");
    assert.ok(idCheck, "the Stage checked the harness user");
    assert.equal(idCheck[idCheck.indexOf("--user") + 1], "1000:1000");
    const agent = execs.find((a) => a.at(-1)?.includes("--bare"));
    assert.equal(agent[agent.indexOf("--user") + 1], "1000:1000");
    assert.ok(
      execs.some((a) => a.includes("0:0") && /getent passwd 1000/.test(a.at(-1))),
      "uid 1000 got its home",
    );
    const identity = execs.find((a) => /git config --global user\.name/.test(a.at(-1)));
    assert.ok(identity, "the Stage set the sandbox's git identity before the agent");
    assert.equal(identity[identity.indexOf("--user") + 1], "1000:1000");
    assert.ok(execs.indexOf(identity) < execs.indexOf(agent));
  });

  it("refuses a root harness user, tears the sandbox down and never starts the agent", async () => {
    const res = await runBuild({
      host: stageHost({ extra: { "~id -u": { status: 0, stdout: "0\n" } } }),
    });
    assert.equal(res.code, 1, `${res.out}\n${res.err}`);
    assert.match(`${res.out}\n${res.err}`, /runs as root/);
    const docker = shimCalls(res.host).filter(([cli]) => cli === "docker");
    assert.ok(!JSON.stringify(docker).includes("--bare"), "the agent was started");
    // No Outbox was made, so none is read and no Live link warning joins the refusal.
    assert.ok(!JSON.stringify(docker).includes("-C /agent-kit/outbox"), "the Outbox was read");
    assert.doesNotMatch(
      `${res.out}
${res.err}`,
      /Live link/,
    );
    assert.ok(
      docker.some((a) => a.includes("rm") && a.includes("--volumes")),
      "sandbox removed",
    );
  });

  it("prints why and exits 1 when the sandbox's Outbox folder cannot be made", async () => {
    const res = await runBuild({
      host: stageHost({
        extra: {
          "~mkdir -p /agent-kit/outbox": { status: 1, stderr: "mkdir: read-only file system" },
        },
      }),
    });
    assert.equal(
      res.code,
      1,
      `${res.out}
${res.err}`,
    );
    assert.match(
      `${res.out}
${res.err}`,
      /FAILED {2}the sandbox's Outbox folder could not be made: mkdir: read-only file system/,
    );
    assert.ok(!JSON.stringify(shimCalls(res.host)).includes("--bare"), "the agent was started");
  });

  it("never starts the agent when the first Snapshot cannot be put in place", async () => {
    const res = await runBuild({
      host: stageHost({ extra: { "~ln -sfn": { status: 1, stderr: "ln: not found" } } }),
    });
    assert.equal(
      res.code,
      1,
      `${res.out}
${res.err}`,
    );
    assert.match(
      `${res.out}
${res.err}`,
      /first Snapshot could not be put in place/,
    );
    assert.ok(!JSON.stringify(shimCalls(res.host)).includes("--bare"), "the agent was started");
  });

  it("runs the agent when the harness user is not root", async () => {
    const res = await runBuild({
      host: stageHost({ extra: { "~id -u": { status: 0, stdout: "1000\n" } } }),
    });
    assert.equal(res.code, 0, `${res.out}\n${res.err}`);
    assert.ok(JSON.stringify(shimCalls(res.host)).includes("--bare"), "the agent did not start");
  });

  it("puts no GitHub token in the sandbox, and mounts no host path", async () => {
    const res = await runBuild({
      host: stageHost(),
      options: {
        env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
      },
    });
    assert.equal(res.code, 0, `${res.out}\n${res.err}`);
    // What reached the sandbox is in the docker calls; the host's own environment is not.
    const sandboxSide = JSON.stringify(shimCalls(res.host));
    for (const name of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_PAT", "ghp_", "github_pat_"]) {
      assert.ok(!sandboxSide.includes(name), `${name} reached the sandbox`);
    }
    for (const env of res.envs) {
      for (const name of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_PAT"]) {
        assert.ok(!Object.hasOwn(env, name), `${name} is in a spawned command's environment`);
      }
    }
    const runs = shimCalls(res.host).filter(([cli, verb]) => cli === "docker" && verb === "run");
    for (const run of runs) {
      assert.ok(
        !run.some((a) => a === "-v" || a === "--volume" || String(a).startsWith("--mount")),
      );
    }
  });

  it("refuses a GitHub token in its environment, as every Stage does", async () => {
    const res = await runBuild({
      options: { env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_TOKEN: "ghp_x" } },
    });
    assert.equal(res.code, 1);
    assert.match(res.err, /REFUSED/);
  });

  it("is a usage error without the engine's folders, or outside factory mode", async () => {
    for (const options of [
      { snapshotDir: undefined },
      { outboxDir: undefined },
      { factory: false },
    ]) {
      const res = await runBuild({ options });
      assert.equal(res.code, 2, res.err);
    }
  });

  it("takes no result file and no folders on another Stage", async () => {
    const res = await runBuild({ options: { stage: "plan", factory: undefined } });
    assert.equal(res.code, 2);
    assert.match(res.err, /stage plan/);
  });

  it("is torn down on an interrupt, and the engine reads the Outbox as it stands", async () => {
    const signals = new EventEmitter();
    const res = await runBuild({
      signals,
      host: stageHost({
        extra: {
          ...outboxAnswer({ "1-delegate.json": '{"kind":"delegate"}' }),
          "~--bare": { hang: true },
        },
      }),
      onSpawn: (cmd, args, child) => {
        if (cmd === "docker" && args.at(-1)?.includes?.("--bare")) {
          child.stdout.once("data", () => signals.emit("SIGTERM"));
        }
      },
    });
    assert.equal(res.code, 143, `${res.out}\n${res.err}`);
    const docker = shimCalls(res.host).filter(([cli]) => cli === "docker");
    assert.ok(
      docker.some((a) => a.includes("rm") && a.includes("--volumes")),
      "the sandbox is removed",
    );
  });
});

describe("the build Stage's git identity", () => {
  it("is the implement Stage's, so what the Chief of Staff commits passes the bundle check", () => {
    const home = scratch();
    const run = (...args) =>
      spawnSync("git", args, { env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
    const made = spawnSync("sh", ["-c", prepareScript()], {
      env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
    });
    assert.equal(made.status, 0, String(made.stderr));
    assert.equal(run("config", "--global", "user.name").stdout.toString().trim(), IDENTITY.name);
    assert.equal(run("config", "--global", "user.email").stdout.toString().trim(), IDENTITY.email);
  });
});
