// What a later call of the publisher does once a record exists: a lost answer
// for a report too large to file adds no second record, an App whose reach
// cannot be shown writes nothing and leaves the next call its answer, and a
// report edited after its delivery suspends without a reason. Integration:
// each test writes a temporary workspace, over a fake GitHub API.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseArgs } from "node:util";

import { BODY_LIMIT as DESTINATION_LIMIT } from "../cli/src/security/confidential-destination.mjs";
import { createPublisher, PUBLISH_OPTIONS } from "../cli/src/security/publisher.mjs";
import { SUBJECT } from "./audit-delivery-fakes.mjs";
import { commitFile, fakeApi } from "./confidential-destination-fakes.mjs";
import {
  argvOf,
  assertOneLine,
  capture,
  fetchOver,
  PREVIEW,
  recordingEnv,
  START,
  workspace,
} from "./confidential-publisher-fakes.mjs";
import { BODY_LIMIT, TOO_LARGE } from "./confidential-publisher-unsaid.mjs";

const FAILED = { status: 500, headers: {}, body: {} };
const DELIVERED = { line: "security publish: delivered", exit: 0, receipt: true };
const PENDING = { line: "security publish: pending", exit: 3, receipt: false };
const parse = (args) =>
  parseArgs({ args, options: PUBLISH_OPTIONS, allowPositionals: true, strict: true });

/** One host and its destination. Each call gets a receipt path of its own. */
function hostOf(t, subject) {
  const ws = workspace(t, subject);
  const api = fakeApi();
  let calls = 0;
  /** Calls the publisher, and gives the receipt's bytes, or null. */
  const call = async (expected) => {
    calls += 1;
    const receipt = join(ws.root, `receipt-${calls}.json`);
    const out = capture();
    const got = await createPublisher({
      stage: PREVIEW,
      fetch: fetchOver(api).fetch,
      env: recordingEnv().env,
      now: () => START,
      seams: ws.age.seams(),
    }).run(parse(argvOf(ws, { receipt })), out);
    assertOneLine(out, expected.line);
    assert.equal(got.exit, expected.exit);
    assert.equal(existsSync(receipt), expected.receipt);
    api.assertOnlyTwoWrites();
    return expected.receipt ? readFileSync(receipt, "utf8") : null;
  };
  /** Everything a call could have written: the destination's records and the checkpoints. */
  const written = () => ({
    entries: [...api.files()].map(([path, { bytes, commits }]) => [
      path,
      bytes.toString("base64"),
      commits.length,
    ]),
    issues: structuredClone(api.issues),
    checkpoints: readdirSync(ws.checkpoints, { recursive: true }).sort(),
  });
  return { api, call, written };
}

describe("the answer to the write of a record is lost, for a report too large to file", () => {
  const LOST = {
    "the connection fails": async (real) => {
      await real();
      throw new Error("the connection was closed");
    },
    "a gateway answers instead": async (real) => {
      await real();
      return { status: 502, headers: {}, body: null };
    },
  };
  for (const [how, lose] of Object.entries(LOST)) {
    it(`${how}: later calls leave the record as it is, and add none`, async (t) => {
      assert.equal(BODY_LIMIT, DESTINATION_LIMIT);
      const { api, call, written } = hostOf(t, TOO_LARGE);
      api.behave.request = (req, real) => (req.method === "GET" ? real() : lose(real));
      await call(PENDING);
      const { entries, issues } = written();
      assert.equal(entries.length, 1);
      assert.equal(entries[0][2], 1, "one commit");
      assert.deepEqual(issues, []);
      const { entry } = JSON.parse(Buffer.from(entries[0][1], "base64").toString("utf8"));
      assert.deepEqual(entry.result, { state: "report-expected" });

      delete api.behave.request;
      for (let i = 0; i < 3; i += 1) {
        await call(PENDING);
        assert.deepEqual({ entries, issues }, { entries: written().entries, issues: api.issues });
      }
      assert.equal(api.writes().length, 1, "one write in four calls");
    });
  }

  it("a record that lands after the call is not written again", async (t) => {
    const { api, call, written } = hostOf(t, TOO_LARGE);
    let land;
    api.behave.request = (req, real) => {
      if (req.method === "GET") return real();
      land = real;
      throw new Error("the connection was closed");
    };
    await call(PENDING);
    await call(PENDING);
    assert.deepEqual(written().entries, []);
    assert.equal(api.writes().length, 1, "a write that was sent is not sent twice");

    delete api.behave.request;
    land();
    const { entries } = written();
    assert.equal(entries.length, 1);
    for (let i = 0; i < 2; i += 1) {
      await call(PENDING);
      assert.deepEqual(written().entries, entries);
    }
    assert.equal(api.writes().length, 1);
  });
});

