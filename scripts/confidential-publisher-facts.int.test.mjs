// The publisher's Execution facts: step 7 reads them, a value each row of the
// facts table accepts and one it refuses; `--transfer` only with handover
// `transfer`; `none` records one `nothing-handed-over` entry with no receipt;
// the entry's `kit` is the facts'. Then the result line of rule 6 for an
// unreadable store and a lost Checkpoint folder. A stand-in age opens the
// transfer. Integration: it writes a temporary workspace.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "node:util";

import { checkpointKey, deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import { createPublisher, PUBLISH_OPTIONS } from "../cli/src/security/publisher.mjs";
import { CLI_VERSION } from "../cli/src/tags.mjs";
import { SUBJECT } from "./audit-delivery-fakes.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  PREVIEW,
  REPO_ID,
  START,
  argvOf,
  assertOneLine,
  capture,
  fetchOver,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";

const SUBJ = SUBJECT["full-medium"];
const NONE = { handover: { state: "none" } };
const parse = (argv) =>
  parseArgs({ args: argv, options: PUBLISH_OPTIONS, allowPositionals: true, strict: true });

function world(t) {
  const ws = workspace(t, SUBJ);
  const api = fakeApi();
  let n = 0;
  const call = async (over = {}) => {
    const { env } = recordingEnv();
    const { fetch, seen } = fetchOver(api);
    const out = capture();
    const publisher = createPublisher({
      stage: PREVIEW,
      fetch,
      env,
      now: () => START,
      seams: ws.age.seams(),
    });
    const receipt = `${ws.receipt}.${++n}`;
    const got = await publisher.run(parse(argvOf(ws, { receipt, ...over })), out);
    return { got, out, seen, receipt };
  };
  return { ws, api, call };
}
const entries = (api) => [...api.files().values()].map((f) => JSON.parse(f.bytes).entry);
const noTransfer = { transfer: undefined };

// Each row of the facts table: a value it accepts, and one it refuses.
const ROWS = {
  version: [1, 2],
  destination: [REPO_ID, 0],
  key: [null, "sha256:short"],
  run: [
    { id: "host.run:9", attempt: 3 },
    { id: "host-run", attempt: 0 },
  ],
  harness: ["custom:my-harness", "not-listed"],
  kit: ["1.2.3-rc.4", "v1.2.3"],
  usage: [
    { state: "known", tokens: 0 },
    { state: "known", tokens: -1 },
  ],
};

for (const [row, [good, bad]] of Object.entries(ROWS)) {
  test(`step 7: the facts' ${row} accepts one value and refuses another`, async (t) => {
    const w = world(t);
    if (good !== null) w.ws.facts({ [row]: good });
    const ok = await w.call();
    assert.equal(ok.got.status, "delivered", `${row} accepted`);
    const v = world(t);
    v.ws.facts({ [row]: bad });
    const r = await v.call();
    assertOneLine(r.out, "security publish: refused input-invalid");
    assert.deepEqual(r.seen, [], "no request");
  });
}

test("step 7: the execution and the handover each accept one value and refuse another", async (t) => {
  for (const [over, argv, line] of [
    [{ execution: { version: 1 } }, {}, "security publish: refused input-invalid"],
    [{ handover: { state: "transfer", size: 0, sha256: "0".repeat(64) } }, {}, null],
    [{ handover: { state: "none", reason: "seal-refused" } }, noTransfer, null],
    [NONE, {}, null],
    [{}, noTransfer, null],
    [NONE, noTransfer, "security publish: pending"],
  ]) {
    const w = world(t);
    w.ws.facts(over);
    const r = await w.call(argv);
    assertOneLine(r.out, line ?? "security publish: refused input-invalid");
  }
});

test("handover none: one nothing-handed-over entry with the facts' kit, and no receipt", async (t) => {
  const w = world(t);
  w.ws.facts({ ...NONE, kit: "0.0.1" });
  const r = await w.call(noTransfer);
  assertOneLine(r.out, "security publish: pending");
  assert.equal(r.got.exit, 3);
  const [entry, ...more] = entries(w.api);
  assert.deepEqual(more, []);
  assert.deepEqual(entry.result, { state: "no-valid-result", reason: "nothing-handed-over" });
  assert.equal(entry.kit, "0.0.1", "the facts' kit, not the publisher's");
  assert.notEqual(entry.kit, CLI_VERSION);
  assert.equal(w.ws.age.calls.length, 0, "none opens nothing");
  assert.deepEqual(
    readdirSync(w.ws.root).filter((f) => f.startsWith("receipt")),
    [],
  );
});

test("step 13: a file of the recorded size whose SHA-256 differs is changed", async (t) => {
  const w = world(t);
  const facts = w.ws.facts({});
  writeFileSync(w.ws.transfer, "x".repeat(facts.handover.size));
  const r = await w.call();
  assertOneLine(r.out, "security publish: refused transfer changed");
  assert.equal(w.ws.age.calls.length, 0);
});

test("step 13: a refusal that is not final over a store that cannot be read only looks", async (t) => {
  const w = world(t);
  const delivery = deliveryIdentity(w.ws.identity, REPO_ID);
  const folder = join(w.ws.checkpoints, checkpointKey(delivery));
  mkdirSync(folder);
  chmodSync(folder, 0o777);
  const r = await w.call({ "not-after": String(START) });
  assert.equal(r.got.status, "pending", "it went on to look");
  assertOneLine(r.out, "security publish: pending");
  assert.deepEqual(w.api.writes(), []);
});

test("a lost Checkpoint folder after a no-result entry: suspended, with no reason shown", async (t) => {
  const w = world(t);
  w.ws.facts(NONE);
  await w.call(noTransfer);
  for (const name of readdirSync(w.ws.checkpoints)) {
    rmSync(join(w.ws.checkpoints, name), { recursive: true });
  }
  const r = await w.call(noTransfer);
  assert.equal(r.got.status, "suspended");
  assert.equal(r.got.reason, "ownership-uncertain");
  assert.equal(r.got.exit, 4);
  assertOneLine(r.out, "security publish: suspended");
  assert.equal(entries(w.api).length, 1);
});
