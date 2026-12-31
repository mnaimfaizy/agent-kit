// Whole runs of `factory run` against a recording made before the host's
// package check existed: the check is dormant without the host's setting, so
// every call, line and file is what it was then. Integration: a made-up home
// folder, over stand-ins for GitHub, git and the Launcher.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { RECORDING, recordWhole } from "./factory-run-whole-fixtures.mjs";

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
