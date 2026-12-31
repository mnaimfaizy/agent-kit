// `engine` and `publisher` of the host-package tool over a made-up place: what
// the started program gets, that no secret is read before the check has passed,
// each stop with real processes, and that nothing else is ever started.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { after, afterEach, before, test as nodeTest } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { SKIP, entries, makePlace, recording, running, tool } from "./host-package-fixtures.mjs";
import { SECRET_NAMES } from "./host-start.mjs";
import { statusText } from "./root-rule-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP, timeout: 120_000 }, fn);
const CANARY = `canary-${randomBytes(12).toString("hex")}`;
const SECRETS = Object.fromEntries(SECRET_NAMES.map((n, i) => [n, `${CANARY}-${i}`]));

let world;
let restore;
let secrets;
let count = 0;
// Every process a test started, ended by its id when the test is over.
const started = new Set();
const logs = new Set();

before(() => {
  if (SKIP) return;
  world = makePlace();
  world.candidate();
  restore = world.keep();
  secrets = join(world.root, "secrets.env");
  const lines = Object.entries(SECRETS).map(([name, value]) => `${name}=${value}`);
  writeFileSync(secrets, `# made up\n\n${lines.join("\n")}\n`);
  chmodSync(secrets, 0o600);
});
afterEach(() => {
  for (const log of logs) for (const { pid } of entries(log)) if (pid) started.add(pid);
  for (const pid of started) {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        // It has ended.
      }
    }
  }
  started.clear();
  logs.clear();
});
after(() => world?.remove());

const newLog = () => {
  const log = join(world.root, `log-${++count}`);
  logs.add(log);
  return log;
};
const engine = (...passed) => ["engine", "--environment", secrets, "--", ...passed];
const publisher = (...passed) => ["publisher", "--", ...passed];
const installed = () =>
  realpathSync(join(world.installs.candidate.prefix, "lib/node_modules/@mnaimfaizy/agent-kit"));
const bin = () => join(installed(), "bin/x.mjs");

// Each file under `folder` that holds the canary.
function holding(folder) {
  return readdirSync(folder, { recursive: true })
    .map((name) => join(folder, name))
    .filter((path) => {
      try {
        return statSync(path).isFile() && readFileSync(path).includes(CANARY);
      } catch {
        return false;
      }
    });
}
const silent = (out) => {
  for (const text of [out.stdout, out.stderr, out.line, out.reason, out.detail]) {
    assert.ok(!String(text).includes(CANARY), "a canary came out");
  }
};

test("engine starts the checked package's factory run with the secrets, and says nothing", () => {
  const log = newLog();
  const passed = ["--once", "--repo", "o/r", "--", "a b", "$(id)", "--environment"];
  const env = recording(log, { HOST_TEST_EXIT: "7", KEPT: "as it stands" });
  const cwd = join(world.root, "working");
  mkdirSync(cwd, { recursive: true });
  const out = tool(world, engine(...passed), { env, cwd, watch: secrets });
  assert.deepEqual([out.status, out.reason, out.stdout, out.stderr], [7, undefined, "", ""]);
  assert.deepEqual(out.opened, ["openSync"]);
  const [program] = entries(log);
  assert.deepEqual(program.argv, [bin(), "factory", "run", ...passed]);
  assert.equal(program.node, process.execPath);
  assert.deepEqual(program.execArgv, []);
  assert.equal(program.cwd, realpathSync(cwd));
  assert.equal(program.group, program.pid, "a group of its own");
  assert.equal(program.env.AGENT_KIT_HOST_PACKAGE, String(program.ppid));
  assert.equal(program.env.KEPT, "as it stands");
  assert.equal(program.env.HOME, world.home);
  for (const [name, value] of Object.entries(SECRETS)) assert.equal(program.env[name], value);
  const known = new Set([...Object.keys(process.env), ...Object.keys(env), "HOME", "PATH"]);
  assert.deepEqual(
    Object.keys(program.env)
      .filter((name) => !known.has(name))
      .sort(),
    ["AGENT_KIT_HOST_PACKAGE", ...SECRET_NAMES].filter((name) => !known.has(name)).sort(),
  );
  silent(out);
  assert.ok(!program.argv.join("\n").includes(CANARY));
  // The environment of the program is the one place: its own record of it.
  assert.deepEqual(holding(world.root).sort(), [log, secrets].sort());
});

