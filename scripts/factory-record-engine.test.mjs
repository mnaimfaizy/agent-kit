// #523: the Run Record the Orchestrate engine writes itself. It is the same run-record/2 the
// Workflow engine's record job writes (a parity test over both engines' records for one Stage),
// the build run is the parent of its Delegations by parent_run_id (a fixture), each record says
// whether raw upload was on, and the Sink token reaches only an Authorization header.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { checkRecord } from "../skills/orchestrate/records.mjs";
import {
  buildEngineRecord,
  delegationRunIdOf,
  engineRecordPath,
  runIdOf,
  writeEngineRecord,
} from "../cli/src/factory/records/engine-record.mjs";
import {
  buildStageRecord,
  checkStageRecord,
  stageCheckOf,
} from "../cli/src/factory/records/record.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-12-03T10:00:00Z");
const REPO = "github.com/mnaimfaizy/agent-kit";
const FIXTURE = JSON.parse(
  readFileSync(
    new URL("./fixtures/factory/records/build-with-delegations.json", import.meta.url),
    "utf8",
  ),
);

test("an Orchestrate record is a run-record/2 the skill's safe-field check accepts", () => {
  const record = buildEngineRecord({
    repo: REPO,
    runId: runIdOf("523-1-ab12cd34"),
    stage: "review",
    task: 523,
    attempt: 1,
    headSha: SHA,
    stageCheck: "success",
    code: 0,
    usageText: '{"tokens":1500,"stopped":null}',
    rawUpload: false,
    now: NOW,
  });
  assert.deepEqual(record.run, {
    id: "orc-523-1-ab12cd34",
    repo: REPO,
    kind: "stage",
    engine: "orchestrate",
    stage: "review",
    task: 523,
    head_sha: SHA,
    attempt: 1,
    parent_run_id: null,
    stage_check: "success",
    recorded_at: "2026-12-03T10:00:00Z",
    exit: "completed",
    tokens: 1500,
    raw_upload: false,
  });
  assert.deepEqual(checkRecord(record), []);
  assert.deepEqual(checkStageRecord(record), []);
  assert.doesNotMatch(JSON.stringify(record), /cost|price|usd|transcript/i);
});

test("the two engines' records for one Stage match one for one", () => {
  const same = {
    stage: "review",
    task: 523,
    attempt: 2,
    headSha: SHA,
    stageCheck: "success",
    usageText: '{"tokens":1500,"stopped":null}',
  };
  const workflow = buildStageRecord({
    repo: REPO,
    runId: "9001",
    runAttempt: "1",
    task: "523",
    attempt: "2",
    stage: same.stage,
    headSha: SHA,
    stageCheck: "success",
    stageCode: "0",
    usageText: same.usageText,
    now: NOW,
  });
  const orchestrate = buildEngineRecord({
    repo: REPO,
    runId: "orc-9001",
    ...same,
    code: 0,
    rawUpload: true,
    now: NOW,
  });
  assert.deepEqual(checkRecord(workflow), []);
  assert.deepEqual(checkRecord(orchestrate), []);
  const { raw_upload: rawUpload, ...rest } = orchestrate.run;
  assert.equal(rawUpload, true, "the one field only the Orchestrate engine writes");
  const differing = Object.keys(rest).filter(
    (k) => JSON.stringify(rest[k]) !== JSON.stringify(workflow.run[k]),
  );
  assert.deepEqual(differing, ["id", "engine"], "only the engine's own identity differs");
  assert.deepEqual(Object.keys(rest).sort(), Object.keys(workflow.run).sort());
  assert.equal(workflow.run.engine, "workflow");
  assert.equal(orchestrate.run.engine, "orchestrate");
  // The same meaning for the same inputs: every exit the Launcher can leave.
  for (const [code, usage, exit] of [
    [0, '{"tokens":1,"stopped":null}', "completed"],
    [3, '{"tokens":1,"stopped":"turns"}', "turn-cap"],
    [3, '{"tokens":1,"stopped":"minutes"}', "wall-clock"],
    [3, '{"tokens":1,"stopped":"tokens"}', "token-cap"],
    [1, "", "crashed"],
    [null, "", "no-result"],
  ]) {
    const w = buildStageRecord({
      repo: REPO,
      runId: "1",
      runAttempt: "1",
      task: "5",
      attempt: "1",
      stage: "plan",
      stageCode: code === null ? "" : String(code),
      usageText: usage,
      now: NOW,
    });
    const o = buildEngineRecord({
      repo: REPO,
      runId: "orc-1",
      stage: "plan",
      task: 5,
      attempt: 1,
      code,
      usageText: usage,
      rawUpload: false,
      now: NOW,
    });
    assert.equal(o.run.exit, exit);
    assert.equal(w.run.exit, exit);
    assert.equal(o.run.tokens, w.run.tokens);
  }
  // QA has no agent: its exit comes from its check on both engines.
  const qa = buildEngineRecord({
    repo: REPO,
    runId: "orc-2",
    stage: "qa",
    task: 5,
    attempt: 1,
    stageCheck: "failure",
    usageText: '{"tokens":9,"stopped":null}',
    rawUpload: false,
    now: NOW,
  });
  assert.equal(qa.run.exit, "completed");
  assert.equal("tokens" in qa.run, false);
});

