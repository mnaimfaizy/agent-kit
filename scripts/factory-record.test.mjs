// #517: the Run Record a Workflow-engine Stage leaves in the Sink. The record
// is a pure function of data the kit produced (the Caller's inputs, the
// Launcher's exit code and usage file, the head's Stage check), checked by the
// orchestrate safe-field check; the Sink write is create-only over a fake
// transport. Fixtures: scripts/fixtures/factory/records/.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { checkRecord } from "../skills/orchestrate/records.mjs";
import {
  ENGINE_LOGIN,
  buildStageRecord,
  checkStageRecord,
  exitOf,
  recordPath,
  stageCheckOf,
} from "../cli/src/factory/records/record.mjs";
import { writeRecord } from "../cli/src/factory/records/sink.mjs";
import { runRecordJob } from "../cli/src/factory/records/main.mjs";

const CASES = JSON.parse(
  readFileSync(new URL("./fixtures/factory/records/cases.json", import.meta.url), "utf8"),
);
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-12-03T10:00:00Z");

const input = (over = {}) => ({
  repo: "github.com/mnaimfaizy/agent-kit",
  runId: "9001",
  runAttempt: "1",
  stage: "review",
  task: "517",
  attempt: "2",
  headSha: SHA,
  parentRunId: "",
  stageCheck: "success",
  stageCode: "0",
  usageText: '{"tokens":1500,"stopped":null}',
  now: NOW,
  ...over,
});

for (const c of CASES.exit) {
  test(`exitOf: ${c.name}`, () => {
    assert.equal(exitOf({ stageCode: c.stageCode, usageText: c.usage }), c.exit);
  });
}

test("the record path is records/<host>/<owner>/<repo>/<engine login>/gha-<run_id>-<run_attempt>.json", () => {
  assert.equal(ENGINE_LOGIN, "github-actions");
  for (const c of CASES.paths) assert.equal(recordPath(c), c.path);
  for (const c of CASES.refusedPaths) assert.throws(() => recordPath(c), /not a/);
});

test("a Stage record has the stage fields, the kit's counts, and no cost field", () => {
  const record = buildStageRecord(input());
  assert.deepEqual(record, {
    schema: "run-record/2",
    run: {
      id: "gha-9001-1",
      repo: "github.com/mnaimfaizy/agent-kit",
      kind: "stage",
      engine: "workflow",
      stage: "review",
      task: 517,
      head_sha: SHA,
      attempt: 2,
      parent_run_id: null,
      stage_check: "success",
      recorded_at: "2026-12-03T10:00:00Z",
      exit: "completed",
      tokens: 1500,
    },
  });
  assert.deepEqual(checkRecord(record), [], "the orchestrate safe-field check accepts it");
  assert.deepEqual(checkStageRecord(record), []);
  assert.doesNotMatch(JSON.stringify(record), /cost|price|usd|transcript/i);
});

test("a missing or malformed usage file leaves tokens absent, never zero", () => {
  for (const usageText of ["", "not json", '{"tokens":-1,"stopped":null}', '{"tokens":1}']) {
    const { run } = buildStageRecord(input({ usageText }));
    assert.equal("tokens" in run, false, usageText);
    assert.deepEqual(checkRecord(buildStageRecord(input({ usageText }))), []);
  }
});

test("a build has no head or Stage check; a plan has a head and no check", () => {
  const build = buildStageRecord(input({ stage: "build", headSha: "", stageCheck: "" }));
  assert.equal(build.run.head_sha, null);
  assert.equal(build.run.stage_check, null);
  assert.deepEqual(checkRecord(build), []);
});

test("QA has no agent: its exit comes from its check and it carries no tokens", () => {
  const done = buildStageRecord(input({ stage: "qa", stageCode: "", usageText: "" }));
  assert.equal(done.run.exit, "completed");
  assert.equal("tokens" in done.run, false);
  const errored = buildStageRecord(
    input({ stage: "qa", stageCode: "", usageText: "", stageCheck: "error" }),
  );
  assert.equal(errored.run.exit, "no-result");
});

test("the parent run id is kept only when it is a plain run id", () => {
  assert.equal(buildStageRecord(input({ parentRunId: "777" })).run.parent_run_id, "gha-777");
  assert.throws(() => buildStageRecord(input({ parentRunId: "a b" })), /parent/);
});

test("a value that is not plain data is refused, never written", () => {
  for (const over of [
    { stage: "deploy" },
    { task: "517; rm" },
    { attempt: "0" },
    { headSha: "main" },
    { repo: "not a repo" },
    { stageCheck: "great" },
  ]) {
    assert.throws(() => buildStageRecord(input(over)), Error, JSON.stringify(over));
  }
});

