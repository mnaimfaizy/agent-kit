// The Orchestrate engine's sealed audit through the whole Launcher: the gate's
// `handover`, the options that go together, the key and the source it seals, the
// private folder and each fact in its order. The production gate still refuses
// it. Integration: fixture repositories, a fake for every runtime CLI, and a
// stand-in for age that keeps what it was given.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { createAuditGate, checkAuditPath, POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import { SEALED_LINES } from "../cli/src/security/sealed-run.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { headOf, sealed, spyGate } from "./audit-sealed-fixtures.mjs";
import { isAgentStep, makeHost, docker } from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, stageHost } from "./cli-stage-fixtures.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import {
  ACTIVE_KEY,
  admitting,
  COMMIT,
  DESTINATION,
  fakeVerifier,
  INSPECTED,
  KEYS,
  NAME,
  NOW,
  OTHER,
  policyText,
  PREVIEW,
  PRIVATE_TEXT,
  SOURCE,
} from "./reporting-eligibility-fixtures.mjs";
import { SUBJECT, trapRealFetch } from "./start-proof-fixtures.mjs";

trapRealFetch();
const REPO = auditRepo({ [POLICY_PATH]: policyText("orchestrate") });
const REFUSED = (reason) => `REFUSED  reporting eligibility: ${reason}`;
const DOCKER = "made-up-docker-id";
const STORES = {
  "info --format {{.ID}}": { status: 0, stdout: `${DOCKER}\n` },
  "container inspect --format {{json .Mounts}}": { status: 0, stdout: "[]\n" },
};
const KEY = `orchestrate:${SOURCE}:${SUBJECT.claim}`;

/** A gate that admits the engine's run. It gives no Kit identity, so the check gets one here. */
function engineGate() {
  const { reportingEligibility } = createReportingEligibility({
    stage: PREVIEW,
    verifier: fakeVerifier(admitting("orchestrate")),
    now: () => NOW,
  });
  const inputs = [];
  const eligibility = (input) => {
    inputs.push(input);
    return reportingEligibility({ ...input, kit: { commit: COMMIT } });
  };
  const facts = INSPECTED.map((id) => ({ id, value: true }));
  return { gate: createAuditGate({ eligibility, facts }), inputs };
}
/** The engine's sealed audit; `opts` changes its options. */
async function engine({ opts = {}, store = async () => true, report = "pr-clean", ...rest } = {}) {
  const told = [];
  const res = await sealed({
    dir: REPO,
    token: null,
    host: stageHost({ report: fixture(report), extra: STORES }),
    ...rest,
    opts: (folder) => ({
      startTokenPath: undefined,
      reportingKind: "orchestrate",
      repositoryId: SOURCE,
      repository: NAME,
      gate: engineGate().gate,
      onFact: async (fact) => {
        told.push({ ...fact, there: readdirSync(folder).sort() });
        return store(fact, folder);
      },
      ...(typeof opts === "function" ? opts(folder) : opts),
    }),
  });
  return { ...res, told, types: told.map((fact) => fact.type) };
}
const FIRST = ["admitted", "sandbox", "volumes", "teardown"];
const nothingRan = (res) => {
  assert.ok(res.calls.every(([cmd]) => cmd === "git"));
  assert.deepEqual([res.told, res.written, res.seals], [[], [], []]);
};

describe("the gate's handover", () => {
  const ask = (gate, over) =>
    gate({
      runner: runnerFor("deep-scan"),
      root: REPO,
      commit: headOf(REPO),
      kind: "orchestrate",
      repositoryId: SOURCE,
      deepScan: false,
      fixPass: false,
      ...over,
    });

  it("gives an admitted engine's run the destination and the keys, and only `true` does", () => {
    const answer = ask(engineGate().gate, { handover: true });
    assert.deepEqual(answer, { refused: null, admitted: { destination: DESTINATION, keys: KEYS } });
    assert.ok(Object.isFrozen(answer.admitted));
    for (const handover of [undefined, false, null, 1, "true", {}]) {
      assert.deepEqual(ask(engineGate().gate, { handover }), { refused: "admitted" });
    }
  });

  it("changes nothing for another kind, or for the question that is asked", () => {
    const admits = createAuditGate({
      eligibility: () => ({ outcome: "admitted" }),
      facts: [],
    });
    for (const kind of ["cli", undefined]) {
      assert.deepEqual(ask(admits, { kind, handover: true }), { refused: "admitted" });
    }
    const [plain, handing] = [engineGate(), engineGate()];
    ask(plain.gate, {});
    ask(handing.gate, { handover: true });
    assert.deepEqual(handing.inputs, plain.inputs);
    assert.deepEqual(handing.inputs[0].kit, {}, "no Kit identity is given");
  });

  it("opens nothing in production, nor for another source", () => {
    const answer = ask(checkAuditPath, { handover: true });
    assert.ok(answer.refused !== null && answer.admitted === undefined);
    assert.deepEqual(ask(engineGate().gate, { handover: true, repositoryId: OTHER }), {
      refused: "source-not-permitted",
    });
  });
});

