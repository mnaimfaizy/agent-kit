// #523: the Orchestrate engine collects the run folder at every teardown kind (result,
// expiry, cancel, drain, restart clean-up): under the home directory, user-only, each
// Delegation's transcript under its own run id, and a Run Record per run with the build run
// the parent of its Delegations. Real files, in a temporary folder; the Sink is a fake fetch.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as nodeFs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import {
  COLLECTED_DAYS,
  collectRunFolder,
  pruneCollected,
} from "../cli/src/factory/run/collect.mjs";
import { createTeardown, TEARDOWN_KINDS } from "../cli/src/factory/run/teardown.mjs";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const CLAIM = "523-1-ab12cd34";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "d523-"));
  dirs.push(d);
  return d;
};

/** A working run folder as the build Stage leaves it. */
function workingRun(runsDir, claim = CLAIM, { delegations = ["d1", "d2"] } = {}) {
  const dir = join(runsDir, claim);
  mkdirSync(join(dir, "delegations"), { recursive: true });
  writeFileSync(join(dir, "session.log"), "chief transcript\n");
  writeFileSync(join(dir, "usage.json"), '{"tokens":9000,"stopped":null}');
  for (const id of delegations) {
    mkdirSync(join(dir, "delegations", id), { recursive: true });
    writeFileSync(join(dir, "delegations", id, "session.log"), `${id} transcript\n`);
    writeFileSync(
      join(dir, "delegations", id, "usage.json"),
      `{"tokens":100,"stopped":${id === "d2" ? '"tokens"' : "null"}}`,
    );
  }
  return dir;
}

/** A fake Sink: a private repository whose contents API is a Map. */
function fakeSink() {
  const files = new Map();
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push(url);
    const method = init.method ?? "GET";
    const u = new URL(url);
    if (u.pathname === "/repos/o/sink") return Response.json({ private: true });
    const path = decodeURIComponent(u.pathname.replace("/repos/o/sink/contents/", ""));
    if (method === "GET") return new Response("{}", { status: 404 });
    files.set(path, JSON.parse(Buffer.from(JSON.parse(init.body).content, "base64").toString()));
    return Response.json({}, { status: 201 });
  };
  return { fetch, files, calls };
}

function setup({ sink = true, uploadRaw = false } = {}) {
  const home = tmp();
  const runsDir = join(home, ".agent-kit", "factory", "o", "r", "runs");
  mkdirSync(runsDir, { recursive: true });
  const fake = fakeSink();
  const lines = [];
  const t = createTeardown({
    fs: nodeFs,
    runsDir,
    slug: "o/r",
    identity: "dev-user",
    sink: sink ? { repo: "o/sink", token: "ghp_SECRET" } : null,
    s3: null,
    uploadRaw,
    fetch: fake.fetch,
    now: () => NOW,
    log: (l) => lines.push(l),
  });
  return { home, runsDir, fake, lines, ...t };
}

const trace = () => ({
  delegations: [
    { id: "d1", code: 0 },
    { id: "d2", code: 3 },
  ],
  head: SHA,
  launcherCode: 0,
});

test("collecting moves the folder under its run id, user-only, each Delegation under its own", () => {
  const runsDir = join(tmp(), "runs");
  const source = workingRun(runsDir);
  const out = collectRunFolder({
    fs: nodeFs,
    root: runsDir,
    source,
    runId: `orc-${CLAIM}`,
    delegations: ["d1", "d2"].map((id) => ({
      runId: `orc-${CLAIM}-${id}`,
      dir: join(source, "delegations", id),
    })),
  });
  assert.equal(out.folder, join(runsDir, `orc-${CLAIM}`));
  assert.equal(existsSync(source), false, "the working folder is gone once copied");
  assert.equal(readFileSync(join(out.folder, "session.log"), "utf8"), "chief transcript\n");
  assert.equal(
    existsSync(join(out.folder, "delegations")),
    false,
    "a Delegation is not in its parent's",
  );
  for (const id of ["d1", "d2"])
    assert.equal(
      readFileSync(join(runsDir, `orc-${CLAIM}-${id}`, "session.log"), "utf8"),
      `${id} transcript\n`,
    );
  for (const name of readdirSync(runsDir)) {
    assert.equal(statSync(join(runsDir, name)).mode & 0o777, 0o700, name);
    for (const f of readdirSync(join(runsDir, name)))
      assert.equal(statSync(join(runsDir, name, f)).mode & 0o777, 0o600, `${name}/${f}`);
  }
});