test("the safe-field check accepts run-record/2 stage fields and rejects unknown ones", () => {
  const record = buildStageRecord(input());
  for (const [where, mutate] of [
    ["run.cost", (r) => (r.run.cost = 1)],
    ["run.transcript", (r) => (r.run.transcript = "hi")],
    ["top", (r) => (r.extra = 1)],
  ]) {
    const copy = structuredClone(record);
    mutate(copy);
    assert.ok(
      checkRecord(copy).some((p) => p.includes("outside the schema")),
      where,
    );
    assert.ok(checkStageRecord(copy).length > 0, where);
  }
  const prose = structuredClone(record);
  prose.run.stage = "plan the thing";
  assert.ok(checkRecord(prose).length > 0);
  const free = structuredClone(record);
  free.run.parent_run_id = "free text with spaces";
  assert.ok(checkRecord(free).length > 0);
});

test("the Stage check is the newest status of its context written by the engine", () => {
  const statuses = [
    { context: "factory/review", state: "success", creator: { login: "someone" } },
    { context: "factory/qa", state: "failure", creator: { login: "github-actions[bot]" } },
    { context: "factory/review", state: "failure", creator: { login: "github-actions[bot]" } },
    { context: "factory/review", state: "pending", creator: { login: "github-actions[bot]" } },
  ];
  assert.equal(stageCheckOf({ statuses, stage: "review" }), "failure");
  assert.equal(stageCheckOf({ statuses, stage: "security" }), null);
  assert.equal(stageCheckOf({ statuses: "nope", stage: "review" }), null);
  assert.equal(stageCheckOf({ statuses, stage: "plan" }), null);
});

// --- the Sink write

/** A fake contents API: `files` maps path to text; `repo` says whether the sink is private. */
function fakeApi({ privateRepo = true, files = new Map(), failPut = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, auth: init.headers?.authorization });
    const u = new URL(url);
    if (u.pathname === "/repos/o/sink" && method === "GET")
      return Response.json({ private: privateRepo });
    const m = /^\/repos\/o\/sink\/contents\/(.+)$/.exec(u.pathname);
    if (!m) return new Response("no", { status: 404 });
    const path = decodeURIComponent(m[1]);
    if (method === "GET")
      return files.has(path)
        ? Response.json({
            encoding: "base64",
            content: Buffer.from(files.get(path)).toString("base64"),
          })
        : new Response("{}", { status: 404 });
    if (failPut) return new Response("{}", { status: 500 });
    const body = JSON.parse(init.body);
    assert.equal("sha" in body, false, "create-only: no sha, so GitHub refuses an overwrite");
    files.set(path, Buffer.from(body.content, "base64").toString("utf8"));
    return Response.json({}, { status: 201 });
  };
  return { fetch, calls, files };
}
const SINK = { repo: "o/sink", token: "ghp_secret" };
const PATH = "records/github.com/o/r/github-actions/gha-1-1.json";

test("the Sink write creates the file once, and identical bytes count as written", async () => {
  const api = fakeApi();
  assert.equal(
    (await writeRecord({ sink: SINK, path: PATH, text: "{}\n", fetch: api.fetch })).status,
    "created",
  );
  assert.equal(api.files.get(PATH), "{}\n");
  assert.equal(
    (await writeRecord({ sink: SINK, path: PATH, text: "{}\n", fetch: api.fetch })).status,
    "already",
  );
  assert.equal(
    (await writeRecord({ sink: SINK, path: PATH, text: "{ }\n", fetch: api.fetch })).status,
    "different",
  );
  assert.equal(api.files.get(PATH), "{}\n", "different bytes never overwrite");
});

test("a Sink that is not private gets nothing", async () => {
  const api = fakeApi({ privateRepo: false });
  const done = await writeRecord({ sink: SINK, path: PATH, text: "{}\n", fetch: api.fetch });
  assert.equal(done.status, "not-private");
  assert.equal(api.files.size, 0);
});

test("a failed write is an error with a reason that never holds the token", async () => {
  const api = fakeApi({ failPut: true });
  const done = await writeRecord({ sink: SINK, path: PATH, text: "{}\n", fetch: api.fetch });
  assert.equal(done.status, "error");
  assert.doesNotMatch(done.detail, /ghp_secret/);
});

// --- the record job

