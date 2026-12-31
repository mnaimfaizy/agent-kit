// Stands in for the publisher's process where a suite needs a real one: it
// notes what it was started with, and then does as the file `script.json` of
// the made-up computer says.

import { spawn } from "node:child_process";
import { readFileSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";

const root = dirname(process.cwd());
const {
  text = "",
  exit = 0,
  signal,
  helper,
} = JSON.parse(readFileSync(join(root, "script.json"), "utf8"));
let helperIdentity;
if (helper) {
  const stdio = ["ignore", "inherit", "ignore"];
  const detached = helper === "and leave the group";
  const wait = ["-e", "setTimeout(() => {}, 60_000)"];
  const started = spawn(process.execPath, wait, { stdio, detached });
  started.unref();
  helperIdentity = identityOf(started.pid);
}
writeFileSync(
  join(root, "seen.new"),
  JSON.stringify({
    pid: process.pid,
    group: Number(readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[2]),
    helper: helperIdentity?.pid,
    helperIdentity,
    args: process.argv.slice(2),
    env: process.env,
    streams: [0, 2].map((fd) => readlinkSync(`/proc/self/fd/${fd}`)),
  }),
);
renameSync(join(root, "seen.new"), join(root, "seen.json"));
process.stdout.write(text);
if (signal) process.kill(process.pid, signal);
if (helper === "and stay") setTimeout(() => {}, 60_000);
process.exitCode = exit;
