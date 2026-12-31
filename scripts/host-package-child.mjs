// Runs the host-package tool of one checkout in a process of its own, because
// it and the verifier read PATH when they are imported. The one argument is
// JSON; it prints one JSON line.

import { pathToFileURL } from "node:url";

import { madeUp } from "./root-rule-fixtures.mjs";

const { script, place, argv, rules, now } = JSON.parse(process.argv[2]);
const module = await import(pathToFileURL(script).href);
const seen = [];
const hostPackage = module.createHostPackage({
  place,
  clock: () => now,
  ...madeUp({ ...rules, seen }),
});
let out;
try {
  out = { line: hostPackage(argv) };
} catch (e) {
  if (!(e instanceof module.HostRefusal)) throw e;
  out = { reason: e.reason, detail: e.detail };
}
process.stdout.write(`${JSON.stringify({ ...out, seen })}\n`);
