// The two commands and a starter that is gone. Without the variable, `factory
// run` does what it did before the variable existed: the calls, files and lines
// below were recorded then.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, openSync, closeSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { ENGINE_ENV, memoryFs, recordRun, standInRunner } from "./factory-run-record-fixtures.mjs";

const PUBLISHER = fileURLToPath(new URL("host-starter-publisher-child.mjs", import.meta.url));

const QUERY = "run gh api graphql -f query=…";
const COMMENTS = "run gh api -X PATCH repos/o/r/issues/comments/500 --input <temp>";
const ISSUES = "run gh api repos/o/r/issues?state=open&per_page=100 --paginate --slurp";
const PERMISSION = "run gh api repos/o/r/collaborators/dev-user/permission --jq .permission";
const LOCK = "/nowhere/.agent-kit/factory/o/r";
const START = [
  "out agent-kit factory run <version>",
  "out Orchestrate engine (preview): not yet proven on a second Consumer (docs/factory/engine.md).",
  "run gh api -i user",
  "run gh api user/repos?per_page=100 --paginate --slurp",
  "run gh api repos/o/r/actions/variables?per_page=1",
  `fs mkdir ${LOCK}`,
  `fs write ${LOCK}/engine.lock`,
  ISSUES,
  PERMISSION,
  QUERY,
  "run gh api -X POST repos/o/r/issues/1/comments --input <temp>",
  ISSUES,
  PERMISSION,
  QUERY,
  "run sbx version",
  "run docker info --format {{json .}}",
  "run docker ps -aq --filter label=agent-kit.deep-scan",
  QUERY,
];
const SWEEP = [
  "out notice: no Run Record will be kept: AGENT_KIT_RECORDS_SINK is not set",
  ISSUES,
  PERMISSION,
  QUERY,
  COMMENTS,
  "run gh api repos/o/r/actions/variables/AGENT_KIT_FACTORY_ENABLED --jq .value",
  "run gh api repos/o/r --jq .default_branch",
  "run gh api -H Accept: application/vnd.github.raw repos/o/r/contents/.github/factory/config.json?ref=main",
  "run gh api repos/o/r/actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS",
  "run gh api --method GET -H X-GitHub-Api-Version: 2022-11-28 repos/o/r/contents/.github/agent-kit?ref=main",
  QUERY,
  "out factory sweep: 0 actions, 0 failed",
];
const END = [COMMENTS, `fs rm ${LOCK}/engine.lock`, "out factory run: stopped"];
const DRAINING =
  "out factory run: draining: no new Claims; running Stages finish up to the drain time (Ctrl-C again stops at once)";
const AT_ONCE = "out factory run: stopping at once";

