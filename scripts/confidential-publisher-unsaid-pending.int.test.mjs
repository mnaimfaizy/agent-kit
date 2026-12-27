// "Nothing shows" for the pending group: nothing handed over, each final
// refusal and a report too large to file give the same line, error output
// and exit on every later call, after each lasting change and each pair, and
// none gets a receipt. A destination unreadable from the first call gives
// the group's first line too. The table is in `confidential-publisher-unsaid.mjs`.
// Integration: it writes temporary workspaces.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BODY_LIMIT } from "../cli/src/security/confidential-destination.mjs";
import * as publisher from "../cli/src/security/publisher.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import { SUBJ } from "./confidential-publisher-endings.mjs";
import {
  BODY_LIMIT as LIMIT_USED,
  CHANGES,
  FIRST,
  TOO_LARGE,
  suite,
  useModules,
  world,
} from "./confidential-publisher-unsaid.mjs";

useModules({ publisher, fakeApi });
suite("pending");

test("pending: a destination unreadable from the first call gives the group's line", async (t) => {
  const w = world(t, { subject: SUBJ });
  CHANGES["the destination unreadable"](w);
  const got = await w.call();
  assert.deepEqual({ lines: got.lines, exit: got.exit }, FIRST.pending);
  assert.deepEqual(got.err, []);
  assert.deepEqual(w.api.writes(), [], "nothing written");
  assert.equal(w.wroteReceipt(), false);
});

test("pending: a report too large to file has one report-expected entry, no issue and no receipt; suspended once the folder is lost", async (t) => {
  assert.equal(LIMIT_USED, BODY_LIMIT, "the table's limit is the destination's");
  const w = world(t, { subject: TOO_LARGE });
  for (let i = 0; i < 2; i += 1) {
    const got = await w.call();
    assert.deepEqual({ lines: got.lines, exit: got.exit }, FIRST.pending);
  }
  const [file, ...more] = [...w.api.files().values()];
  assert.deepEqual(more, [], "one entry");
  const { entry } = JSON.parse(file.bytes);
  assert.deepEqual(entry.result, { state: "report-expected" });
  assert.deepEqual(entry.completion, { state: "completed" });
  assert.equal(file.commits.length, 1);
  assert.equal(w.api.issues.length, 0, "no Report issue");
  assert.equal(w.wroteReceipt(), false);
  CHANGES["the Checkpoint folder lost"](w);
  const lost = await w.call();
  assert.equal(lost.status, "suspended");
  assert.deepEqual(lost.lines, ["security publish: suspended"]);
  assert.equal(w.wroteReceipt(), false);
});