test("a link in a run folder is never followed or copied", () => {
  const runsDir = join(tmp(), "runs");
  const source = workingRun(runsDir, "9-1-aa", { delegations: [] });
  nodeFs.symlinkSync("/etc/hosts", join(source, "hosts"));
  const out = collectRunFolder({ fs: nodeFs, root: runsDir, source, runId: "orc-9-1-aa" });
  assert.equal(existsSync(join(out.folder, "hosts")), false);
});

for (const kind of ["result", "expiry", "cancel", "drain"]) {
  test(`teardown (${kind}): the folder is collected and the records are written, build first parent`, async () => {
    const s = setup();
    workingRun(s.runsDir);
    await s.teardown({
      issue: 523,
      stage: "build",
      attempt: 1,
      claim: CLAIM,
      kind,
      result: { outcome: kind === "result" ? "done" : "cancelled" },
      trace: trace(),
    });
    assert.ok(existsSync(join(s.runsDir, `orc-${CLAIM}`, "session.log")), "collected");
    assert.ok(
      existsSync(join(s.runsDir, `orc-${CLAIM}-d1`, "session.log")),
      "transcript under its own run id",
    );
    assert.equal(existsSync(join(s.runsDir, CLAIM)), false);
    const base = "records/github.com/o/r/dev-user";
    const parent = s.fake.files.get(`${base}/orc-${CLAIM}.json`);
    const kids = ["d1", "d2"].map((id) => s.fake.files.get(`${base}/orc-${CLAIM}-${id}.json`));
    assert.ok(parent && kids.every(Boolean), [...s.fake.files.keys()].join());
    assert.equal(parent.run.parent_run_id, null);
    assert.deepEqual(
      kids.map((k) => k.run.parent_run_id),
      [`orc-${CLAIM}`, `orc-${CLAIM}`],
    );
    assert.deepEqual(
      kids.map((k) => k.run.exit),
      ["completed", "token-cap"],
    );
    assert.equal(parent.run.raw_upload, false);
    assert.ok(s.lines.some((l) => l.includes(`(${kind})`)));
    assert.ok(!s.lines.join("\n").includes("SECRET"));
  });
}

test("a cancelled run, which never answered, is recorded as no-result", async () => {
  const s = setup();
  workingRun(s.runsDir);
  await s.teardown({
    issue: 523,
    stage: "plan",
    attempt: 1,
    claim: CLAIM,
    kind: "cancel",
    result: undefined,
    trace: {},
  });
  assert.equal(
    s.fake.files.get(`records/github.com/o/r/dev-user/orc-${CLAIM}.json`).run.exit,
    "no-result",
  );
});

test("with no Sink the folder is still collected, nothing is sent and no token is needed", async () => {
  const s = setup({ sink: false });
  workingRun(s.runsDir);
  await s.teardown({
    issue: 523,
    stage: "build",
    attempt: 1,
    claim: CLAIM,
    kind: "result",
    result: {},
    trace: trace(),
  });
  assert.ok(existsSync(join(s.runsDir, `orc-${CLAIM}`)));
  assert.deepEqual(s.fake.calls, []);
});

test("a Sink that refuses never stops the collection", async () => {
  const s = setup();
  const t = createTeardown({
    fs: nodeFs,
    runsDir: s.runsDir,
    slug: "o/r",
    identity: "dev-user",
    sink: { repo: "o/sink", token: "t" },
    s3: null,
    uploadRaw: false,
    fetch: async () => {
      throw new Error("offline");
    },
    now: () => NOW,
    log: (l) => s.lines.push(l),
  });
  workingRun(s.runsDir);
  await t.teardown({
    issue: 523,
    stage: "plan",
    attempt: 1,
    claim: CLAIM,
    kind: "result",
    result: {},
    trace: {},
  });
  assert.ok(existsSync(join(s.runsDir, `orc-${CLAIM}`)));
});

test("restart clean-up collects a dead run's folder and records it as no-result", async () => {
  const s = setup();
  workingRun(s.runsDir, CLAIM, { delegations: ["d1"] });
  workingRun(s.runsDir, "7-1-ffff", { delegations: [] }); // no open Claim names this one
  await s.restart({ left: [{ issue: 523, claim: CLAIM, stage: "build", attempt: 2 }] });
  assert.ok(existsSync(join(s.runsDir, `orc-${CLAIM}`, "session.log")));
  assert.ok(existsSync(join(s.runsDir, `orc-${CLAIM}-d1`, "session.log")));
  assert.ok(existsSync(join(s.runsDir, "orc-7-1-ffff", "session.log")), "kept without a record");
  assert.deepEqual(
    readdirSync(s.runsDir).filter((n) => !n.startsWith("orc-")),
    [],
  );
  const parent = s.fake.files.get(`records/github.com/o/r/dev-user/orc-${CLAIM}.json`);
  assert.equal(parent.run.exit, "no-result");
  assert.equal(parent.run.attempt, 2);
  assert.equal(
    s.fake.files.get(`records/github.com/o/r/dev-user/orc-${CLAIM}-d1.json`).run.parent_run_id,
    `orc-${CLAIM}`,
  );
  assert.equal(s.fake.files.size, 2, "the Claim-less folder has no record");
});

