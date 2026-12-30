// One call of `security publish-local` in a process of its own, over the
// made-up computer of `local-publisher-fixtures.mjs`. It can stop at a point
// until its suite lets it go on, so that two calls meet where the suite wants.

import fs, { existsSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const { root, name, stops, request } = JSON.parse(process.argv[2]);

const nap = new Int32Array(new SharedArrayBuffer(4));
const suite = process.ppid;
/** Holds the whole process, as a point inside a synchronous step needs, but never without its suite. */
function stopAt(point) {
  if (!stops.includes(point)) return;
  writeFileSync(join(root, `${name}.${point}.reached`), "");
  while (!existsSync(join(root, `${name}.${point}.go`))) {
    if (process.ppid !== suite) process.kill(process.pid, "SIGKILL");
    Atomics.wait(nap, 0, 0, 5);
  }
}

const { renameSync, linkSync } = fs;
fs.renameSync = (from, to) => {
  if (from.endsWith("/lock")) stopAt("take");
  return renameSync(from, to);
};
fs.linkSync = (from, to) => {
  if (from.includes("/.taken-")) stopAt("put-back");
  return linkSync(from, to);
};
syncBuiltinESMExports();

const { call } = await import("./local-publisher-fixtures.mjs");
let tries = 0;
const host = { root, at: (...names) => join(root, ...names) };
const { exit, lines } = await call(host, {
  request,
  deliver() {
    tries += 1;
    stopAt(`deliver-${tries}`);
  },
});
for (const line of lines) process.send(line);
process.exitCode = exit;
process.disconnect();
