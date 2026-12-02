// The bundle's entry: what the Workflow engine's `factory-dispatcher` runs from
// the Consumer's checkout (`node .github/agent-factory/sweep.mjs`). It adds
// the one thing the other modules leave out, the process boundary: `gh` as an
// argument array, never through a shell.

import { spawnSync } from "node:child_process";

import { runFromEnvironment } from "./run.mjs";

const gh = (args) => {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
};

process.exitCode = runFromEnvironment({
  gh,
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});
