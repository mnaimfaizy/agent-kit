// Runs the host-package tool of one checkout in a process of its own, because
// it and the verifier read PATH when they are imported. The one argument is
// JSON; its last line of output is the answer.

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";

import { madeUp } from "./root-rule-fixtures.mjs";

const { script, place, argv, rules, now, watch, pad } = JSON.parse(process.argv[2]);
// One argument longer than the kernel takes, so that no program can start.
if (pad !== undefined) argv.push("x".repeat(pad));
// The recording file layer: each way these sources could open the file.
const opened = [];
if (watch !== undefined) {
  for (const name of ["openSync", "readFileSync", "open", "readFile", "createReadStream"]) {
    const real = fs[name];
    fs[name] = (path, ...rest) => {
      if (String(path) === watch) opened.push(name);
      return real(path, ...rest);
    };
  }
  syncBuiltinESMExports();
}
const module = await import(pathToFileURL(script).href);
const seen = [];
const hostPackage = module.createHostPackage({
  place,
  clock: () => now,
  ...madeUp({ ...rules, seen }),
});
let out;
try {
  const done = await hostPackage(argv);
  out = typeof done === "number" ? { status: done } : { line: done };
} catch (e) {
  if (!(e instanceof module.HostRefusal)) throw e;
  out = { reason: e.reason, detail: e.detail };
}
process.stdout.write(`${JSON.stringify({ ...out, seen, opened })}\n`);
