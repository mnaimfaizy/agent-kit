// A SIGKILL at every point where the engine or its child writes, renames,
// removes or sends during a confidential audit, the child's own removals in
// Docker among them, and the start after it: no plaintext, nothing of the
// sandbox, no second audit, and one request for each admitted run whose
// teardown is confirmed. Integration: real processes, over stand-ins for every
// runtime.

import { describe, it } from "node:test";

import { fixture } from "./audit-payload-fixtures.mjs";
import { copyOf, makeWorld, withHost } from "./confidential-audit-fixtures.mjs";
import {
  engineRun,
  killAtEach,
  LEFT,
  startAgain,
  traceOf,
  writes,
} from "./confidential-kill-fixtures.mjs";

const { untouched, nothing, none, unnamed, transfer } = LEFT;
const ALL = "state/confidential";
const RUN = `${ALL}/CLAIM`;
const NEW = `${ALL}/.CLAIM`;

/** The engine, from the first write to the end of its child. */
const ENGINE = [
  [`mkdir ${ALL}`, untouched],
  [`chmod ${ALL}`, nothing],
  [`rm ${NEW}`, nothing],
  [`mkdir ${NEW}`, nothing],
  [`chmod ${NEW}`, nothing],
  ...writes(NEW, nothing),
  [`rename ${NEW} ${RUN}`, nothing],
  [`flush ${ALL}`, nothing],
  ["start the child", nothing],
  ...writes(RUN, nothing),
  ["send options", nothing],
  // Its admission: from the rename on the run counts, and the child was not told to go on.
  ...writes(RUN, nothing, none),
  ["send stored", none],
  // The sandbox's id, then its volumes, then the answer on its teardown.
  ...writes(RUN, none, unnamed),
  ["send stored", unnamed],
  ...writes(RUN, unnamed, none),
  ["send stored", none],
  ...writes(RUN, none),
  ["send stored", none],
  // Its end: the child has left its files.
  ...writes(RUN, transfer),
  ["send stored", transfer],
  // Its process is gone: the check after it, and then how it went.
  ["check after", transfer],
  ...writes(RUN, transfer),
];

/** The state folder first, and then the spool, each sorted. */
const byFolder = (a, b) => {
  const [of, other] = [a, b].map((path) => path.startsWith("spool"));
  if (of !== other) return of ? 1 : -1;
  return a < b ? -1 : 1;
};

/** A cancelled run's sealed files stay in the engine's own folder, half written or not. */
const leaving = (...files) => ({
  ...none,
  tree: [...none.tree, ...files.map((file) => `${RUN}/${file}`)].sort(byFolder),
});
/** The child, from its first message to its last. */
const CHILD = [
  ["send line started", nothing],
  ["send admitted", nothing],
  [`mkdir ${RUN}/plain`, none],
  ["send sandbox", none],
  ["send volumes", none],
  [`open ${RUN}/plain/transcript.log`, none],
  [`open ${RUN}/plain/errors.log`, none],
  // Its own removals: whatever is left between two of them, the start removes.
  ...Array.from({ length: 5 }, () => ["docker rm", none]),
  ["docker image rm", none],
  ["docker network rm", none],
  ["docker network rm", none],
  ["send teardown", none],
  [`open ${RUN}/transfer.age`, none],
  [`write ${RUN}/transfer.age`, leaving("transfer.age")],
  [`open ${RUN}/handover.json`, leaving("transfer.age")],
  [`write ${RUN}/handover.json`, leaving("handover.json", "transfer.age")],
  // Both files are whole from here on, and the plaintext is still there.
  [`flush ${RUN}/transfer.age`, transfer],
  [`flush ${RUN}/handover.json`, transfer],
  [`flush ${RUN}`, transfer],
  [`rm ${RUN}/plain`, transfer],
  ["send line ended", transfer],
  ["send end", transfer],
];

/** The engine again, from its cancel on, while the agent still runs. */
const CANCEL = [
  ...writes(RUN, none),
  ["signal SIGTERM", none],
  // The child removes its sandbox, and says so.
  ...writes(RUN, none),
  ["send stored", none],
  ...writes(RUN, none),
  ["send stored", none],
  ["check after", none],
  ...writes(RUN, none),
];

describe("a kill during a confidential audit, and the next start", () => {
  it("of the engine and of its child, at each of their points", async () => {
    const fresh = withHost(makeWorld({ report: fixture("pr-clean"), remembers: true }));
    const whole = copyOf(fresh);
    await engineRun(whole, "audit");
    await killAtEach(traceOf(whole, "engine"), ENGINE, async ({ at, left }) => {
      const world = copyOf(fresh);
      await engineRun(world, "audit", { engine: at });
      // Only the last point comes after the answer of the check has its name.
      await startAgain(world, left, { stored: at === ENGINE.length ? "passed" : undefined });
    });
    await killAtEach(traceOf(whole, "child"), CHILD, async ({ at, left }) => {
      const world = copyOf(fresh);
      await engineRun(world, "audit", { child: at });
      // The engine lives on, and checks after a run that it admitted.
      await startAgain(world, left, { stored: left === nothing ? undefined : "passed" });
    });
  });

  it("of the engine while it cancels", async () => {
    const extra = { "~set -eu": { hang: true } };
    const fresh = withHost(makeWorld({ report: fixture("pr-clean"), remembers: true, extra }));
    const whole = copyOf(fresh);
    await engineRun(whole, "cancel");
    const reached = traceOf(whole, "engine");
    const first = reached.length - CANCEL.length;
    await killAtEach(reached.slice(first), CANCEL, async ({ at, left }) => {
      const world = copyOf(fresh);
      await engineRun(world, "cancel", { engine: first + at });
      await startAgain(world, left, { stored: at === CANCEL.length ? "passed" : undefined });
    });
  });
});