describe("the engine's options", () => {
  const SEVEN = {
    issue: "--issue",
    claim: "--claim",
    base: "--base",
    repository: "repository",
    agePath: "--age",
    sealedPath: "--sealed",
    handoverPath: "--handover",
  };
  for (const [name, said] of Object.entries(SEVEN)) {
    it(`need ${name}, and take no other Stage`, async () => {
      const without = await engine({ opts: { [name]: undefined } });
      assert.equal(without.code, 2);
      assert.ok(without.err.includes(`needs ${said} too`));
      nothingRan(without);
      const none = Object.fromEntries(Object.keys(SEVEN).map((key) => [key, undefined]));
      const alone = await engine({ opts: { ...none, [name]: "x" } });
      assert.equal(alone.code, 2);
      nothingRan(alone);
    });
  }

  it("take no start token, no missing function and none for the wrong run", async () => {
    const plain = Object.fromEntries(Object.keys(SEVEN).map((key) => [key, undefined]));
    for (const opts of [
      (folder) => ({ startTokenPath: join(folder, "token") }),
      { onFact: undefined },
      { onFact: true },
      { reportingKind: "cli" },
      { reportingKind: "cli", repository: undefined },
      { reportingKind: "cli", onFact: undefined },
      (folder) => ({ ...plain, resultPath: join(folder, "result.md") }),
    ]) {
      await assert.rejects(engine({ opts }), TypeError);
    }
  });

  it("refuse a source, a name or a Claim without its form, before any command", async () => {
    for (const opts of [
      { repositoryId: undefined },
      { repositoryId: String(SOURCE) },
      { repositoryId: 0 },
      { repository: "MARK" },
      { repository: "a/b/MARK" },
      // A Claim's nonce may hold a sign that an execution's key may not.
      { claim: "MARK+1" },
      { claim: "MARK".repeat(40) },
    ]) {
      const res = await engine({ opts });
      assert.equal(res.code, 2);
      assert.ok(!res.err.includes("MARK"), "no value is repeated");
      nothingRan(res);
    }
  });

  it("are refused beside a file of the private path", async () => {
    for (const name of [
      "resultPath",
      "transcriptPath",
      "errorLogPath",
      "bundlePath",
      "usagePath",
    ]) {
      const res = await engine({ opts: (folder) => ({ [name]: join(folder, "other") }) });
      assert.equal(res.code, 2);
      nothingRan(res);
    }
  });

  it("left out, all of them, leave today's path, which refuses what is admitted", async () => {
    const plain = Object.fromEntries(Object.keys(SEVEN).map((key) => [key, undefined]));
    const spy = spyGate({ refused: "admitted" });
    const res = await engine({
      opts: (folder) => ({
        ...plain,
        onFact: undefined,
        gate: spy.gate,
        resultPath: join(folder, "result.md"),
        transcriptPath: join(folder, "transcript.log"),
        errorLogPath: join(folder, "errors.log"),
      }),
    });
    assert.deepEqual([res.code, res.err], [20, REFUSED("admitted")]);
    assert.deepEqual([spy.asked[0].handover, spy.asked[0].kind], [false, "orchestrate"]);
  });
});

describe("before the engine's audit is admitted", () => {
  it("the production gate refuses it, and no fact is told", async () => {
    const res = await engine({ opts: { gate: checkAuditPath } });
    assert.equal(res.code, 20);
    assert.match(res.err, /^REFUSED {2}reporting eligibility: [a-z-]+$/);
    nothingRan(res);
  });

  it("a policy that is not in force stops it: it never goes on as a private one", async () => {
    for (const files of [{}, { [POLICY_PATH]: PRIVATE_TEXT }]) {
      const res = await engine({ dir: auditRepo(files) });
      assert.deepEqual([res.code, res.err], [20, REFUSED("not-in-force")]);
      nothingRan(res);
    }
  });

  it("the gate is asked once, with the hand-over and without a proof", async () => {
    const spy = spyGate({ refused: "dormant" });
    const res = await engine({ opts: { gate: spy.gate } });
    assert.equal(res.code, 20);
    assert.equal(spy.asked.length, 1);
    const { runner, ...asked } = spy.asked[0];
    assert.equal(typeof runner, "function");
    assert.deepEqual(asked, {
      root: REPO,
      commit: headOf(REPO),
      kind: "orchestrate",
      repositoryId: SOURCE,
      deepScan: false,
      fixPass: false,
      proof: undefined,
      handover: true,
    });
  });
});

