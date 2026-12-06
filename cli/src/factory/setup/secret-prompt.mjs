// A question whose answer is not shown as it is typed (the Run Record sink's
// token). The answer goes back to the caller and nowhere else: it is not
// echoed, not written to the output and not logged. Like the yes/no prompt,
// Ctrl-D and Ctrl-C answer "" and there is none without a terminal.

import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { sanitizeLine } from "../../checks/result.mjs";

/**
 * @param {{ input?: NodeJS.ReadableStream & { isTTY?: boolean }, output?: NodeJS.WritableStream & { isTTY?: boolean } }} [streams]
 * @returns {((question: string) => Promise<string>) | null} null when there is no terminal
 */
export function secretPrompt({ input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || !output.isTTY) return null;
  return (question) =>
    new Promise((resolve) => {
      // readline echoes to its output: give it one that swallows everything.
      const mute = new Writable({ write: (_chunk, _encoding, done) => done() });
      output.write(sanitizeLine(question));
      const rl = createInterface({ input, output: mute, terminal: true });
      let done = false;
      const finish = (answer) => {
        if (done) return;
        done = true;
        rl.close();
        output.write("\n");
        resolve(answer);
      };
      rl.on("close", () => finish(""));
      rl.on("SIGINT", () => finish(""));
      rl.question("").then(
        (answer) => finish(answer.trim()),
        () => finish(""),
      );
    });
}
