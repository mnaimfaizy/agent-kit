// Contract for the structured Stage result (cli/src/stage/result.mjs): the
// legacy title and body and the version 1 shape are both read, every
// malformed file is refused, and the three readers (the CLI's, the Launcher's
// and the publisher's own copy) agree on each fixture in
// scripts/fixtures/stage-result/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { invalidResult } from "../.github/agent-runtime/implement-publish.mjs";
import {
  invalid as launcherInvalid,
  MAX_RESULT_BYTES as LAUNCHER_CAP,
} from "../cli/src/stage/implement.mjs";
import {
  invalidStageResult,
  MAX_RESULT_BYTES,
  normaliseStageResult,
  parseStageResult,
  STAGE_OUTCOMES,
} from "../cli/src/stage/result.mjs";

const DIR = new URL("./fixtures/stage-result/", import.meta.url);
const fixtures = (kind) =>
  readdirSync(new URL(`${kind}/`, DIR))
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ name, data: readFileSync(new URL(`${kind}/${name}`, DIR)) }));

describe("the Stage result contract", () => {
  it("has a fixture for every outcome and for the legacy shape", () => {
    const seen = new Set(
      fixtures("valid").map(({ data }) => normaliseStageResult(JSON.parse(data)).outcome),
    );
    assert.deepEqual([...seen].sort(), [...STAGE_OUTCOMES].sort());
    assert.ok(fixtures("valid").some(({ data }) => normaliseStageResult(JSON.parse(data)).legacy));
  });

  for (const { name, data } of fixtures("valid")) {
    it(`reads ${name}`, () => {
      assert.equal(invalidStageResult(data), null);
      assert.equal(parseStageResult(data).ok, true);
    });
  }

  for (const { name, data } of fixtures("invalid")) {
    it(`refuses ${name} in the kit's words alone`, () => {
      const reason = invalidStageResult(data);
      assert.match(reason, /schema/);
      assert.equal(parseStageResult(data).ok, false);
      // A value the agent wrote never comes back in the reason.
      const hostile = invalidStageResult(
        Buffer.from(JSON.stringify({ title: "AGENT-TEXT", body: 3 })),
      );
      assert.doesNotMatch(hostile, /AGENT-TEXT/);
    });
  }

  it("is read the same by the Launcher and the publisher's copy", () => {
    for (const { name, data } of [...fixtures("valid"), ...fixtures("invalid")]) {
      const cli = invalidStageResult(data) === null;
      assert.equal(launcherInvalid(data) === null, cli, `Launcher: ${name}`);
      assert.equal(invalidResult(data) === null, cli, `publisher: ${name}`);
    }
  });

  it("refuses what is not JSON, and what is too big, before reading it", () => {
    assert.match(invalidStageResult(Buffer.from("done\n")), /not JSON/);
    const big = Buffer.from(JSON.stringify({ title: "t", body: "b".repeat(MAX_RESULT_BYTES) }));
    assert.match(invalidStageResult(big), /over the size cap/);
    assert.match(invalidResult(big), /over the size cap/);
    assert.match(invalidStageResult(Buffer.from("null")), /schema/);
  });

  it("holds the Launcher's size cap equal to the contract's", () => {
    assert.equal(LAUNCHER_CAP, MAX_RESULT_BYTES);
  });

  it("reads a legacy result as complete work whose only text is its body", () => {
    const result = normaliseStageResult({ title: "t", body: "b" });
    assert.deepEqual(result, {
      legacy: true,
      outcome: "complete",
      title: "t",
      changes: "b",
      outstanding: [],
    });
  });

  it("gives a version 1 result an empty outstanding list when it has none", () => {
    const result = normaliseStageResult({
      version: 1,
      outcome: "complete",
      title: "t",
      changes: "c",
    });
    assert.deepEqual(result.outstanding, []);
    assert.equal(result.legacy, false);
  });

  it("refuses to normalise what is not a result", () => {
    assert.throws(() => normaliseStageResult({ title: "t" }), /not a Stage result/);
  });
});
