// The installed program of the fixture package: it records what it was started
// with and each stop it gets. As `engine` it then runs the real `factory run`
// over stand-ins instead.

import { appendFileSync, readFileSync } from "node:fs";

const {
  HOST_TEST_LOG: log,
  HOST_TEST_PROGRAM_KIND: kind = "record",
  HOST_TEST_MODE: mode = "exit",
  HOST_TEST_STOPS: stops = "1",
  HOST_TEST_EXIT: status = "0",
} = process.env;
const note = (entry) => appendFileSync(log, `${JSON.stringify(entry)}\n`);
const started = () =>
  note({
    pid: process.pid,
    // The fifth field of the status line, after the name in parentheses.
    group: Number(readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[2]),
    ppid: process.ppid,
    node: process.execPath,
    execArgv: process.execArgv,
    argv: process.argv.slice(1),
    cwd: process.cwd(),
    env: process.env,
  });

if (kind === "engine") {
  // Nothing stays when a test runner is killed.
  setTimeout(() => process.exit(99), 60_000).unref();
  started();
  const { main } = await import("../cli/src/cli.mjs");
  const { ENGINE_ENV, memoryFs, standInRunner } = await import("./factory-run-record-fixtures.mjs");
  const { SECRET_NAMES } = await import("./host-start.mjs");
  const say = (line) => note({ line });
  // The made-up secrets of the file would not pass the engine's own start.
  const env = { ...process.env };
  for (const name of SECRET_NAMES) delete env[name];
  process.exitCode = await main(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: say,
    stderr: say,
    runner: standInRunner(),
    env: { ...env, ...ENGINE_ENV },
    engineHost: {
      host: "alpha",
      home: "/nowhere",
      pid: process.pid,
      // A wait between sweeps that only a stop ends early.
      sleep: (ms, signal) =>
        new Promise((resolve) => {
          note({ waiting: true });
          const timer = setTimeout(resolve, ms);
          signal?.addEventListener("abort", () => resolve(clearTimeout(timer)), { once: true });
        }),
      uuid: () => "me",
      fs: memoryFs(),
      alive: () => true,
      platform: "linux",
    },
  });
  note({ exit: process.exitCode });
} else {
  let seen = 0;
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    // "plain" listens for nothing, as a program that has not started to listen.
    if (mode === "plain") break;
    process.on(signal, () => {
      note({ signal });
      if (++seen >= Number(stops)) process.exit(Number(status));
    });
  }
  // A test that fails leaves no program behind.
  if (mode !== "exit") setTimeout(() => process.exit(99), 60_000);
  started();
  if (mode === "self") process.kill(process.pid, "SIGKILL");
  if (mode === "exit") process.exitCode = Number(status);
}