test("publisher starts security publish-local with the caller's environment and no secret", () => {
  const log = newLog();
  const env = recording(log, { OPENAI_API_KEY: "the-callers-own" });
  const passed = ["--settings", "/x"];
  const out = tool(world, publisher(...passed), { env, watch: secrets });
  assert.deepEqual([out.status, out.stdout, out.stderr, out.opened], [0, "", "", []]);
  const [program] = entries(log);
  assert.deepEqual(program.argv, [bin(), "security", "publish-local", ...passed]);
  assert.equal(program.env.OPENAI_API_KEY, "the-callers-own");
  assert.equal(program.env.AGENT_KIT_HOST_PACKAGE, String(program.ppid));
  assert.ok(!JSON.stringify(program.env).includes(CANARY));
});

test("a release's set starts the release's install, for both commands", () => {
  const release = join(world.installs.release.prefix, "lib/node_modules/@mnaimfaizy/agent-kit");
  try {
    world.release();
    for (const [argv, words] of [
      [engine("--once"), ["factory", "run", "--once"]],
      [publisher("--settings", "/x"), ["security", "publish-local", "--settings", "/x"]],
    ]) {
      const log = newLog();
      const out = tool(world, argv, { env: recording(log), watch: secrets });
      assert.deepEqual([out.status, out.reason, out.stderr], [0, undefined, ""], out.detail);
      const [program] = entries(log);
      assert.deepEqual(program.argv, [join(realpathSync(release), "bin/x.mjs"), ...words]);
      silent(out);
    }
  } finally {
    restore();
  }
});

// Refused before anything started, with the file of secrets never opened.
function refusedUnread(reason, detail, argv, options = {}) {
  const log = newLog();
  const env = recording(log, options.env);
  const out = tool(world, argv, { ...options, env, watch: secrets });
  // First, so that a canary that came out is what a failure names.
  silent(out);
  assert.deepEqual([out.reason, out.detail, out.status], [reason, detail, undefined]);
  assert.deepEqual(out.opened, [], `${reason} read the secrets`);
  assert.deepEqual(entries(log), [], `${reason} started the program`);
  return out;
}

test("a command in another form is a usage refusal before anything is judged", () => {
  const cases = [
    [["engine", "--", "--once"], "--environment"],
    [["engine", "--environment", "secrets.env", "--"], "--environment"],
    [["engine", "--environment", secrets], "--"],
    [["engine", "--environment", secrets, "--once"], "--"],
    [["engine", "--environment", secrets, "--consumer", "/x", "--"], "option"],
    [["engine", "--environment", secrets, "--after", "0".repeat(64), "--"], "option"],
    [["publisher"], "--"],
    [["publisher", "--environment", secrets, "--"], "option"],
    [["check", "--"], "option"],
  ];
  for (const [argv, detail] of cases) {
    assert.deepEqual(refusedUnread("usage", detail, argv).seen, []);
  }
});

test("a forbidden variable refuses as environment before anything is judged", () => {
  const names = ["NODE_OPTIONS", "NODE_PATH", "LD_MADE_UP"];
  const secret = ["AGENT_KIT_GITHUB_TOKEN", "openai_api_key", "Op_Service_Account_Token"];
  for (const name of [...names, ...secret]) {
    const env = { [name]: name === "NODE_OPTIONS" ? "" : CANARY };
    assert.deepEqual(refusedUnread("environment", name, engine(), { env }).seen, []);
  }
  for (const name of names) {
    refusedUnread("environment", name, publisher(), { env: { [name]: "" } });
  }
});

test("NODE_DEBUG refuses, so that Node prints no environment", () => {
  for (const value of ["child_process", "CHILD_PROCESS", ""]) {
    refusedUnread("environment", "NODE_DEBUG", engine(), { env: { NODE_DEBUG: value } });
    // The publisher reads no secret here, but passes the caller's variables on.
    const env = { NODE_DEBUG: value, OPENAI_API_KEY: CANARY };
    refusedUnread("environment", "NODE_DEBUG", publisher(), { env });
  }
});

