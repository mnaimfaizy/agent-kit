// The engine's part of a confidential audit in a process of its own, which a
// test can kill: the audit, its cancel, its hand-over, or what a start does. Its
// one JSON argument says which, and at which point to end itself.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { startConfidentialChild } from "../cli/src/exec.mjs";
import { confidentialAudit } from "../cli/src/factory/run/confidential-audit.mjs";
import { confidentialOf, passingCheck, until } from "./confidential-audit-fixtures.mjs";
import { watchPoints } from "./confidential-kill-points.mjs";

const { world, module, does, points } = JSON.parse(process.argv[2]);
const point = watchPoints(points);
const noFetch = () => {
  throw new Error("no fetch");
};
const confidential = confidentialOf(world, {
  ...(does === "start without a policy" ? { fetchCommit: () => noFetch() } : {}),
  log: (line) => process.stdout.write(`${line}\n`),
  onRemoval: (command) => point(`docker ${command}`),
});

if (does.startsWith("start")) {
  await confidential.atStart(new AbortController().signal);
} else if (does === "finish") {
  confidential.finish(world.claim);
} else {
  const stopping = new AbortController();
  await confidentialAudit({
    ...world.run,
    check: {
      ...passingCheck(),
      after() {
        point("check after");
        return passingCheck().after();
      },
    },
    signal: stopping.signal,
    log: () => {},
    startChild(env) {
      point("start the child");
      const child = startConfidentialChild(env, module);
      writeFileSync(join(world.root, "child.pid"), String(child.pid));
      const kill = child.kill.bind(child);
      child.kill = (signal) => {
        point(`signal ${signal}`);
        return kill(signal);
      };
      // Only when the agent hangs: the cancel comes at the same point each time.
      if (does === "cancel") {
        until(() => existsSync(join(world.root, "bin", "hanging"))).then(() => stopping.abort());
      }
      const send = child.send.bind(child);
      child.send = (message, ...rest) => {
        point(`send ${message.type}`);
        return send(message, ...rest);
      };
      return child;
    },
  });
}
