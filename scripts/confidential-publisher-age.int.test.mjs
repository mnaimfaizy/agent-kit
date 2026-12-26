// Steps 9 to 15 and the three deliveries with the real pinned age and no
// seams: the publisher qualifies age itself and age opens the transfer.
// Inert keys are made with age-keygen and held in memory only. Skipped where
// the pinned age is absent, unless the test image requires it. Integration:
// it writes a temporary workspace and starts age.

import assert from "node:assert/strict";
import { chmodSync, copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseArgs } from "node:util";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { keyId, sealTransfer } from "../cli/src/security/audit-transfer.mjs";
import { PUBLISH_OPTIONS, createPublisher } from "../cli/src/security/publisher.mjs";
import { STOPPED, SUBJECT } from "./audit-delivery-fakes.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";
import { realAge } from "./audit-transfer-fakes.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  IDENTITIES_VAR,
  PREVIEW,
  START,
  TOKEN_VAR,
  argvOf,
  assertNothingPlanted,
  assertOneLine,
  capture,
  fetchOver,
  inertKey,
  recordingEnv,
  sealedWorkspace,
} from "./confidential-publisher-fakes.mjs";

const { age: AGE, keygen: KEYGEN, skip } = realAge();
const RECEIPT_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, "cli/delivery-receipt.schema.json"), "utf8"),
);
const SUBJ = SUBJECT["full-medium"];
const parse = (argv) =>
  parseArgs({ args: argv, options: PUBLISH_OPTIONS, allowPositionals: true, strict: true });

describe("the publisher with the real pinned age", { skip }, () => {
  const key = skip ? null : inertKey(KEYGEN, keyId);
  const other = skip ? null : inertKey(KEYGEN, keyId);
  const identities = (k = key) => JSON.stringify({ [k.id]: k.identity });

  async function run(t, { subject = SUBJ, over = {}, ws, api = fakeApi(), answer, secrets } = {}) {
    const space = ws ?? (await sealedWorkspace(t, subject, { age: AGE, key, sealTransfer }));
    const { env, reads } = recordingEnv({}, { [IDENTITIES_VAR]: identities(), ...secrets });
    const { fetch, seen } = fetchOver(api, { answer });
    const out = capture();
    const publisher = createPublisher({ stage: PREVIEW, fetch, env, now: () => START });
    const got = await publisher.run(parse(argvOf(space, { tool: space.tool, ...over })), out);
    // A delivered result carries the receipt, which holds the destination's id.
    const result = { status: got.status, reason: got.reason, exit: got.exit };
    const said = [...out.lines, JSON.stringify(result)].join("\n");
    assertNothingPlanted(said);
    for (const k of [key, other]) assert.ok(!said.includes(k.identity), "holds an identity");
    return { got, out, reads, seen, api, ws: space };
  }

  const refusedAt = (r, reason) => {
    assert.equal(r.got.exit, 1);
    assertOneLine(r.out, `security publish: refused ${reason}`);
  };

  it("step 9: a file that is not age, and a copy of age others may change", async (t) => {
    const ws = await sealedWorkspace(t, SUBJ, { age: AGE, key, sealTransfer });
    const writable = join(ws.root, "age-writable");
    copyFileSync(AGE, writable);
    chmodSync(writable, 0o775);
    for (const tool of [join(ws.root, "age"), writable]) {
      const r = await run(t, { ws: { ...ws, tool } });
      refusedAt(r, "tool-unapproved");
      assert.deepEqual(r.reads, []);
      assert.deepEqual(r.seen, []);
    }
  });

  it("step 10: an unsafe Checkpoint folder, after age qualified", async (t) => {
    const r = await run(t, { over: { checkpoints: "/proc/self" } });
    refusedAt(r, "checkpoints-unsafe");
    assert.deepEqual(r.reads, []);
    assert.deepEqual(r.seen, []);
  });

  it("steps 11 and 12: a missing identity and a token that is not an installation token", async (t) => {
    const missing = await run(t, { secrets: { [IDENTITIES_VAR]: undefined } });
    refusedAt(missing, "credential-missing");
    const kind = await run(t, { secrets: { [TOKEN_VAR]: "ghp_notAnInstallationToken" } });
    refusedAt(kind, "credential-kind");
    assert.deepEqual([...missing.seen, ...kind.seen], []);
  });

  it("step 13: a key the set lacks, an identity age cannot open with, and the record's destination", async (t) => {
    const wrong = await run(t, { secrets: { [IDENTITIES_VAR]: identities(other) } });
    refusedAt(wrong, "transfer wrong-key");
    // checkTransferKey refuses the held identity, so the refusal is not final.
    const swapped = JSON.stringify({ [key.id]: other.identity });
    const unopenable = await run(t, { secrets: { [IDENTITIES_VAR]: swapped } });
    refusedAt(unopenable, "transfer unopenable");
    assert.deepEqual([...wrong.seen, ...unopenable.seen], []);
    // Another destination in the record is final: one transfer-refused entry, no receipt.
    const elsewhere = await sealedWorkspace(t, SUBJ, {
      age: AGE,
      key,
      sealTransfer,
      record: { destination: 1 },
    });
    const api = fakeApi();
    const mismatch = await run(t, { ws: elsewhere, api });
    assert.equal(mismatch.got.exit, 3);
    assertOneLine(mismatch.out, "security publish: pending");
    const recorded = [...api.files().values()].map((f) => JSON.parse(f.bytes).entry.result);
    assert.deepEqual(recorded, [{ state: "no-valid-result", reason: "transfer-refused" }]);
    assert.throws(() => readFileSync(elsewhere.receipt), { code: "ENOENT" });
  });

  it("steps 14 and 15: an unreadable listing and a second repository write nothing", async (t) => {
    const unreadable = await run(t, { answer: () => ({ status: 500, headers: {}, body: {} }) });
    refusedAt(unreadable, "reach-unreadable");
    const api = fakeApi();
    api.installed.push({ id: 9002, full_name: "owner/other" });
    const second = await run(t, { api });
    refusedAt(second, "reach-mismatch");
    assert.deepEqual([...unreadable.api.writes(), ...second.api.writes()], []);
  });

  for (const [name, subject] of Object.entries({
    "a clean payload": SUBJECT["full-clean"],
    "an actionable payload": SUBJECT["full-medium"],
    "an incomplete-run subject": STOPPED,
  })) {
    it(`${name} delivers, writes a valid receipt, and a repeat creates nothing`, async (t) => {
      const api = fakeApi();
      const first = await run(t, { subject, api });
      assert.equal(first.got.exit, 0);
      assertOneLine(first.out, "security publish: delivered");
      const receipt = JSON.parse(readFileSync(first.ws.receipt, "utf8"));
      assert.deepEqual(problems(RECEIPT_SCHEMA, receipt), []);
      const writes = api.writes().length;
      const receipt2 = join(first.ws.root, "receipt-2.json");
      const again = await run(t, { ws: first.ws, api, over: { receipt: receipt2 } });
      assert.equal(again.got.exit, 0);
      assert.equal(api.writes().length, writes, "the repeat creates nothing");
      assert.ok(readFileSync(receipt2).equals(readFileSync(first.ws.receipt)));
    });
  }
});