const short = (record) =>
  record.map((entry) =>
    entry
      .join(" ")
      .replace(/query=query\([\s\S]*/, "query=…")
      .replace(/^out agent-kit factory run \S+$/, "out agent-kit factory run <version>"),
  );
const ONCE = [
  ...START,
  "out factory run: o/r as dev-user on alpha; polling every 60s (once); raw upload off",
  ...SWEEP,
  ...END,
  "exit 0",
  "listeners 0 0",
];
const DRAIN = [
  ...START,
  "out factory run: o/r as dev-user on alpha; polling every 60s; raw upload off",
  ...SWEEP,
  DRAINING,
  AT_ONCE,
  AT_ONCE,
  ...END,
  "exit 130",
  "listeners 0 0",
];

const starter = (value) => ({ ...ENGINE_ENV, AGENT_KIT_HOST_PACKAGE: value });

test("without the variable, factory run does what it did before", async () => {
  assert.deepEqual(short(await recordRun(main)), ONCE);
  assert.deepEqual(short(await recordRun(main, { stopAt: 1 })), DRAIN);
});

test("with its parent's id in the variable, it does the same", async () => {
  const env = starter(String(process.ppid));
  assert.deepEqual(short(await recordRun(main, { env })), ONCE);
});

test("a starter that is gone is a first stop for factory run", async () => {
  const lines = short(await recordRun(main, { env: starter("1x"), stopAt: 0 }));
  assert.equal(lines.filter((l) => l === DRAINING).length, 1);
  assert.equal(lines.filter((l) => l === AT_ONCE).length, 0);
  assert.equal(lines.at(-2), "exit 0", "drained");
  assert.ok(!lines.includes("out factory sweep: 0 actions, 0 failed"), "no new work");
});

test("it adds no second stop to one that factory run already had", async () => {
  const held = Object.getOwnPropertyDescriptor(process, "ppid");
  let parent = process.ppid;
  Object.defineProperty(process, "ppid", { configurable: true, get: () => parent });
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const env = starter(String(parent));
    // At the wait between sweeps: one stop, and only then the starter goes.
    let waited = false;
    const signals = {
      on: (name, fn) => (signals[name] = fn),
      off: () => {},
      listenerCount: () => 0,
    };
    const lines = [];
    await main(["factory", "run", "--repo", "o/r"], {
      cwd: "/made-up",
      stdout: (s) => lines.push(`out ${s}`),
      stderr: () => {},
      runner: standInRunner(),
      env,
      signals,
      engineHost: {
        host: "alpha",
        home: "/nowhere",
        pid: 4242,
        sleep: async () => {
          if (waited) return;
          waited = true;
          signals.SIGTERM();
          parent = 1;
          mock.timers.tick(10_000);
        },
        uuid: () => "me",
        fs: memoryFs(),
        alive: () => true,
        platform: "linux",
      },
    });
    assert.equal(lines.filter((l) => l === DRAINING).length, 1);
    assert.equal(lines.filter((l) => l === AT_ONCE).length, 0);
  } finally {
    mock.timers.reset();
    Object.defineProperty(process, "ppid", held);
  }
});

const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

async function until(found, what, ms = 30_000) {
  const end = Date.now() + ms;
  while (!found()) {
    assert.ok(Date.now() < end, `no ${what}`);
    await sleep(50);
  }
}

test("publish-local takes a starter that is gone as a stop, at once and later", async () => {
  const folder = mkdtempSync(join(tmpdir(), "host-starter-suite-"));
  const log = join(folder, "log");
  const read = () => readFileSync(log, "utf8");
  const publisher = () => Number(/^running (\d+)$/m.exec(read())?.[1]);
  let starterProcess;
  try {
    // A variable that names another process: aborted before the publisher runs.
    const other = spawn(process.execPath, [PUBLISHER], {
      env: { ...process.env, AGENT_KIT_HOST_PACKAGE: "1" },
      stdio: "ignore",
    });
    assert.deepEqual(await once(other, "exit"), [0, null]);

    // A starter of its own, which is then killed.
    const out = openSync(log, "w");
    const script = `
      const { spawn } = require("node:child_process");
      spawn(process.execPath, [process.argv[1]], {
        env: { ...process.env, AGENT_KIT_HOST_PACKAGE: String(process.pid) },
        stdio: ["ignore", "inherit", "inherit"],
        detached: true,
      });
      setTimeout(() => {}, 60000);`;
    starterProcess = spawn(process.execPath, ["-e", script, PUBLISHER], {
      stdio: ["ignore", out, out],
    });
    closeSync(out);
    await until(publisher, "publisher");
    await sleep(4_500);
    assert.doesNotMatch(read(), /aborted/, "not while its starter lives");
    starterProcess.kill("SIGKILL");
    await until(() => /^aborted$/m.test(read()), "stop", 10_000);
    await until(() => gone(publisher()), "end");
  } finally {
    starterProcess?.kill("SIGKILL");
    const pid = publisher();
    if (pid && !gone(pid)) process.kill(pid, "SIGKILL");
    rmSync(folder, { recursive: true, force: true });
  }
});
