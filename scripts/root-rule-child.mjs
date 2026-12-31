// Runs one verifier in a process of its own, because it reads PATH when it is
// imported. The one argument is JSON: the verifier's path, what to call, and
// what `madeUp` makes wrong. It prints one JSON line.

import { pathToFileURL } from "node:url";

import { madeUp } from "./root-rule-fixtures.mjs";

const { script, argv, commit, rules = {} } = JSON.parse(process.argv[2]);
const verifier = await import(pathToFileURL(script).href);
const seen = [];
let out;
try {
  out =
    argv === undefined
      ? { commit: verifier.readOwnCommit(commit) }
      : { line: verifier.execute(argv, madeUp({ ...rules, seen })) };
} catch (e) {
  if (!(e instanceof verifier.Refusal)) throw e;
  out = { reason: e.reason, detail: e.detail };
}
process.stdout.write(`${JSON.stringify({ ...out, seen })}\n`);
