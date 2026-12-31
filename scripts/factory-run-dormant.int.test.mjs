// Whole runs of `factory run` against a recording made before the host's
// package check existed: the check is dormant without the host's setting, so
// every call, line and file is what it was then. Integration: a made-up home
// folder, over stand-ins for GitHub, git and the Launcher.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { HOST_SETTING } from "../cli/src/factory/run/confidential-handover.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { RECORDING, recordWhole } from "./factory-run-whole-fixtures.mjs";
import { passed, standInTool } from "./host-check-fixtures.mjs";
import { policyText } from "./reporting-eligibility-fixtures.mjs";

const before = JSON.parse(readFileSync(RECORDING, "utf8"));
const lines = (record) => record.map((entry) => JSON.stringify(entry));

test("the recording holds a whole run: a security Stage, its Launcher call and its files", () => {
  for (const record of Object.values(before)) {
    for (const kind of ["run", "start", "launch", "out", "file", "exit"]) {
      assert.ok(
        record.some(([first]) => first === kind),
        kind,
      );
    }
  }
});

test("without a policy and without the setting, a run is what it was", async () => {
  assert.deepEqual(lines(await recordWhole(main)), lines(before.once));
});

test("so is a run that a signal stops", async () => {
  assert.deepEqual(lines(await recordWhole(main, { stop: true })), lines(before.stopped));
});

/** A package tool that would pass every check, so that only its calls tell whether it was asked. */
function toolFor(t) {
  const folder = mkdtempSync(join(tmpdir(), "factory-run-tool-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return standInTool(folder, [passed()]);
}

test("so is one with the host's setting under its tool, and no confidential policy", async (t) => {
  const tool = toolFor(t);
  const env = { [HOST_SETTING]: "/made/up/host.json", [STARTER_VAR]: String(process.ppid) };
  const record = await recordWhole(main, { env, accounts: { hostTool: tool.path } });
  assert.deepEqual(lines(record), lines(before.once));
  assert.deepEqual(tool.calls(), []);
});

test("with a confidential policy and no setting, the audit alone is refused and no tool is called", async (t) => {
  const tool = toolFor(t);
  const state = { policy: policyText("orchestrate"), queued: 8 };
  const record = await recordWhole(main, { state, accounts: { hostTool: tool.path } });
  const said = record.filter(([kind]) => kind === "out").map(([, line]) => line);
  assert.ok(
    said.includes(
      "#7 security: Confidential audit: the host setting AGENT_KIT_CONFIDENTIAL_HOST is not valid.",
    ),
  );
  assert.ok(said.includes("#7 Release: security attempt 1, refused, tokens 0."));
  const launched = record.filter(([kind]) => kind === "launch");
  assert.deepEqual(
    launched.map(([, opts]) => JSON.parse(opts).stage),
    ["plan"],
  );
  assert.deepEqual(record.at(record.findIndex(([kind]) => kind === "exit")), ["exit", "0"]);
  assert.deepEqual(tool.calls(), []);
});
