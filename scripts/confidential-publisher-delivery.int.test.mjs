// The publisher end to end over the fake GitHub API behind a `fetch` stub,
// with a stand-in age: a clean payload, an actionable payload and an
// incomplete-run subject each deliver and write a receipt; a repeated call
// creates nothing; an unwritable receipt and a failing stdout. Integration:
// it writes a temporary workspace.

import assert from "node:assert/strict";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "node:util";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { PUBLISH_OPTIONS, createPublisher } from "../cli/src/security/publisher.mjs";
import { STOPPED, SUBJECT } from "./audit-delivery-fakes.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  PREVIEW,
  START,
  argvOf,
  assertNothingPlanted,
  assertOneLine,
  capture,
  fetchOver,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";

const RECEIPT_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, "cli/delivery-receipt.schema.json"), "utf8"),
);
const CASES = {
  "a clean payload": SUBJECT["full-clean"],
  "an actionable payload": SUBJECT["full-medium"],
  "an incomplete-run subject": STOPPED,
};

const parse = (argv) =>
  parseArgs({ args: argv, options: PUBLISH_OPTIONS, allowPositionals: true, strict: true });

function publisherOver(ws, api, { stdout } = {}) {
  const { env, reads } = recordingEnv();
  const { fetch, seen } = fetchOver(api);
  const out = capture();
  const publisher = createPublisher({
    stage: PREVIEW,
    fetch,
    env,
    now: () => START,
    seams: ws.age.seams(),
  });
  const run = (over) => publisher.run(parse(argvOf(ws, over)), stdout ? { stdout } : out);
  return { run, out, reads, seen };
}

const creates = (api) => api.writes().length;

for (const [name, subject] of Object.entries(CASES)) {
  test(`${name} delivers, writes a receipt, and a repeated call creates nothing`, async (t) => {
    const ws = workspace(t, subject);
    const api = fakeApi();
    const p = publisherOver(ws, api);
    const first = await p.run();
    assert.equal(first.exit, 0);
    assertOneLine(p.out, "security publish: delivered");
    const expected = Object.hasOwn(subject, "refusal") || !subject.report.findings.length ? 1 : 2;
    assert.equal(creates(api), expected, "one create a part");
    api.assertOnlyTwoWrites();
    const bytes = readFileSync(ws.receipt);
    const receipt = JSON.parse(bytes);
    assert.deepEqual(problems(RECEIPT_SCHEMA, receipt), []);
    assert.equal(lstatSync(ws.receipt).mode & 0o777, 0o600);
    assert.deepEqual(receipt.execution, ws.identity);

    const again = join(ws.root, "receipt-2.json");
    const second = await publisherOver(ws, api).run({ receipt: again });
    assert.equal(second.exit, 0);
    assert.equal(creates(api), expected, "no create on the repeat");
    assert.ok(readFileSync(again).equals(bytes), "the same receipt");
    assertNothingPlanted(p.out.lines);
    assert.deepEqual(p.reads, ["AGENT_KIT_REPORTING_TOKEN", "AGENT_KIT_TRANSFER_IDENTITIES"]);
  });
}

test("an unwritable receipt is pending receipt-unwritten, and the next call writes it with no create", async (t) => {
  const ws = workspace(t, SUBJECT["full-medium"]);
  const api = fakeApi();
  const p = publisherOver(ws, api);
  const got = await p.run({ receipt: join(ws.root, "missing-folder", "receipt.json") });
  assert.equal(got.exit, 3);
  assertOneLine(p.out, "security publish: pending receipt-unwritten");
  const made = creates(api);
  assert.equal(made, 2);
  const next = publisherOver(ws, api);
  assert.equal((await next.run()).exit, 0);
  assertOneLine(next.out, "security publish: delivered");
  assert.equal(creates(api), made);
  assert.deepEqual(problems(RECEIPT_SCHEMA, JSON.parse(readFileSync(ws.receipt))), []);
});

test("a stdout that throws leaves the receipt and the exit as they were", async (t) => {
  const ws = workspace(t, SUBJECT["full-clean"]);
  const p = publisherOver(ws, fakeApi(), {
    stdout: () => {
      throw new Error("stdout closed");
    },
  });
  const got = await p.run();
  assert.equal(got.exit, 0);
  assert.equal(got.status, "delivered");
  assert.deepEqual(problems(RECEIPT_SCHEMA, JSON.parse(readFileSync(ws.receipt))), []);
});

test("a destination that changes before the create suspends, exit 4, and writes no receipt", async (t) => {
  const ws = workspace(t, SUBJECT["full-medium"]);
  const api = fakeApi();
  api.collaborators.push({ id: 7003, login: "other" });
  const p = publisherOver(ws, api);
  const got = await p.run();
  assert.equal(got.exit, 4);
  assertOneLine(p.out, "security publish: suspended destination-changed");
  assert.equal(creates(api), 0);
  assert.throws(() => lstatSync(ws.receipt), { code: "ENOENT" });
});

test("a destination that cannot be read after the listing is pending, exit 3", async (t) => {
  const ws = workspace(t, SUBJECT["full-medium"]);
  const api = fakeApi();
  api.behave.request = (req, real) =>
    req.path.includes("/collaborators") ? { status: 500, headers: {}, body: {} } : real();
  const p = publisherOver(ws, api);
  const got = await p.run();
  assert.equal(got.exit, 3);
  assertOneLine(p.out, "security publish: pending destination-unreadable");
  assert.equal(creates(api), 0);
});
