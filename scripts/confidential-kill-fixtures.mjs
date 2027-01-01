// What the two suites of kills share: real processes that end themselves at one numbered point, the start after it,
// and what must then be on the disk.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { confidentialAudit } from "../cli/src/factory/run/confidential-audit.mjs";
import {
  alive,
  CHILD,
  confidentialOf,
  passingCheck,
  requestOf,
  treeOf,
  until,
} from "./confidential-audit-fixtures.mjs";

const ENGINE = fileURLToPath(new URL("confidential-engine-process.mjs", import.meta.url));
const AT_ONCE = 4;

const pointsOf = ({ root, claim }, side, killAt) => ({
  under: [join(root, "state"), join(root, "spool")],
  names: { [`${root}/`]: "", [requestOf(claim)]: "REQUEST", [claim]: "CLAIM" },
  trace: join(root, `${side}.jsonl`),
  ...(killAt === undefined ? {} : { killAt }),
});

/** The points that a side of the host's processes reached, each as `[label, place in the source]`. */
export function traceOf({ root }, side) {
  const path = join(root, `${side}.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
}

/** Runs the engine's part in a process, which ends itself at a point, and waits for what it started. */
export async function engineRun(world, does, { engine, child, scenario = {} } = {}) {
  const { root, run, claim } = world;
  writeFileSync(
    join(root, "home", "scenario.json"),
    JSON.stringify({ ...scenario, points: pointsOf(world, "child", child) }),
  );
  const given = { world: { root, run, claim }, module: CHILD, does };
  const points = pointsOf(world, "engine", engine);
  const process_ = spawn(process.execPath, [ENGINE, JSON.stringify({ ...given, points })], {
    // Its fixtures make a folder that a killed process leaves: inside the host it goes too.
    env: { PATH: "/none", TMPDIR: join(root, "tmp") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  process_.stderr.on("data", (text) => (errors += text));
  const ended = new Promise((resolve) => process_.once("close", (_, signal) => resolve(signal)));
  const pidFile = join(root, "child.pid");
  let group = 0;
  try {
    const signal = await ended;
    assert.equal(errors, "");
    assert.equal(signal, engine === undefined ? null : "SIGKILL");
    // The child ends by itself once its engine is gone.
    if (existsSync(pidFile)) group = -Number(readFileSync(pidFile, "utf8"));
    if (group !== 0) await until(() => !alive(group));
  } finally {
    process_.kill("SIGKILL");
    if (group !== 0 && alive(group)) process.kill(group, "SIGKILL");
  }
}

const RUN = "state/confidential/CLAIM";
const FACTS = ["spool/REQUEST", "spool/REQUEST/facts.json", "spool/REQUEST/request.json"];
const CONFIRMED = { teardown: "confirmed", plaintext_gone: true, handed_over: true };
/** What the start after a kill leaves: the whole tree, and what the record then says. */
export const LEFT = {
  /** Nothing was made yet. */
  untouched: { tree: [] },
  /** No audit was admitted, so nothing of it stays. */
  nothing: { tree: ["state/confidential"] },
  /** A run without a result, handed over as one. */
  none: {
    tree: ["state/confidential", RUN, `${RUN}/record.json`, ...FACTS, "spool/policy.json"],
    record: { state: "cancelled", word: undefined, ...CONFIRMED },
  },
  /**
   * The volumes were never named, and the child took the container with it: no
   * answer can say that they are gone, so nothing is handed over.
   */
  unnamed: {
    tree: ["state/confidential", RUN, `${RUN}/record.json`],
    record: {
      state: "cancelled",
      word: undefined,
      teardown: "unconfirmed",
      plaintext_gone: true,
      handed_over: undefined,
    },
  },
  /** The report the child had left. */
  transfer: {
    tree: [
      "state/confidential",
      RUN,
      `${RUN}/handover.json`,
      `${RUN}/record.json`,
      `${RUN}/transfer.age`,
      ...FACTS,
      "spool/REQUEST/transfer.age",
      "spool/policy.json",
    ],
    record: { state: "ended", word: "clean", ...CONFIRMED },
  },
};

/** The record of the world's run as it lies on the disk, or null. */
export function recordOf({ run, claim }) {
  const path = join(run.stateDir, "confidential", claim, "record.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/**
 * Starts the engine again, and compares everything with `left`. `stored` is how the check
 * after the run stands right after the kill; a start says `missing` for one that never did.
 */
export async function startAgain(world, left, { over = {}, stored } = {}) {
  const { root, run } = world;
  assert.equal(recordOf(world)?.package.after, stored, "right after the kill");
  await confidentialOf(world, over).atStart(new AbortController().signal);
  assert.deepEqual(treeOf(world), left.tree);
  assert.deepEqual(
    readdirSync(join(root, "bin", "things")),
    [],
    "something of the sandbox is left",
  );
  if (left.record === undefined) return;
  const record = recordOf(world);
  assert.equal(record.package.after, stored ?? "missing", "after the next start");
  for (const [name, value] of Object.entries(left.record)) assert.equal(record[name], value, name);
  // One Claim has one audit, and another sweep changes nothing.
  const again = await confidentialAudit({
    ...run,
    check: passingCheck(),
    signal: new AbortController().signal,
    log: () => {},
    startChild: () => assert.fail("a second audit began"),
  });
  assert.deepEqual(again, { started: false });
  await confidentialOf(world, over).atSweep(new AbortController().signal);
  assert.deepEqual(treeOf(world), left.tree);
}

/**
 * Kills a process at each of its points. `rows` is the table by hand: each point
 * in its order with what must be left. The points come from a run of the code.
 */
export async function killAtEach(reached, rows, kill) {
  assert.deepEqual(
    reached.map(([label]) => label),
    rows.map(([label]) => label),
    "each point of the code has its row",
  );
  const waiting = rows.map(([label, left], i) => ({ label, left, at: i + 1 }));
  const failed = [];
  const worker = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      try {
        await kill(next);
      } catch (error) {
        failed.push(`${next.at} ${next.label}: ${error.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  assert.deepEqual(failed, []);
}

/** One write of the record in `folder`, step by step, with what a kill before each leaves. */
export const writes = (folder, before, after = before) => [
  [`rm ${folder}/.record.json`, before],
  [`open ${folder}/.record.json`, before],
  [`chmod ${folder}/.record.json`, before],
  [`write ${folder}/.record.json`, before],
  [`flush ${folder}/.record.json`, before],
  [`rename ${folder}/.record.json ${folder}/record.json`, before],
  [`flush ${folder}`, after],
];

const shared = (path, left) => [
  [`open ${path}`, left],
  [`chmod ${path}`, left],
  [`write ${path}`, left],
  [`flush ${path}`, left],
];

/** The points of one hand-over; `files` are the request's own. */
export const handsOver = (files, left) => [
  ["rm spool/.REQUEST", left],
  ["rm spool/.policy.json", left],
  ...shared("spool/.policy.json", left),
  ["rename spool/.policy.json spool/policy.json", left],
  ["flush spool", left],
  ["mkdir spool/.REQUEST", left],
  ["chmod spool/.REQUEST", left],
  ...files.flatMap((file) => shared(`spool/.REQUEST/${file}`, left)),
  ["flush spool/.REQUEST", left],
  ["rename spool/.REQUEST spool/REQUEST", left],
  ["flush spool", left],
  ...writes(RUN, left),
];