test("each reason before secrets-file leaves the file of secrets unopened", () => {
  const root = { status: statusText({ uid: "0 0 0 0" }) };
  const account = tool(world, engine(), { rules: root, watch: secrets });
  assert.deepEqual([account.reason, account.opened], ["account", []]);
  for (const command of [engine(), publisher()]) {
    const writable = { rules: { writable: { [world.place]: true } } };
    refusedUnread("place", world.place, command, writable);
    refusedUnread("tools", "node", command, { path: join(world.root, "nothing") });
    const broken = (reason, change) => {
      try {
        change();
        const out = tool(world, command, { watch: secrets, env: recording(newLog()) });
        assert.deepEqual([out.reason, out.opened], [reason, []], out.detail);
      } finally {
        restore();
      }
    };
    broken("approval", () => world.candidate({ change: { state: "revoked" } }));
    broken("clone", () => appendFileSync(join(world.clone, "scripts/host-start.mjs"), "\n"));
    broken("package", () => appendFileSync(bin(), "// changed\n"));
  }
});

test("a fault of the file of secrets refuses as secrets-file and starts nothing", () => {
  const log = newLog();
  const bad = join(world.root, "bad.env");
  writeFileSync(bad, `OPENAI_API_KEY=ok\nPATH=${CANARY}\n`, { mode: 0o600 });
  const argv = ["engine", "--environment", bad, "--"];
  const out = tool(world, argv, { env: recording(log), watch: bad });
  assert.deepEqual([out.reason, out.detail, out.opened], ["secrets-file", "line 2", ["openSync"]]);
  silent(out);
  const absent = join(world.root, "absent.env");
  const none = tool(world, ["engine", "--environment", absent, "--"], { env: recording(log) });
  assert.deepEqual([none.reason, none.detail], ["secrets-file", absent]);
  assert.deepEqual(entries(log), []);
  rmSync(bad);
});

test("a program that cannot be started refuses as not-started, without what it was given", () => {
  const log = newLog();
  const out = tool(world, engine(), { env: recording(log), pad: 200_000 });
  assert.deepEqual([out.reason, out.detail], ["not-started", bin()]);
  silent(out);
  assert.deepEqual(entries(log), []);
});

test("the exit status is the program's, or 128 and the signal that ended it", () => {
  const status = (more) => tool(world, engine(), { env: recording(newLog(), more) }).status;
  assert.equal(status({ HOST_TEST_EXIT: "0" }), 0);
  assert.equal(status({ HOST_TEST_EXIT: "1" }), 1);
  assert.equal(status({ HOST_TEST_EXIT: "255" }), 255);
  assert.equal(status({ HOST_TEST_MODE: "self" }), 137);
});

async function until(found, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = found();
    if (value) return value;
    assert.ok(Date.now() < end, `no ${what}`);
    await sleep(20);
  }
}

// The tool over a program that stays up, once that program is listening.
async function waiting(more = {}) {
  const log = newLog();
  const env = recording(log, { HOST_TEST_MODE: "wait", ...more });
  const run = running(world, engine("--repo", "o/r"), { env });
  started.add(run.child.pid);
  const program = await until(() => entries(log)[0], "program");
  const signals = () => entries(log).flatMap((e) => (e.signal ? [e.signal] : []));
  const lines = () => entries(log).flatMap((e) => (e.line ? [e.line] : []));
  return { log, run, program, signals, lines };
}

test("one stop reaches the program once, whether sent to the tool or to its group", async () => {
  for (const [signal, group] of [
    ["SIGTERM", false],
    ["SIGINT", true],
    ["SIGHUP", false],
    ["SIGHUP", true],
  ]) {
    // The program ends at its first stop only after a moment, in which a second
    // one would be counted.
    const { run, signals } = await waiting({ HOST_TEST_STOPS: "2" });
    const target = group ? -run.child.pid : run.child.pid;
    process.kill(target, signal);
    await until(() => signals().length, "stop");
    await sleep(500);
    assert.deepEqual(signals(), [signal], `${signal} to the ${group ? "group" : "tool"}`);
    assert.equal(run.child.exitCode, null, "the tool waits for the program");
    process.kill(target, signal);
    assert.deepEqual(await run.ended, { code: 0, signal: null });
    assert.deepEqual(signals(), [signal, signal], "a second stop is a second stop");
    assert.equal(run.answer().status, 0);
  }
});

test("a stop before the program listens ends it, and the status says by which", async () => {
  for (const [signal, status] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ]) {
    const { run } = await waiting({ HOST_TEST_MODE: "plain" });
    process.kill(run.child.pid, signal);
    await run.ended;
    assert.equal(run.answer().status, status);
  }
});