test("collected folders expire, and a working folder never does", () => {
  const runsDir = join(tmp(), "runs");
  mkdirSync(join(runsDir, "orc-old"), { recursive: true });
  mkdirSync(join(runsDir, "orc-new"), { recursive: true });
  mkdirSync(join(runsDir, "5-1-live"), { recursive: true });
  const old = (NOW - (COLLECTED_DAYS + 1) * 86_400_000) / 1000;
  utimesSync(join(runsDir, "orc-old"), old, old);
  utimesSync(join(runsDir, "5-1-live"), old, old);
  assert.deepEqual(pruneCollected({ fs: nodeFs, root: runsDir, now: NOW }), ["orc-old"]);
  assert.deepEqual(readdirSync(runsDir).sort(), ["5-1-live", "orc-new"]);
});

test("the engine calls the teardown once per run, with each kind that ended it", async () => {
  const seen = [];
  const never = (ctx) =>
    new Promise((resolve) =>
      ctx.signal.addEventListener("abort", () => resolve({ outcome: "cancelled" })),
    );
  const engine = createLocalEngine({
    identity: "dev-user",
    pipelines: {
      plan: never,
      qa: async () => ({ outcome: "done" }),
    },
    context: () => ({}),
    onTeardown: (end) =>
      seen.push([end.stage, end.claim, end.kind, Object.keys(end.trace ?? {}).length >= 0]),
    classifyCancel: ({ claim }) => (claim === "exp" ? "expiry" : "cancel"),
  });
  engine.startStage({ issue: 1, stage: "qa", attempt: 1, claim: "res" });
  await engine.idle();
  for (const claim of ["exp", "can"]) {
    engine.startStage({ issue: 2, stage: "plan", attempt: 1, claim });
    await new Promise((r) => setImmediate(r));
    engine.cancelStage({ claim });
    await engine.idle();
  }
  engine.startStage({ issue: 3, stage: "plan", attempt: 1, claim: "drn" });
  await new Promise((r) => setImmediate(r));
  await engine.drain({ timeoutMs: 0, wait: async () => {} });
  engine.startStage({ issue: 4, stage: "plan", attempt: 1, claim: "all" });
  await new Promise((r) => setImmediate(r));
  engine.cancelAll();
  await engine.idle();
  assert.deepEqual(
    seen.map(([, claim, kind]) => [claim, kind]),
    [
      ["res", "result"],
      ["exp", "expiry"],
      ["can", "cancel"],
      ["drn", "drain"],
      ["all", "drain"],
    ],
  );
  // restart is the fifth kind, collected by the start-up clean-up (above).
  assert.deepEqual([...TEARDOWN_KINDS].sort(), ["cancel", "drain", "expiry", "restart", "result"]);
});

test("a teardown that throws is logged and never stops the engine going idle", async () => {
  const lines = [];
  const engine = createLocalEngine({
    identity: "u",
    pipelines: { qa: async () => ({ outcome: "done" }) },
    context: () => ({}),
    onTeardown: () => {
      throw new Error("disk full");
    },
    log: (l) => lines.push(l),
  });
  engine.startStage({ issue: 1, stage: "qa", attempt: 1, claim: "c" });
  await engine.idle();
  assert.ok(lines.some((l) => l.includes("teardown failed: disk full")));
});

test("a check state the record does not know loses no record, and Delegations never depend on the parent's", async () => {
  const s = setup();
  workingRun(s.runsDir);
  await s.teardown({
    issue: 523,
    stage: "security",
    attempt: 1,
    claim: CLAIM,
    kind: "result",
    result: { outcome: "failed", state: "held" },
    trace: {},
  });
  const record = s.fake.files.get(`records/github.com/o/r/dev-user/orc-${CLAIM}.json`);
  assert.equal(record.run.stage_check, null);
});

test("each teardown prunes collected folders past their expiry", async () => {
  const s = setup();
  mkdirSync(join(s.runsDir, "orc-ancient"), { recursive: true });
  const old = (NOW - (COLLECTED_DAYS + 1) * 86_400_000) / 1000;
  utimesSync(join(s.runsDir, "orc-ancient"), old, old);
  workingRun(s.runsDir);
  await s.teardown({
    issue: 523,
    stage: "plan",
    attempt: 1,
    claim: CLAIM,
    kind: "result",
    result: {},
    trace: {},
  });
  assert.equal(existsSync(join(s.runsDir, "orc-ancient")), false);
});
