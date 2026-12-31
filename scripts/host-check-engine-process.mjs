// `factory run` in a process of its own, which a test sends real signals: one
// task whose security Stage makes the package check over a made-up tool. Its one
// JSON argument says what the Stage does then. Every line goes to stdout.

import { existsSync } from "node:fs";
import { join } from "node:path";

import { main } from "../cli/src/cli.mjs";
import { NOW, wholeRunner } from "./factory-run-whole-fixtures.mjs";

const { home, env, args, hostTool, checks, stays } = JSON.parse(process.argv[2]);
const say = (line) => process.stdout.write(`${line}\n`);

/** Until the test leaves `home/end`, or the Stage is cancelled. */
const held = (signal) =>
  new Promise((resolve) => {
    const look = setInterval(() => {
      if (!signal.aborted && !existsSync(join(home, "end"))) return;
      clearInterval(look);
      resolve();
    }, 20);
  });

async function security({ confidential, signal }) {
  say("stage: running");
  for (let i = 0; i < checks; i++) {
    const checked = await confidential.checkBefore();
    say(`stage: ${checked.failed ?? "passed"}`);
  }
  if (stays) await held(signal);
  say(signal.aborted ? "stage: cancelled" : "stage: done");
}

process.exitCode = await main(["factory", "run", "--repo", "o/r", ...args], {
  cwd: home,
  stdout: say,
  stderr: say,
  runner: wholeRunner(),
  env,
  clock: () => NOW,
  nonce: (issue, attempt) => `claim-${issue}-${attempt}`,
  engineHost: {
    host: "alpha",
    home,
    pid: process.pid,
    uuid: () => "me",
    platform: "linux",
    pipelines: { security },
    accounts: { hostTool },
  },
});
