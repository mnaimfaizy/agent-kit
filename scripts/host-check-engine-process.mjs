// `factory run` in a process of its own, which a test sends real signals: one
// task whose security Stage makes the package check over a made-up tool. Its one
// JSON argument says what the Stage does then. Every line goes to stdout.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { main } from "../cli/src/cli.mjs";
import { renderLease } from "../cli/src/factory/engine/lease.mjs";
import { NOW, wholeRunner } from "./factory-run-whole-fixtures.mjs";

const { home, env, args, hostTool, checks, stays, loses, fast } = JSON.parse(process.argv[2]);
const pause = (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {});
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

// The Engine lease as GitHub shows it: ours, another engine's, or not to be read.
let lease = "held";
let asked = 0;
const under = wholeRunner();
const runner = (cmd, cmdArgs, ...rest) => {
  if (lease === "held" || cmdArgs[1] !== "graphql" || !cmdArgs.includes("number=1")) {
    return under(cmd, cmdArgs, ...rest);
  }
  asked += 1;
  if (lease === "unreadable") return { status: 1, stdout: "", stderr: "made up" };
  const other = renderLease({ id: "other", host: "beta", expires: "2026-12-04T10:00:00Z" });
  const author = { login: "dev-user" };
  const nodes = [{ databaseId: 400, author, editor: null, body: other }];
  const comments = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
  const data = { repository: { issue: { comments } } };
  return { status: 0, stdout: JSON.stringify({ data }), stderr: "" };
};
runner.start = under.start;

async function security({ confidential, signal }) {
  say("stage: running");
  for (let i = 0; i < checks; i++) {
    const checked = await confidential.checkBefore();
    say(`stage: ${checked.failed ?? "passed"}`);
  }
  if (loses) {
    lease = loses.to;
    // Given back once a keep-alive has seen it: only that one can tell of the loss.
    if (loses.back) {
      while (asked === 0 && !signal.aborted) await new Promise((done) => setTimeout(done, 10));
      lease = "held";
      say(`stage: the lease is back after ${asked > 0 ? "a look" : "no look"}`);
    }
  }
  if (stays) await held(signal);
  say(signal.aborted ? "stage: cancelled" : "stage: done");
}

process.exitCode = await main(["factory", "run", "--repo", "o/r", ...args], {
  cwd: home,
  stdout: say,
  stderr: say,
  runner,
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
    // A wait between sweeps is long; `fast` shortens it and leaves the drain's limit.
    ...(fast ? { sleep: (ms, signal) => pause(ms > 5000 ? 100 : ms, signal) } : {}),
    accounts: { hostTool },
  },
});
