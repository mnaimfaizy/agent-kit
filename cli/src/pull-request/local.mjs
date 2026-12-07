// `agent-kit pr open`: the runner with the user's own `gh` login, over the
// CLI's `git` and `gh` runner. That runner gives a command no stdin, so a
// request body goes to `gh api` as a file. Not part of the Factory's bundle.

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openPrFromValues } from "./command.mjs";

export function runPrOpen({ values, runner, cwd, env, out, err }) {
  const gh = (args, input) => {
    if (input === undefined) return runner("gh", args, { cwd });
    const dir = mkdtempSync(join(tmpdir(), "agent-kit-pr-"));
    try {
      const file = join(dir, "request.json");
      writeFileSync(file, input);
      return runner(
        "gh",
        args.map((a, i) => (a === "-" && args[i - 1] === "--input" ? file : a)),
        { cwd },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  return openPrFromValues(values, {
    name: "pr open",
    // A clone can be behind origin; a workflow's checkout is new.
    refresh: true,
    gh,
    git: (args) => runner("git", args, { cwd }),
    env,
    readFile: (path) => {
      try {
        const at = resolve(cwd, path);
        return statSync(at).isFile() ? readFileSync(at) : null;
      } catch {
        return null;
      }
    },
    out,
    err,
  });
}