test("the two engines' records for the resolve Stage hold the same fields", () => {
  // Resolve writes no Stage check: the Workflow record job finds none on the head, and the
  // Orchestrate engine's teardown names none.
  const stageCheck = stageCheckOf({ statuses: [], stage: "resolve" });
  for (const [code, usageText, exit] of [
    [0, '{"tokens":1500,"stopped":null}', "completed"],
    [3, '{"tokens":1500,"stopped":"tokens"}', "token-cap"],
    [null, "", "no-result"],
  ]) {
    const workflow = buildStageRecord({
      repo: REPO,
      runId: "9001",
      runAttempt: "1",
      stage: "resolve",
      task: "833",
      attempt: "2",
      headSha: SHA,
      stageCheck: stageCheck ?? "",
      stageCode: code === null ? "" : String(code),
      usageText,
      now: NOW,
    });
    const orchestrate = buildEngineRecord({
      repo: REPO,
      runId: "orc-9001",
      stage: "resolve",
      task: 833,
      attempt: 2,
      headSha: SHA,
      code,
      usageText,
      rawUpload: false,
      now: NOW,
    });
    assert.deepEqual(checkRecord(workflow), []);
    assert.deepEqual(checkRecord(orchestrate), []);
    const { raw_upload: rawUpload, ...rest } = orchestrate.run;
    assert.equal(rawUpload, false);
    assert.deepEqual(Object.keys(rest).sort(), Object.keys(workflow.run).sort());
    assert.deepEqual({ ...rest, id: workflow.run.id, engine: workflow.run.engine }, workflow.run);
    assert.equal(orchestrate.run.exit, exit);
  }
});

test("a build record and two Delegation records are linked by parent_run_id", () => {
  const { claim, build, delegations } = FIXTURE;
  const parent = buildEngineRecord({
    repo: REPO,
    runId: runIdOf(claim),
    stage: "build",
    task: 523,
    attempt: 1,
    headSha: SHA,
    code: 0,
    usageText: build.usage,
    rawUpload: false,
    now: NOW,
  });
  const children = delegations.map((d) =>
    buildEngineRecord({
      repo: REPO,
      runId: delegationRunIdOf(claim, d.id),
      parentRunId: parent.run.id,
      stage: "build",
      task: 523,
      attempt: 1,
      code: d.code,
      usageText: d.usage,
      rawUpload: false,
      now: NOW,
    }),
  );
  assert.deepEqual(
    { parent, children },
    { parent: FIXTURE.expected.parent, children: FIXTURE.expected.children },
  );
  assert.equal(parent.run.parent_run_id, null);
  assert.equal(children.length, 2);
  for (const child of children) {
    assert.equal(child.run.parent_run_id, parent.run.id);
    assert.deepEqual(checkRecord(child), []);
  }
  assert.notEqual(children[0].run.id, children[1].run.id);
});

test("the record's path names the engine's login, lowercased, under the repository", () => {
  assert.equal(
    engineRecordPath({ repo: REPO, login: "Dev-User", runId: "orc-523-1-ab12cd34" }),
    "records/github.com/mnaimfaizy/agent-kit/dev-user/orc-523-1-ab12cd34.json",
  );
  for (const bad of [
    { repo: "not a repo", login: "u", runId: "orc-1" },
    { repo: REPO, login: "../x", runId: "orc-1" },
    { repo: REPO, login: "u", runId: "gha-1-1" },
  ])
    assert.throws(() => engineRecordPath(bad));
});

test("a value that is not plain data is refused, never written", () => {
  const ok = {
    repo: REPO,
    runId: "orc-1",
    stage: "plan",
    task: 1,
    attempt: 1,
    rawUpload: false,
    now: NOW,
  };
  assert.throws(() => runIdOf("a b"));
  assert.throws(() => runIdOf("x".repeat(70)));
  for (const over of [
    { stage: "deploy" },
    { headSha: "main" },
    { stageCheck: "great" },
    { parentRunId: "gha-1" },
    { task: 0 },
    { runId: "orc- x" },
  ])
    assert.throws(() => buildEngineRecord({ ...ok, ...over }), Error, JSON.stringify(over));
});

test("the Sink token goes only in an Authorization header, and nothing returned holds it", async () => {
  const seen = [];
  const files = new Map();
  const fetch = async (url, init = {}) => {
    seen.push({ url, init });
    const method = init.method ?? "GET";
    if (new URL(url).pathname === "/repos/o/sink") return Response.json({ private: true });
    if (method === "GET") return new Response("{}", { status: 404 });
    files.set(url, init.body);
    return Response.json({}, { status: 201 });
  };
  const record = buildEngineRecord({
    repo: REPO,
    runId: "orc-1",
    stage: "plan",
    task: 1,
    attempt: 1,
    rawUpload: false,
    now: NOW,
  });
  const done = await writeEngineRecord({
    sink: { repo: "o/sink", token: "ghp_SECRETTOKEN" },
    record,
    login: "dev-user",
    fetch,
  });
  assert.equal(done.status, "created");
  assert.ok(seen.length >= 3);
  for (const { url, init } of seen) {
    assert.ok(!url.includes("SECRETTOKEN"));
    assert.ok(!String(init.body ?? "").includes("SECRETTOKEN"));
    assert.equal(init.headers.authorization, "Bearer ghp_SECRETTOKEN");
  }
  assert.ok(!JSON.stringify(done).includes("SECRETTOKEN"));
  assert.ok(![...files.values()].some((body) => body.includes("SECRETTOKEN")));
});

test("a Delegation id that could walk out of its folder is refused", () => {
  for (const bad of ["..", ".", "a/b", "", "x".repeat(40)])
    assert.throws(() => delegationRunIdOf("523-1-ab12cd34", bad), /plain name/, bad);
  assert.equal(delegationRunIdOf("523-1-ab12cd34", "d1"), "orc-523-1-ab12cd34-d1");
});
