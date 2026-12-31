#!/usr/bin/env node
// Reason: GitLab runs a line that starts with `/` as a quick action, on create
// and on edit, and removes it, so such a line is reworded before a send.
// `check <file>`: exit 0 none; exit 1 prints {"problems": [{line, text}]};
// exit 2 usage. Imports only Node's modules, so a skill installed alone can
// carry a byte-for-byte copy.

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const QUICK_ACTION = /^[ \t]*\//;

/** The lines of `text` that GitLab would run as a quick action. */
export function quickActionLines(text) {
  return text
    .split(/\r\n|\r|\n/)
    .map((line, index) => ({ line: index + 1, text: line }))
    .filter(({ text: line }) => QUICK_ACTION.test(line));
}

function main(argv) {
  const [command, file] = argv;
  if (command !== "check" || !file || argv.length !== 2) {
    process.stderr.write("usage: note.mjs check <file>\n");
    return 2;
  }
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    process.stderr.write(`cannot read ${file}: ${error.message}\n`);
    return 2;
  }
  const problems = quickActionLines(text);
  if (problems.length === 0) return 0;
  process.stdout.write(`${JSON.stringify({ problems })}\n`);
  return 1;
}

const isMain = (() => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) process.exitCode = main(process.argv.slice(2));
