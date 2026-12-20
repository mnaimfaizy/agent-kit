// One writer in its own process: it reads, says it is ready, waits for the go line on stdin, then
// writes once, so a test releases every writer together without a timer.
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";

import { runnerFor } from "../../../../cli/src/exec.mjs";
import { createRefStore } from "../../../../cli/src/ci-recovery/ref-store.mjs";

const [, , remote, dir, name, mode, who] = process.argv;
const git = (args, cwd) => execFileSync("git", args, { cwd, stdio: "ignore" });
git(["init", "--quiet", dir]);
git(["remote", "add", "origin", remote], dir);
const kinds = { note: { parse: (v) => typeof v?.n === "number", removable: () => false } };
const refs = createRefStore({ runner: runnerFor("factory-run"), cwd: dir, kinds });
const seen = mode === "update" ? refs.read("note", name) : { found: false };
const lines = createInterface({ input: process.stdin });
process.stdout.write("ready\n");
for await (const _line of lines) {
  void _line;
  try {
    const out = refs.write(
      "note",
      name,
      { n: Number(who) },
      { expectSha: seen.found ? seen.sha : null },
    );
    process.stdout.write(`${JSON.stringify({ won: out.won })}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ error: error.code ?? String(error) })}\n`);
  }
  break;
}
process.exit(0);
