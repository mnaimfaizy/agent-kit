// The bundle's entry: what the Workflow engine's `factory-dispatcher` runs from
// the Consumer's checkout (`node .github/agent-factory/sweep.mjs`). It adds
// the one thing the other modules leave out, the process boundary: `gh` as an
// argument array, never through a shell, and the plan Stage's result file.
//
// With no argument it runs one sweep. `plan-publish ...` runs the plan Stage's
// trusted step instead (agent-plan-reusable.yml's publish job, when its
// `factory` input is on): see cli/src/factory/plan/command.mjs.

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

import { runPlanPublish } from "../plan/command.mjs";
import { runFromEnvironment } from "./run.mjs";

const gh = (args, input) => {
  const result = spawnSync("gh", args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
};

const readResult = (path) => {
  try {
    return statSync(path).isFile() ? readFileSync(path) : null;
  } catch {
    return null;
  }
};

const io = {
  gh,
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

const [command, ...rest] = process.argv.slice(2);
if (command === undefined) {
  process.exitCode = runFromEnvironment(io);
} else if (command === "plan-publish") {
  process.exitCode = runPlanPublish({ ...io, args: rest, readResult });
} else {
  io.err(
    `unknown command ${JSON.stringify(command)}: run with no argument to sweep, or plan-publish`,
  );
  process.exitCode = 2;
}