const jobEnv = (over = {}) => ({
  GITHUB_REPOSITORY: "mnaimfaizy/agent-kit",
  GITHUB_RUN_ID: "9001",
  GITHUB_RUN_ATTEMPT: "1",
  STAGE: "review",
  TASK: "517",
  ATTEMPT: "2",
  HEAD_SHA: SHA,
  STAGE_CODE: "0",
  STAGE_USAGE: '{"tokens":1500,"stopped":null}',
  GH_TOKEN: "gh_job_token",
  AGENT_KIT_RECORDS_SINK: "o/sink",
  AGENT_KIT_RECORDS_TOKEN: "ghp_secret",
  ...over,
});

function jobFetch(api, statuses) {
  return async (url, init) => {
    if (String(url).includes("/commits/") && String(url).endsWith("/statuses"))
      return Response.json(statuses);
    return api.fetch(url, init);
  };
}

test("the job reads the head's Stage check and writes one record at the namespaced path", async () => {
  const api = fakeApi();
  const summary = [];
  const done = await runRecordJob({
    env: jobEnv(),
    fetch: jobFetch(api, [
      { context: "factory/review", state: "failure", creator: { login: "github-actions[bot]" } },
    ]),
    now: NOW,
    summary: (line) => summary.push(line),
  });
  assert.equal(done.status, "created");
  const path = "records/github.com/mnaimfaizy/agent-kit/github-actions/gha-9001-1.json";
  const record = JSON.parse(api.files.get(path));
  assert.equal(record.run.stage_check, "failure");
  assert.equal(record.run.task, 517);
  assert.deepEqual(checkRecord(record), []);
  assert.match(summary.join("\n"), /Run Record kept/);
  assert.doesNotMatch(summary.join("\n"), /ghp_secret|gh_job_token/);
});

test("with no Sink secret the job summary says no record was kept", async () => {
  for (const over of [{ AGENT_KIT_RECORDS_TOKEN: "" }, { AGENT_KIT_RECORDS_SINK: "" }]) {
    const api = fakeApi();
    const summary = [];
    const done = await runRecordJob({
      env: jobEnv(over),
      fetch: api.fetch,
      now: NOW,
      summary: (line) => summary.push(line),
    });
    assert.equal(done.status, "skipped");
    assert.match(summary.join("\n"), /no Run Record was kept/);
    assert.equal(api.calls.length, 0, "nothing is called without a secret");
  }
});

test("the job never throws: a bad input or a failed sink is one summary line", async () => {
  const api = fakeApi({ failPut: true });
  const summary = [];
  const bad = await runRecordJob({
    env: jobEnv({ STAGE: "deploy" }),
    fetch: api.fetch,
    now: NOW,
    summary: (l) => summary.push(l),
  });
  assert.equal(bad.status, "refused");
  const down = await runRecordJob({
    env: jobEnv(),
    fetch: jobFetch(api, []),
    now: NOW,
    summary: (l) => summary.push(l),
  });
  assert.equal(down.status, "error");
  assert.match(summary.join("\n"), /no Run Record was kept/);
});

test("the record check takes raw_upload (a boolean) and ties each id form to its engine (#523)", () => {
  const base = buildStageRecord(input());
  const on = structuredClone(base);
  on.run.raw_upload = true;
  assert.deepEqual(checkStageRecord(on), []);
  assert.deepEqual(checkRecord(on), []);
  const wrong = structuredClone(base);
  wrong.run.raw_upload = "yes";
  assert.ok(checkStageRecord(wrong).length > 0);
  assert.ok(checkRecord(wrong).length > 0);
  // The Workflow engine's record keeps its gha- ids, and an Orchestrate one is `orc-`.
  const orc = structuredClone(base);
  orc.run.engine = "orchestrate";
  assert.ok(checkStageRecord(orc).length > 0, "engine orchestrate with a gha id");
  orc.run.id = "orc-523-1-ab12cd34";
  assert.deepEqual(checkStageRecord(orc), []);
  const swapped = structuredClone(base);
  swapped.run.id = "orc-523-1-ab12cd34";
  assert.ok(checkStageRecord(swapped).length > 0, "engine workflow with an orc id");
  // The Workflow engine's own output carries no raw_upload: it behaves as before.
  assert.equal("raw_upload" in base.run, false);
});

test("a Response round's Run Record is accepted: its Stage has no check of its own", () => {
  const record = buildStageRecord(
    input({ stage: "review-respond", stageCheck: "", stageCode: "0" }),
  );
  assert.equal(record.run.stage, "review-respond");
  assert.equal(record.run.stage_check, null);
  assert.deepEqual(checkStageRecord(record), []);
  assert.equal(stageCheckOf({ statuses: [], stage: "review-respond" }), null);
  assert.throws(() => buildStageRecord(input({ stage: "review-responder" })), /not a Stage/);
});
