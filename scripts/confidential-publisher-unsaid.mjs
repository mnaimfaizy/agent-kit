// The table behind the "Nothing shows" suites: each ending of a group, each
// lasting change, every single one and every ordered pair, with a call after
// each or only after the last. Every ending of a group must give the same
// standard output, standard error and exit on each call. The only difference
// allowed is the first case the issue lists under "What it cannot show": once
// the Checkpoint folder is lost, a refusal that is not final prints its reason
// and stores nothing, so that call and every later one may differ. Which
// refusals are not final is taken from the changes made, not from the line.

import assert from "node:assert/strict";
import { lstatSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "node:util";

import { STOPPED, SUBJECT, TEXT } from "./audit-delivery-fakes.mjs";
import { change, valid } from "./audit-payload-fixtures.mjs";
import { FINAL, SUBJ, policyWith, revoked } from "./confidential-publisher-endings.mjs";
import {
  IDENTITIES_VAR,
  KEY,
  NOT_AFTER,
  OWNER,
  PREVIEW,
  START,
  argvOf,
  assertNothingPlanted,
  capture,
  fetchOver,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";

// The publisher module and the fake API, given by each suite: only the
// publisher's own suites may import them.
let publisher;
let fakeApi;
/** Sets the publisher module the table runs, and the fake API it runs over. */
export function useModules(modules) {
  ({ publisher, fakeApi } = modules);
}

const parse = (argv) =>
  parseArgs({
    args: argv,
    options: publisher.PUBLISH_OPTIONS,
    allowPositionals: true,
    strict: true,
  });

// The destination's `BODY_LIMIT`, which only the publisher's suites may import;
// the pending suite holds the two equal.
export const BODY_LIMIT = 65536;

/** A sealed report whose Report issue is over the body limit. */
export const TOO_LARGE = valid(
  change(
    TEXT["full-medium"],
    "the synthetic handler returns",
    `the synthetic handler ${"a".repeat(BODY_LIMIT)} returns`,
  ),
);

const NONE = { handover: { state: "none" } };

/** Each group's endings: the subject sealed, and any setup over the workspace. */
export const ENDINGS = {
  delivered: {
    clean: { subject: SUBJECT["full-clean"] },
    "with findings": { subject: SUBJ },
    "run-not-completed": { subject: STOPPED },
  },
  pending: {
    "nothing-handed-over": { subject: SUBJ, none: true, prepare: (ws) => ws.facts(NONE) },
    ...Object.fromEntries(
      Object.entries(FINAL).map(([name, row]) => [`final: ${name}`, { subject: SUBJ, ...row }]),
    ),
    "a report too large to file": { subject: TOO_LARGE },
  },
};

// The first line and exit of each group.
export const FIRST = {
  delivered: { lines: ["security publish: delivered"], exit: 0 },
  pending: { lines: ["security publish: pending"], exit: 3 },
};

const unreadable = (req, real) =>
  req.path.includes("/collaborators") ? { status: 500, headers: {}, body: {} } : real();

/** Each lasting change, made over one ending's world. */
export const CHANGES = {
  "the key revoked": (w) => {
    policyWith(w.ws, revoked);
    w.state.retiring = false;
  },
  "the key restored": (w) => {
    policyWith(w.ws, KEY);
    w.state.retiring = false;
  },
  "--not-after passed": (w) => {
    w.state.notAfterPassed = true;
  },
  "a retiring key's until passed": (w) => {
    policyWith(w.ws, { ...KEY, state: "retiring", until: START });
    w.state.retiring = true;
  },
  // The transfer's own `expires_at` is `NOT_AFTER`; a later `--not-after` keeps that one apart.
  "the transfer's own expires_at passed": (w) => {
    w.state.expiresPassed = true;
  },
  "an identity removed": (w) => {
    w.state.secrets = { [IDENTITIES_VAR]: "{}" };
  },
  "the file changed": (w) => {
    writeFileSync(w.ws.transfer, "a changed transfer file\n");
    w.state.fileChanged = true;
  },
  "the destination unreadable": (w) => {
    w.api.behave.request = unreadable;
  },
  "its boundary changed": (w) => {
    w.api.repo.owner.id = OWNER + 1000;
  },
  "the Checkpoint folder lost": (w) => {
    for (const name of readdirSync(w.ws.checkpoints)) {
      rmSync(join(w.ws.checkpoints, name), { recursive: true });
    }
    w.state.folderLost = true;
  },
};

/**
 * The refusals that are not final which the changes made so far can give. An
 * ending's own refusal is final, but a time it sets has passed and gives
 * `expired` once a change lets the open get that far.
 */
function notFinal(ending, state) {
  const reasons = new Set();
  const timePassed = ending.now !== undefined || ending.over?.["not-after"] !== undefined;
  if (state.fileChanged) reasons.add("changed");
  if (timePassed || state.notAfterPassed || state.expiresPassed || state.retiring) {
    reasons.add("expired");
  }
  if (state.secrets !== undefined) reasons.add("wrong-key");
  return reasons;
}

/** Every single change, and every ordered pair with a call after each or only after the last. */
export function sequences() {
  const names = Object.keys(CHANGES);
  const out = names.map((a) => ({ name: a, steps: [a, "call"] }));
  for (const a of names) {
    for (const b of names) {
      if (a === b) continue;
      out.push({ name: `${a}, a call, ${b}`, steps: [a, "call", b, "call"] });
      out.push({ name: `${a}, ${b}`, steps: [a, b, "call"] });
    }
  }
  return out;
}

// Whatever the run writes to the process's own standard error or console.
async function quietly(run) {
  const err = [];
  const write = process.stderr.write;
  const saved = ["log", "info", "warn", "error", "debug"].map((m) => [m, console[m]]);
  process.stderr.write = (chunk) => {
    err.push(String(chunk));
    return true;
  };
  for (const [m] of saved) console[m] = (...a) => err.push(a.join(" "));
  try {
    return { value: await run(), err };
  } finally {
    process.stderr.write = write;
    for (const [m, f] of saved) console[m] = f;
  }
}

/** One ending's workspace and fake API, the lasting state of its changes, and its calls. */
export function world(t, ending) {
  const ws = workspace(t, ending.subject);
  ending.prepare?.(ws);
  const api = fakeApi();
  const state = {};
  let n = 0;
  const receipts = [];
  const call = async () => {
    const { env } = recordingEnv({}, state.secrets ?? {});
    const { fetch } = fetchOver(api);
    const out = capture();
    const receipt = `${ws.receipt}.${++n}`;
    receipts.push(receipt);
    let notAfter = ending.over?.["not-after"];
    if (state.expiresPassed) notAfter = String(NOT_AFTER + 10 ** 6);
    if (state.notAfterPassed) notAfter = String(START);
    const now = state.expiresPassed ? NOT_AFTER : (ending.now?.() ?? START);
    const over = {
      receipt,
      ...(ending.none ? { transfer: undefined } : {}),
      ...(notAfter === undefined ? {} : { "not-after": notAfter }),
    };
    const run = publisher.createPublisher({
      stage: PREVIEW,
      fetch,
      env,
      now: () => now,
      seams: ws.age.seams(),
    });
    const { value, err } = await quietly(() => run.run(parse(argvOf(ws, over)), out));
    return { lines: out.lines, err, exit: value.exit, status: value.status };
  };
  const wroteReceipt = () =>
    receipts.some((r) => {
      try {
        lstatSync(r);
        return true;
      } catch {
        return false;
      }
    });
  return { ws, api, state, ending, call, wroteReceipt };
}

const snapshot = (api) =>
  [...api.files()].map(([path, f]) => [path, f.bytes.toString("base64"), f.commits.length]);

/**
 * Runs one ending: the first call writes all it can, then `steps`. Returns the
 * outcome of each later call, with whether the folder-lost exception covers
 * it, and the commit messages of what the destination holds.
 */
export async function runEnding(group, ending, steps) {
  // Removed here, not by the test: a hook the test keeps would keep each workspace's buffers.
  const cleanups = [];
  try {
    return await playOut(world({ after: (f) => cleanups.push(f) }, ending), group, steps);
  } finally {
    for (const f of cleanups) f();
  }
}

async function playOut(w, group, steps) {
  const first = await w.call();
  assert.deepEqual({ lines: first.lines, exit: first.exit }, FIRST[group], "the first call");
  assert.deepEqual(first.err, []);
  const files = snapshot(w.api);
  const writes = w.api.writes().length;
  const outcomes = [];
  let exempt = false;
  for (const step of steps) {
    if (step !== "call") {
      CHANGES[step](w);
      continue;
    }
    const got = await w.call();
    const refused = /^security publish: refused transfer (\S+)$/.exec(got.lines[0] ?? "");
    if (refused !== null) {
      // A final refusal never prints its reason, whatever the folder holds.
      assert.ok(notFinal(w.ending, w.state).has(refused[1]), `${refused[1]} is not final here`);
      if (w.state.folderLost) exempt = true;
    }
    assertNothingPlanted(got);
    outcomes.push({ got: { lines: got.lines, err: got.err, exit: got.exit }, exempt });
    assert.equal(w.api.writes().length, writes, "no later call writes to the destination");
  }
  assert.deepEqual(snapshot(w.api), files, "the entry stays byte for byte, with its commits");
  if (group === "pending") assert.equal(w.wroteReceipt(), false, "no receipt");
  const messages = [];
  for (const f of w.api.files().values()) {
    assertNothingPlanted(JSON.parse(f.bytes).entry);
    for (const c of f.commits) messages.push(c.message);
  }
  assertNothingPlanted(messages);
  return { outcomes, messages };
}

/** One test for each sequence `pick` keeps, each running every ending of `group`. */
export function suite(group, pick = () => true) {
  for (const seq of sequences().filter(pick)) {
    test(`${group}: ${seq.name}`, async () => {
      const runs = [];
      for (const [name, ending] of Object.entries(ENDINGS[group])) {
        runs.push([name, await runEnding(group, ending, seq.steps)]);
      }
      for (const [name, run] of runs.slice(1)) {
        assert.deepEqual(run.messages, runs[0][1].messages, `${name}: the entry's commit message`);
      }
      const calls = runs[0][1].outcomes.length;
      for (let i = 0; i < calls; i += 1) {
        const plain = runs.filter(([, run]) => !run.outcomes[i].exempt);
        for (const [name, run] of plain.slice(1)) {
          assert.deepEqual(
            run.outcomes[i].got,
            plain[0][1].outcomes[i].got,
            `call ${i + 1}: ${name} differs from ${plain[0][0]}`,
          );
        }
      }
    });
  }
}
