// A sealed audit through the whole Launcher with the real pinned age: the tool
// check, the seal, and the file it wrote, opened as the publisher opens it. The
// key pair is made for the run and held in memory. Integration, and skipped where
// the pinned age is absent, unless the test image requires it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  keyId,
  openTransfer,
  qualifyTransferTool,
  TRANSFER_SIZE,
} from "../cli/src/security/audit-transfer.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { headOf, REPO, sealed, spyGate } from "./audit-sealed-fixtures.mjs";
import { realAge } from "./audit-transfer-fakes.mjs";
import { stageHost } from "./cli-stage-fixtures.mjs";
import { DESTINATION, SOURCE } from "./reporting-eligibility-fixtures.mjs";
import { JOB, SUBJECT, trapRealFetch } from "./start-proof-fixtures.mjs";

trapRealFetch();
const { age: AGE, keygen: KEYGEN, skip } = realAge();

describe("with the real pinned age", { skip }, () => {
  it("a held, a stopped and an unreadable report give what the publisher can open, or nothing", async () => {
    assert.deepEqual(qualifyTransferTool(AGE), { ok: true });
    const made = spawnSync(KEYGEN, [], { env: { PATH: "" }, encoding: "utf8" });
    const identity = made.stdout.split("\n").find((l) => l.startsWith("AGE-SECRET-KEY-PQ-1"));
    const recipient = /^# public key: (age1pq1\S+)$/m.exec(made.stdout)?.[1];
    assert.ok(identity && recipient, "age-keygen made a post-quantum pair");
    const id = keyId(recipient);
    const keys = { version: 1, keys: [{ id, recipient, state: "active" }] };
    const { gate } = spyGate({ refused: null, admitted: { destination: DESTINATION, keys } });
    const turns = "agent-kit-deep-scan: Claude Code reached its turn limit\n";
    const report = fixture("pr-introduced");
    const sizes = new Set();
    for (const [word, state, host] of [
      ["held", "completed", { report }],
      ["incomplete", "stopped", { report, extra: { "~set -eu": { status: 1, stdout: turns } } }],
      ["incomplete", null, { report: "none\n" }],
    ]) {
      const res = await sealed({
        host: stageHost(host),
        opts: { agePath: AGE, gate, sealSeams: undefined },
      });
      assert.equal(res.code, 0);
      const handover = JSON.parse(res.left["handover.json"].bytes.toString("utf8"));
      assert.equal(handover.word, word);
      if (state === null) {
        assert.deepEqual([handover.ciphertext, res.left.sealed], ["none", undefined]);
        continue;
      }
      assert.ok(handover.ciphertext.size > TRANSFER_SIZE);
      sizes.add(handover.ciphertext.size);
      const execution = `workflow:${SOURCE}:${JOB.runId}`;
      const head = headOf(REPO);
      const run = { version: 1, source: SOURCE, mode: "pr", head, base: SUBJECT.base, execution };
      const opened = await openTransfer({
        tool: AGE,
        keys,
        identities: { [id]: identity },
        expected: {
          execution: run,
          destination: DESTINATION,
          not_after: handover.expires_at,
          key: id,
        },
        ciphertext: join(res.folder, "sealed"),
        now: Date.now(),
      });
      assert.equal(opened.ok, true);
      assert.equal(opened.subject.envelope.completion.state, state);
    }
    assert.equal(sizes.size, 1, "the size of the transfer says nothing of its subject");
  });
});
