// A SIGKILL at every point of the hand-over and of what a start finishes: the
// names of the volumes are stored before the first removal, so that a kill
// between the two loses none. A run that is not admitted, and a policy that is
// gone, are removed the same way. Integration: real processes, over a Docker
// stand-in that remembers what it holds.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { fixture } from "./audit-payload-fixtures.mjs";
import {
  copyOf,
  makeWorld,
  putDelivered,
  requestOf,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import {
  engineRun,
  handsOver,
  killAtEach,
  LEFT,
  startAgain,
  traceOf,
  writes,
} from "./confidential-kill-fixtures.mjs";

const { nothing, none, transfer } = LEFT;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ALL = "state/confidential";
const RUN = `${ALL}/CLAIM`;

/** Every place in the source that a run of these suites reached. */
const visited = new Set();
const traced = (world, side = "engine") => {
  const reached = traceOf(world, side);
  for (const [, place] of reached) visited.add(place);
  return reached;
};

const HANDOVER = handsOver(["facts.json", "transfer.age", "request.json"], transfer);

/** A start that finds a dead run with its sandbox and its plaintext, and no names of its volumes. */
const RECOVERY = [
  [`rm ${RUN}/plain`, none],
  // Its end, then the names of the volumes, and only then the first removal.
  ...writes(RUN, none),
  ...writes(RUN, none),
  ["docker rm", none],
  ["docker network rm", none],
  ["docker image rm", none],
  ["docker image rm", none],
  ["docker image rm", none],
  ["docker volume rm", none],
  ...writes(RUN, none),
  ...handsOver(["facts.json", "request.json"], none),
];

/** A start that finds a run whose engine did not store how the check after it went. */
const UNCHECKED = [[`rm ${RUN}/plain`, transfer], ...writes(RUN, transfer), ...HANDOVER];

/** A start that finds a run that was never admitted. */
const NOT_ADMITTED = [
  [`rm ${ALL}/.CLAIM`, nothing],
  [`rename ${RUN} ${ALL}/.CLAIM`, nothing],
  [`rm ${ALL}/.CLAIM`, nothing],
  [`flush ${ALL}`, nothing],
];

const withoutPolicy = { ...none, tree: none.tree.filter((path) => path !== "spool/policy.json") };
/** A start that finds a request, and cannot fetch the default branch. */
const NO_POLICY = [
  ["rm spool/.policy.json", withoutPolicy],
  ["rm spool/.policy.json", withoutPolicy],
  ["rm spool/policy.json", withoutPolicy],
  ["flush spool", withoutPolicy],
];

const isSpool = (path) => path.startsWith("spool/REQUEST");
/** What stays of a delivered run: its record, its hand-over file and the policy. */
const removed = {
  ...transfer,
  tree: transfer.tree.filter((path) => !isSpool(path) && path !== `${RUN}/transfer.age`),
};
/** A start that finds the receipt and `done` of a run that is handed over. */
const DELIVERED = [
  ["rm spool/.REQUEST", removed],
  ["rename spool/REQUEST spool/.REQUEST", removed],
  ["flush spool", removed],
  ["rm spool/.REQUEST", removed],
  [`rm ${RUN}/transfer.age`, removed],
];

const WITHOUT = "start without a policy";
const failing = () => {
  throw new Error("no fetch");
};

const killedChild = async (killAt, remembers) => {
  const world = withHost(makeWorld({ report: fixture("pr-clean"), remembers }));
  await engineRun(world, "audit", { child: killAt });
  traced(world);
  traced(world, "child");
  return world;
};

/**
 * Kills a start on a copy of `world` at each point after those of its first run. `stored`
 * says of a point how the check after the run then stands.
 */
async function killStarts(world, rows, does = "start", stored = () => "passed") {
  const before = traceOf(world, "engine").length;
  const whole = copyOf(world);
  await engineRun(whole, does);
  await killAtEach(traced(whole).slice(before), rows, async ({ at, left }) => {
    const copy = copyOf(world);
    await engineRun(copy, does, { engine: at });
    const over = does === WITHOUT ? { fetchCommit: failing } : {};
    await startAgain(copy, left, { over, stored: stored(at) });
  });
  return whole;
}

describe("a kill during the hand-over or a start, and the next start", () => {
  it("at each point of the hand-over after an audit", async () => {
    const world = withHost(makeWorld({ report: fixture("pr-clean"), remembers: true }));
    await engineRun(world, "audit");
    traced(world);
    traced(world, "child");
    await killStarts(world, HANDOVER, "finish");
  });

  it("at each point of what a start finishes", async () => {
    // Right before it told the names of the volumes: the container is there.
    const world = await killedChild(5, "named");
    const { sandbox, state } = JSON.parse(readFileSync(join(world.folder, "record.json"), "utf8"));
    assert.deepEqual([sandbox.volumes, state], [undefined, undefined]);
    assert.ok(world.things().some((name) => name.startsWith("volume~named-")));
    const whole = await killStarts(world, RECOVERY);

    await killStarts(whole, NO_POLICY, WITHOUT);
  });

  it("at each point of a start that finds no check after a run", async () => {
    const fresh = withHost(makeWorld({ report: fixture("pr-clean"), remembers: true }));
    const whole = copyOf(fresh);
    await engineRun(whole, "audit");
    const world = copyOf(fresh);
    const reached = traceOf(whole, "engine").map(([label]) => label);
    await engineRun(world, "audit", { engine: reached.indexOf("check after") + 1 });
    const record = JSON.parse(
      readFileSync(join(world.run.stateDir, "confidential", world.claim, "record.json"), "utf8"),
    );
    assert.deepEqual([record.state, record.package.after], ["ended", undefined]);
    // From the rename on, the record says that the check is missing.
    const named = UNCHECKED.findIndex(([label]) => label === `flush ${RUN}`) + 1;
    await killStarts(world, UNCHECKED, "start", (at) => (at < named ? undefined : "missing"));
  });

  it("at each point of the removal of a run that was not admitted", async () => {
    const world = withHost(makeWorld({ report: fixture("pr-clean"), remembers: true }));
    // Right after the record was made, and before there was a child.
    await engineRun(world, "audit", { engine: 14 });
    await killStarts(world, NOT_ADMITTED, "start", () => undefined);
  });

  it("at each point of the removal of a delivered request", async () => {
    const world = withHost(makeWorld({ report: fixture("pr-clean"), remembers: true }));
    await engineRun(world, "audit");
    await engineRun(world, "finish");
    putDelivered(world);
    await killStarts(world, DELIVERED);

    // A kill inside a removal: what it left of the dot folder goes, and then the sealed file.
    const half = copyOf(world);
    const spool = (name) => join(half.root, "spool", name);
    renameSync(spool(requestOf(half.claim)), spool("whole"));
    mkdirSync(spool(`.${requestOf(half.claim)}`));
    renameSync(join(spool("whole"), "facts.json"), spool(`.${requestOf(half.claim)}/facts.json`));
    renameSync(spool("whole"), join(half.root, "tmp", "whole"));
    await killStarts(half, DELIVERED.slice(3));
  });

  it("no write, rename, removal or message of the source is without a row", () => {
    const calls =
      /\b(?:mkdirSync|chmodSync|fchmodSync|writeFileSync|fsyncSync|renameSync|rmSync|child\.send|host\.send)\(|openSync\(\w+, "wx"/;
    const missed = [];
    for (const name of ["audit", "child", "handover", "record"]) {
      const path = `cli/src/factory/run/confidential-${name}.mjs`;
      readFileSync(join(ROOT, path), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/^\s*(?:\/\/|\*)/.test(line) || !calls.test(line)) return;
          if (!visited.has(`${path}:${i + 1}`)) missed.push(`${name}: ${line.trim()}`);
        });
    }
    assert.deepEqual(missed, [
      // After an error, when nothing has the request's name yet. The next start removes it too.
      "handover: rmSync(making, { recursive: true, force: true });",
      // A dot folder that only a kill leaves, which the rows above end with.
      "record: rmSync(unfinished(stateDir, name.slice(1)), { recursive: true, force: true, maxRetries: 3 });",
    ]);
  });
});
