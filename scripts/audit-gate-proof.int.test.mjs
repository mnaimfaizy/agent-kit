// The audit gate with a Start proof: only one makes a run's kind `workflow`,
// its source and commit are what Reporting eligibility judges, and only an
// admitted run gives the destination and the keys. The production gate still
// refuses each. Integration: it makes small scratch Git repositories.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";

import { runnerFor } from "../cli/src/exec.mjs";
import { checkAuditPath, createAuditGate, POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import {
  COMMIT,
  DESTINATION,
  INSPECTED,
  KEYS,
  NOW,
  OTHER,
  PREVIEW,
  PRIVATE_TEXT,
  SOURCE,
  admitting,
  fakeVerifier,
  policyText,
} from "./reporting-eligibility-fixtures.mjs";

const runner = runnerFor("deep-scan");
const tmp = mkdtempSync(join(tmpdir(), "agent-kit-gate-proof-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args[0]} failed`);
  return r.stdout.trim();
}

/** A repository whose one commit holds `policy`, or no policy for null. */
function repo(policy) {
  const root = mkdtempSync(join(tmp, "r-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "README.md"), "app\n");
  if (policy !== null) {
    mkdirSync(dirname(join(root, POLICY_PATH)), { recursive: true });
    writeFileSync(join(root, POLICY_PATH), policy);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { root, commit: git(root, "rev-parse", "HEAD") };
}

const FACTS = INSPECTED.map((id) => ({ id, value: true }));
const PROOF = Object.freeze({ source: SOURCE, commit: COMMIT });
const NONE = repo(null);
const PRIVATE = repo(PRIVATE_TEXT);
const CONFIDENTIAL = repo(policyText("workflow"));
const ORCHESTRATE = repo(policyText("orchestrate"));

function admittingGate(profile = "workflow", facts = FACTS) {
  const { reportingEligibility } = createReportingEligibility({
    stage: PREVIEW,
    verifier: fakeVerifier(admitting(profile)),
    now: () => NOW,
  });
  const inputs = [];
  const eligibility = (input) => {
    inputs.push(input);
    return reportingEligibility(input);
  };
  return { gate: createAuditGate({ eligibility, facts }), inputs };
}
const ask = (gate, where, over = {}) =>
  gate({ runner, ...where, deepScan: false, fixPass: false, ...over });

describe("the production gate with a Start proof", () => {
  it("still refuses every confidential run, and takes no source or profile but its own", () => {
    const cases = [
      [CONFIDENTIAL, {}, "dormant"],
      [CONFIDENTIAL, { proof: { ...PROOF, source: OTHER } }, "source-not-permitted"],
      [CONFIDENTIAL, { repositoryId: OTHER }, "dormant"],
      [CONFIDENTIAL, { fixPass: true }, "unsupported-combination"],
      [CONFIDENTIAL, { deepScan: true }, "deep-scan"],
      [ORCHESTRATE, {}, "unsupported-profile"],
      [repo("not json"), {}, "settings-invalid"],
      [
        repo(policyText("workflow", { transfer_keys: { version: 1, keys: [] } })),
        {},
        "no-active-key",
      ],
    ];
    for (const [i, [where, over, refused]] of cases.entries()) {
      const answer = ask(checkAuditPath, where, { proof: PROOF, ...over });
      assert.deepEqual(answer, { refused }, `case ${i}`);
    }
  });

  it("gives no `admitted` with no policy or a private one", () => {
    for (const where of [NONE, PRIVATE]) {
      assert.deepEqual(ask(checkAuditPath, where, { proof: PROOF }), { refused: null });
    }
  });

  it("refuses a proof whose source or commit has no form", () => {
    for (const proof of [
      {},
      { source: SOURCE },
      { commit: COMMIT },
      { ...PROOF, source: String(SOURCE) },
      { ...PROOF, commit: "main" },
    ]) {
      assert.deepEqual(ask(checkAuditPath, CONFIDENTIAL, { proof }), { refused: "input-invalid" });
    }
  });

  it("takes neither the kind workflow nor another kind beside a proof", () => {
    for (const over of [
      { kind: "workflow" },
      { kind: "workflow", proof: PROOF },
      { kind: "orchestrate", proof: PROOF },
    ]) {
      assert.throws(() => ask(checkAuditPath, CONFIDENTIAL, over), TypeError);
    }
  });
});

describe("the test-only gate", () => {
  it("gives an admitted run its policy's destination and keys, frozen", () => {
    const { gate, inputs } = admittingGate();
    const answer = ask(gate, CONFIDENTIAL, { proof: { ...PROOF, repository: "x/y", run: "1" } });
    assert.deepEqual(answer, { refused: null, admitted: { destination: DESTINATION, keys: KEYS } });
    assert.ok(Object.isFrozen(answer.admitted));
    assert.equal(inputs.length, 1);
    assert.deepEqual(inputs[0].run, {
      kind: "workflow",
      source: SOURCE,
      deep_scan: false,
      fix_pass: false,
      email: false,
    });
    assert.deepEqual(inputs[0].kit, { commit: COMMIT });
    assert.deepEqual(inputs[0].facts, FACTS);
  });

  it("judges the proof's commit and the facts it was made with", () => {
    const other = { ...PROOF, commit: "ab".repeat(20) };
    assert.deepEqual(ask(admittingGate().gate, CONFIDENTIAL, { proof: other }), {
      refused: "qualification-mismatch",
    });
    assert.deepEqual(ask(admittingGate("workflow", []).gate, CONFIDENTIAL, { proof: PROOF }), {
      refused: "protection-missing",
    });
  });

  it("admits nothing without a proof: a person's run is refused, an engine's is as today", () => {
    assert.deepEqual(ask(admittingGate().gate, CONFIDENTIAL), { refused: "unsupported-profile" });
    const engine = { kind: "orchestrate", repositoryId: SOURCE };
    const { reportingEligibility } = createReportingEligibility({
      stage: PREVIEW,
      verifier: fakeVerifier(admitting("orchestrate")),
      now: () => NOW,
    });
    // The engine passes no kit, which the check refuses, so the kit is added here.
    const eligibility = (input) => reportingEligibility({ ...input, kit: { commit: COMMIT } });
    const gate = createAuditGate({ eligibility, facts: FACTS });
    assert.deepEqual(ask(gate, ORCHESTRATE, engine), { refused: "admitted" });
  });

  it("hands the check an empty kit and the caller's kind when there is no proof", () => {
    const { gate, inputs } = admittingGate();
    ask(gate, CONFIDENTIAL);
    ask(gate, ORCHESTRATE, { kind: "orchestrate", repositoryId: OTHER });
    assert.deepEqual(
      inputs.map((input) => [input.run.kind, input.run.source, input.kit]),
      [
        ["cli", SOURCE, {}],
        ["orchestrate", OTHER, {}],
      ],
    );
  });
});
