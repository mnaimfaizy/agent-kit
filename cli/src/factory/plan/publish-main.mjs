// The trusted plan step's entry, bundled to .github/agent-factory/plan-publish.mjs
// and run by agent-plan-reusable.yml's publish job when its `factory` input is on:
//
//   node .github/agent-factory/plan-publish.mjs --issue <n> --claim <nonce> --attempt <n> [--result <file>]
//
// Reads GITHUB_REPOSITORY and, through `gh`, GH_TOKEN. A missing or unreadable
// result file is a Stage that left no plan: one failed Attempt, not an error.

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

import { publishFactoryPlan } from "./publish.mjs";

const gh = (args, input) => {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
};

const argv = process.argv.slice(2);
const option = (name) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

function readResult(file) {
  if (!file) return null;
  try {
    return statSync(file).isFile() ? readFileSync(file) : null;
  } catch {
    return null;
  }
}

try {
  const outcome = publishFactoryPlan({
    gh,
    repo: process.env.GITHUB_REPOSITORY ?? "",
    issue: Number(option("issue")),
    claim: option("claim") ?? "",
    attempt: Number(option("attempt")),
    result: readResult(option("result")),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  process.exitCode = outcome.outcome === "published" ? 0 : 1;
} catch (error) {
  process.stderr.write(
    `::error title=Factory plan not published::${String(error.message).replace(/\s+/g, " ")}\n`,
  );
  process.exitCode = 1;
}