describe("the App's reach after a record exists", () => {
  const listing = (req) => req.path.startsWith("/installation/repositories");
  /** Each breaks the reach, and gives what removes the cause. */
  const REACH = {
    "step 14, a listing that fails": {
      line: "security publish: refused reach-unreadable",
      breaks(api) {
        api.behave.request = (req, real) => (listing(req) ? FAILED : real());
        return () => delete api.behave.request;
      },
    },
    "step 15, one more repository": {
      line: "security publish: refused reach-mismatch",
      breaks(api) {
        api.installed.push({ ...structuredClone(api.repo), id: api.repo.id + 1, name: "other" });
        return () => api.installed.pop();
      },
    },
    "step 15, no repository": {
      line: "security publish: refused reach-mismatch",
      breaks(api) {
        const none = { status: 200, headers: {}, body: { total_count: 0, repositories: [] } };
        api.behave.request = (req, real) => (listing(req) ? none : real());
        return () => delete api.behave.request;
      },
    },
  };
  /** What stands before, and the answer that a call without the fault gives. */
  const BEFORE = {
    "a delivery that is complete": {
      subject: SUBJECT["full-medium"],
      first: DELIVERED,
      then: DELIVERED,
      later: 0,
    },
    "a delivery whose report is not filed yet": {
      subject: SUBJECT["full-medium"],
      // The destination cannot be read any more once the entry is written.
      during(api) {
        api.behave.request = (req, real) =>
          api.writes().length > 0 && req.path.includes("/collaborators") ? FAILED : real();
      },
      first: PENDING,
      then: DELIVERED,
      later: 1,
    },
    "a report too large to file": { subject: TOO_LARGE, first: PENDING, then: PENDING, later: 0 },
  };
  for (const [step, { line, breaks }] of Object.entries(REACH)) {
    for (const [before, { subject, during, first, then, later }] of Object.entries(BEFORE)) {
      it(`${step}, over ${before}: nothing is written, and the next call goes on`, async (t) => {
        const { api, call, written } = hostOf(t, subject);
        during?.(api);
        const receipt = await call(first);
        delete api.behave.request;
        const stood = written();
        assert.equal(stood.entries.length, 1);
        const writes = api.writes().length;

        const mend = breaks(api);
        for (let i = 0; i < 2; i += 1) {
          await call({ line, exit: 1, receipt: false });
          assert.deepEqual(written(), stood);
        }
        mend();
        const next = await call(then);
        if (receipt !== null) assert.equal(next, receipt, "the same receipt");
        assert.equal(api.writes().length, writes + later);
        assert.deepEqual(written().entries, stood.entries);
      });
    }
  }
});

describe("a report changed after its delivery", () => {
  const EDITS = {
    "its text": (api) => (api.issues[0].body += "\nA line that was added.\n"),
    "a word of it": (api) => {
      const { body } = api.issues[0];
      api.issues[0].body = body.replace(/handler/, "helper");
      assert.notEqual(api.issues[0].body, body);
    },
    "its title": (api) => (api.issues[0].title += " (edited)"),
    "the bytes of its entry": (api) => {
      const [[path, { bytes }]] = api.files();
      commitFile(api, path, Buffer.concat([bytes, Buffer.from("\n")]));
    },
    // As a rewritten history would leave it.
    "the bytes of its entry, still in one commit": (api) => {
      const [[path, file]] = api.files();
      api.files().set(path, { ...file, bytes: Buffer.concat([file.bytes, Buffer.from("\n")]) });
    },
  };
  for (const [what, edit] of Object.entries(EDITS)) {
    it(`${what}: the first call after it suspends, and gives no reason`, async (t) => {
      const { api, call, written } = hostOf(t, SUBJECT["full-medium"]);
      await call(DELIVERED);
      edit(api);
      const { entries, issues } = written();
      const writes = api.writes().length;
      await call({ line: "security publish: suspended", exit: 4, receipt: false });
      await call({ line: "security publish: refused suspended", exit: 1, receipt: false });
      assert.deepEqual({ entries, issues }, { entries: written().entries, issues: api.issues });
      assert.equal(api.writes().length, writes);
    });
  }
});
