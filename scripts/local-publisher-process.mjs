// One call of `security publish-local` in a process of its own, over the
// made-up computer of `local-publisher-fixtures.mjs`. It can stop at a point
// until its suite lets it go on, so that two calls meet where the suite wants,
// and end itself with SIGKILL right before a numbered one.

import fs, { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const { root, name, stops, request, publisher, points, now } = JSON.parse(process.argv[2]);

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

const { identityOf } = await import("../cli/src/factory/run/confidential-record.mjs");
let point = () => {};
if (points !== undefined) {
  const { watchPoints } = await import("./confidential-kill-points.mjs");
  const { boot, pid, start } = identityOf(process.pid);
  const names = { ...points.names, [`${boot}.${pid}.${start}`]: "ID" };
  point = watchPoints({ ...points, names });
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
const { startLocalPublisher } = await import("../cli/src/exec.mjs");
let tries = 0;
const host = { root, at: (...names) => join(root, ...names) };
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => {
    stop.abort();
    writeFileSync(join(root, `${name}.${signal}`), "");
  });
}
const { exit, lines } = await call(host, {
  request,
  signal: stop.signal,
  ...(now === undefined ? {} : { now: () => now }),
  onSend: (asked) => point(`send ${asked.replace("https://api.github.com", "")}`),
  ...(publisher === undefined
    ? {
        deliver() {
          tries += 1;
          stopAt(`deliver-${tries}`);
        },
      }
    : {
        start(given) {
          point("start publisher");
          const child = startLocalPublisher(given, publisher);
          // Its suite ends what is left, also when this process does not live to say so.
          const line = `${JSON.stringify(identityOf(child.pid))}\n`;
          appendFileSync(join(root, "started.jsonl"), line);
          return child;
        },
      }),
});
for (const line of lines) process.send(line);
process.exitCode = exit;
process.disconnect();