test("factory run drains once on one stop to the tool or to its group", async () => {
  for (const [signal, group] of [
    ["SIGTERM", false],
    ["SIGINT", true],
  ]) {
    const { log, run, lines } = await waiting({ HOST_TEST_PROGRAM_KIND: "engine" });
    await until(() => entries(log).some((e) => e.waiting), "wait between sweeps");
    process.kill(group ? -run.child.pid : run.child.pid, signal);
    await run.ended;
    // A drain ends with 0. Only a second stop would make it 130.
    assert.equal(run.answer().status, 0);
    assert.equal(lines().filter((l) => l.includes("draining")).length, 1);
    assert.equal(lines().filter((l) => l.includes("stopping at once")).length, 0);
    assert.ok(lines().includes("factory run: stopped"));
  }
});

test("factory run notices within ten seconds that the tool was killed, and drains", async () => {
  const { log, run, lines } = await waiting({ HOST_TEST_PROGRAM_KIND: "engine" });
  await until(() => entries(log).some((e) => e.waiting), "wait between sweeps");
  await sleep(4_500);
  assert.equal(lines().filter((l) => l.includes("draining")).length, 0, "not while it lives");
  run.child.kill("SIGKILL");
  await run.ended;
  const exit = await until(() => entries(log).find((e) => e.exit !== undefined), "end", 10_000);
  assert.equal(exit.exit, 0);
  assert.equal(lines().filter((l) => l.includes("draining")).length, 1);
  assert.equal(lines().filter((l) => l.includes("stopping at once")).length, 0);
});

test("a stop during the check ends the tool, with nothing read or started", async () => {
  const slow = join(world.root, "slow-git");
  mkdirSync(slow, { recursive: true });
  const mark = join(world.root, "slow-git-ran");
  const git = process.env.PATH.split(delimiter)
    .map((folder) => join(folder, "git"))
    .find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
  writeFileSync(join(slow, "git"), `#!/bin/sh\necho x >> '${mark}'\nsleep 5\nexec '${git}' "$@"\n`);
  chmodSync(join(slow, "git"), 0o755);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    rmSync(mark, { force: true });
    const log = newLog();
    const path = `${slow}${delimiter}${process.env.PATH}`;
    const run = running(world, engine(), { env: recording(log), path, watch: secrets });
    started.add(run.child.pid);
    await until(() => statSync(mark, { throwIfNoEntry: false }), "check");
    run.child.kill(signal);
    assert.deepEqual(await run.ended, { code: null, signal });
    assert.equal(run.text(), "");
    assert.deepEqual(entries(log), []);
    // What a killed tool leaves behind.
    for (const name of readdirSync("/tmp")) {
      if (name.startsWith(`host-package-${run.child.pid}-`)) {
        rmSync(join("/tmp", name), { recursive: true, force: true });
      }
    }
  }
});

test("nothing falls back to another installed CLI", () => {
  const mark = join(world.root, "other-cli-ran");
  const other = (folder) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "agent-kit"), `#!/bin/sh\necho "$0" >> '${mark}'\n`);
    chmodSync(join(folder, "agent-kit"), 0o755);
    return folder;
  };
  const onPath = other(join(world.root, "other-bin"));
  other(join(world.home, ".npm/_npx/0123456789abcdef/node_modules/.bin"));
  other(join(world.place, "packages", "0".repeat(64), "bin"));
  const path = `${onPath}${delimiter}${process.env.PATH}`;
  try {
    for (const command of [engine(), publisher()]) {
      const log = newLog();
      const out = tool(world, command, { env: recording(log), path });
      assert.equal(out.status, 0);
      assert.equal(entries(log)[0].argv[0], bin());
      appendFileSync(bin(), "// changed\n");
      const refused = tool(world, command, { env: recording(newLog()), path });
      assert.equal(refused.reason, "package");
      assert.equal(statSync(mark, { throwIfNoEntry: false }), undefined, "another CLI ran");
      restore();
      other(join(world.place, "packages", "0".repeat(64), "bin"));
    }
  } finally {
    restore();
    rmSync(onPath, { recursive: true, force: true });
    rmSync(join(world.home, ".npm"), { recursive: true, force: true });
  }
});
