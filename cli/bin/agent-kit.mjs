#!/usr/bin/env node
// @mnaimfaizy/agent-kit: adopt, upgrade and check Agent-kit in a Consumer
// repository. It writes only local files and never changes GitHub settings.

import { main } from "../src/cli.mjs";
import { terminalPrompt } from "../src/prompt.mjs";

// The security command prints one line and its exit is the call's own: a
// closed stdout must not turn it into an uncaught EPIPE, exit 1 and a stack.
if (process.argv[2] === "security") process.stdout.on("error", () => {});

process.exitCode = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  stdout: (s) => process.stdout.write(`${s}\n`),
  stderr: (s) => process.stderr.write(`${s}\n`),
  prompt: terminalPrompt({ input: process.stdin, output: process.stdout }),
});