describe("an admitted audit of the engine", () => {
  it("tells each fact in order, seals for the engine's key, and prints its two lines", async () => {
    for (const [report, word] of [
      ["pr-clean", "clean"],
      ["pr-introduced", "held"],
    ]) {
      const res = await engine({ report });
      assert.equal(res.code, 0);
      assert.deepEqual(res.lines.out.slice(-2), [SEALED_LINES.started, SEALED_LINES.ended]);
      assert.deepEqual(res.types, FIRST);
      const [admitted, sandbox, volumes, teardown] = res.told;
      assert.deepEqual([admitted.destination, admitted.key], [DESTINATION, ACTIVE_KEY.id]);
      assert.deepEqual([sandbox.runtime, sandbox.docker], ["gvisor", DOCKER]);
      assert.deepEqual([volumes.names, teardown.answer], [[], "confirmed"]);
      // The private folder is the one beside the sealed file, made after the admission.
      assert.ok(!admitted.there.includes("plain") && sandbox.there.includes("plain"));
      assert.deepEqual(res.written, ["handover.json", "sealed"]);
      const handover = JSON.parse(res.left["handover.json"].bytes.toString("utf8"));
      assert.equal(handover.word, word);
      const { record, subject } = JSON.parse(res.seals[0].stdin.toString("utf8"));
      assert.deepEqual(record.execution, {
        version: 1,
        source: SOURCE,
        mode: "pr",
        head: headOf(REPO),
        base: SUBJECT.base,
        execution: KEY,
      });
      assert.deepEqual(subject.envelope.source, { id: SOURCE, repository: NAME });
    }
  });

  it("keeps the private folder to its account, and removes it when the audit is stopped", async () => {
    let seen = null;
    const res = await engine({
      host: stageHost({ report: null, extra: { ...STORES, "~set -eu": { hang: true } } }),
      onSpawn: (cmd, args, child, at) => {
        if (!isAgentStep(args)) return;
        seen = statSync(join(dirname(at.sealedPath), "plain")).mode & 0o777;
        child.stdout.once("data", () => at.signals.emit("SIGTERM"));
      },
    });
    assert.equal(seen, 0o700);
    assert.deepEqual([res.code, res.types, res.written], [143, FIRST, []]);
    assert.equal(res.told.at(-1).answer, "confirmed");
  });

  it("asks no runtime anything before the admission is stored, and stops when it is not", async () => {
    const res = await engine({ store: async () => false });
    assert.deepEqual([res.code, res.types, res.written], [143, ["admitted"], []]);
    assert.ok(res.calls.every(([cmd]) => cmd === "git"));
    assert.equal(res.lines.err.at(-1), SEALED_LINES.interrupted);
  });

  it("a private folder that is there already ends it as a failed run, and stays", async () => {
    let folder;
    const res = await engine({
      opts: (at) => {
        mkdirSync(join((folder = at), "plain"));
        return {};
      },
    });
    assert.deepEqual([res.code, res.types], [0, ["admitted"]]);
    assert.ok(existsSync(join(folder, "plain")));
    assert.equal(JSON.parse(res.left["handover.json"].bytes.toString("utf8")).word, "incomplete");
  });

  it("without Docker's id, or without a runtime, it is a failed run", async () => {
    for (const [host, types] of [
      [stageHost({ extra: { "info --format {{.ID}}": { status: 1 } } }), ["admitted", "teardown"]],
      [makeHost("linux", { docker: docker() }), ["admitted"]],
    ]) {
      const res = await engine({ host });
      assert.deepEqual([res.code, res.types], [0, types]);
      const { subject } = JSON.parse(res.seals[0].stdin.toString("utf8"));
      assert.deepEqual(subject.envelope.completion, { state: "failed", exit_code: 1 });
    }
  });

  it("a sandbox that is left changes neither the lines, the code nor the hand-over's word", async () => {
    const left = { "volume ls": { status: 1, stderr: "MARK" } };
    const res = await engine({
      host: stageHost({ report: fixture("pr-clean"), extra: { ...STORES, ...left } }),
    });
    const well = await engine();
    assert.deepEqual(
      [res.told.at(-1).answer, well.told.at(-1).answer],
      ["unconfirmed", "confirmed"],
    );
    assert.deepEqual([res.code, res.lines], [well.code, well.lines]);
    const word = (r) => JSON.parse(r.left["handover.json"].bytes.toString("utf8")).word;
    assert.equal(word(res), word(well));
    assert.ok(!res.left["handover.json"].bytes.includes("confirmed"));
  });
});
