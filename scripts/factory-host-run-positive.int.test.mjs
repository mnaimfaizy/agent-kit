// The host reader, positive evidence: a run that ended with a clean word and
// was delivered gives its item, its receipt and `pass`, also once the engine
// removed the request and the sealed file. Integration: one test runs the
// engine's own audit, over stand-ins for every runtime.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { readHostSettings, HOST_SETTING } from "../cli/src/factory/run/confidential-handover.mjs";
import { readHostRun } from "../cli/src/factory/security/host-run.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import {
  accountsOf,
  audit,
  BASE as ENGINE_BASE,
  confidentialOf,
  makeWorld,
  putDelivered,
  receiptOf as receiptIn,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import { AT } from "./execution-authority-fixtures.mjs";
import { resultLine } from "./host-package.mjs";
import {
  ARCHIVE,
  BASE,
  HEAD,
  KEY,
  makeHost,
  NONCE,
  reading,
  receiptOf,
  SOURCE,
  DESTINATION,
} from "./host-run-fixtures.mjs";
import { SOURCE as ENGINE_SOURCE } from "./reporting-eligibility-fixtures.mjs";

const filesOf = (host) =>
  readdirSync(host.at(), { recursive: true })
    .sort()
    .map((path) => {
      const { mode, mtimeMs } = statSync(host.at(path));
      return [path, mode, mtimeMs];
    });

test("a clean run with its receipt gives its item, the receipt and `pass`", (t) => {
  const host = makeHost(t);
  const before = filesOf(host);
  const answer = reading(host);
  assert.deepEqual(answer, {
    state: "found",
    item: {
      kind: "host",
      claim: NONCE,
      source: SOURCE,
      mode: "pr",
      head: HEAD,
      base: BASE,
      key: KEY,
      implementation: `sha256:${ARCHIVE}`,
      attempt: 1,
      completed: true,
      at: AT,
    },
    receipt: receiptOf(),
    result: "pass",
    destination: DESTINATION,
  });
  assert.ok(Object.isFrozen(answer) && Object.isFrozen(answer.item));
  assert.deepEqual(filesOf(host), before, "it writes nothing");
});

test("the sealed file, the hand-over file and the hand-over's mark are not needed any more", (t) => {
  const host = makeHost(t, { record: { handed_over: undefined } });
  for (const name of ["transfer.age", "handover.json"]) {
    rmSync(join(host.recordPath, "..", name));
  }
  assert.equal(reading(host).result, "pass");
});

test("the `archive` of the host package check's line is accepted as it stands", (t) => {
  const line = JSON.parse(
    resultLine({
      archiveSha256: ARCHIVE,
      package: "release",
      product: { name: "@mnaimfaizy/agent-kit", version: "1.0.0" },
      expectedSha256: "1".repeat(64),
      approvalSha256: "2".repeat(64),
      verifierCommit: "3".repeat(40),
      consumerCommit: null,
      packageRoot: "/made-up",
    }),
  );
  const answer = reading(makeHost(t, { result: line }));
  assert.deepEqual([answer.state, answer.item.implementation], ["found", `sha256:${ARCHIVE}`]);
});

test("the engine's own run, delivered and cleaned up, gives `pass`", async () => {
  const world = withHost(makeWorld({ report: fixture("pr-clean") }));
  await audit(world);
  const engine = confidentialOf(world);
  engine.finish(world.claim);
  // What the publisher's account writes beside the receipt, of the same archive.
  const recorded = JSON.parse(readFileSync(join(world.folder, "record.json"))).package;
  putDelivered(world, { version: 1, result: recorded.result, after: "passed" });
  await engine.atSweep(new AbortController().signal);
  assert.ok(!existsSync(join(world.folder, "transfer.age")));

  const accounts = accountsOf(world.root);
  const { settings } = readHostSettings({ [HOST_SETTING]: world.at("host.json") }, accounts);
  const answer = readHostRun(
    {
      claim: { engine: "orchestrate", claim: world.claim, stage: "security" },
      issue: Number(world.run.options.issue),
      source: ENGINE_SOURCE,
      revision: { mode: "pr", head: world.run.head, base: ENGINE_BASE },
      stateDir: world.run.stateDir,
      host: settings,
    },
    { look: accounts.look },
  );
  assert.deepEqual([answer.state, answer.result], ["found", "pass"]);
  assert.equal(answer.item.completed, true);
  assert.equal(
    answer.item.at,
    JSON.parse(readFileSync(join(world.folder, "record.json"))).ended_at,
  );
  assert.deepEqual(answer.receipt, receiptIn(world));
});
