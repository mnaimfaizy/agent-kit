// #523: raw run folders go to the S3 raw-folder Sink only when `--upload-raw` was given at
// engine start, only to a private bucket, and only after the bucket's own lifecycle rule has
// been read and expires raw/. Without the flag nothing raw leaves the machine; the security
// Stage never uploads. A fake store plays S3; no request is real.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  rawExpiry as skillRawExpiry,
  signRequest as skillSign,
} from "../.claude/skills/orchestrate/records.mjs";
import { uploadRawFolder, rawPrefixOf } from "../cli/src/factory/records/raw.mjs";
import { createS3, rawExpiry, signRequest } from "../cli/src/factory/records/s3.mjs";
import { readSinks } from "../cli/src/factory/run/secrets.mjs";
import { createTeardown } from "../cli/src/factory/run/teardown.mjs";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const KEY = "AKIAFAKEKEYID";
const SECRET = "fakeSecretAccessKey/9876";
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const RULE = (prefix = "raw/", days = 30, extra = "") =>
  `<LifecycleConfiguration><Rule><ID>x</ID><Filter><Prefix>${prefix}</Prefix>${extra}</Filter><Status>Enabled</Status><Expiration><Days>${days}</Days></Expiration></Rule></LifecycleConfiguration>`;

/** A fake bucket: signed requests only (an unsigned listing is refused), a lifecycle, objects. */
function fakeBucket({ lifecycle = RULE(), publicBucket = false, lifecycleStatus = 200 } = {}) {
  const objects = new Map();
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const u = new URL(url);
    const signed = Boolean(init.headers?.authorization);
    calls.push({ method, url, signed, headers: init.headers });
    const key = decodeURIComponent(u.pathname.split("/").slice(2).join("/"));
    if (key === "") {
      if (u.searchParams.has("lifecycle"))
        return lifecycleStatus === 200
          ? new Response(lifecycle, { status: 200 })
          : new Response("<Error><Code>AccessDenied</Code></Error>", { status: lifecycleStatus });
      if (method === "HEAD") return new Response("", { status: 200 });
      return new Response("", { status: signed || publicBucket ? 200 : 403 });
    }
    if (method === "GET")
      return objects.has(key)
        ? new Response(objects.get(key), { status: 200 })
        : new Response("", { status: 404 });
    objects.set(key, init.body);
    return new Response("", { status: 200 });
  };
  return { fetch, objects, calls, puts: () => calls.filter((c) => c.method === "PUT") };
}

const s3Of = (bucket) =>
  createS3({
    endpoint: "https://s3.example.test",
    bucket: "raw-bucket",
    region: "us-east-1",
    accessKeyId: KEY,
    secretAccessKey: SECRET,
    fetch: bucket.fetch,
    now: () => new Date(NOW),
  });

function folder(files) {
  const dir = mkdtempSync(join(tmpdir(), "d523raw-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

test("the signer and the lifecycle reader match the orchestrate skill's, which AWS's vectors check", () => {
  const input = {
    method: "PUT",
    url: "https://s3.example.test/raw-bucket/raw/a%20b.txt?x=1",
    headers: { "content-type": "text/plain" },
    body: "hello",
    region: "us-east-1",
    accessKeyId: KEY,
    secretAccessKey: SECRET,
    now: new Date(NOW),
  };
  assert.deepEqual(signRequest(input).headers, skillSign(input).headers);
  for (const xml of [
    RULE(),
    RULE("", 7),
    RULE("raw/", 0),
    RULE("raw/x/", 30),
    RULE("raw/", 30, "<Tag><Key>a</Key><Value>b</Value></Tag>"),
    RULE().replace("Enabled", "Disabled"),
    "<LifecycleConfiguration/>",
  ])
    assert.deepEqual(rawExpiry(xml), skillRawExpiry(xml), xml);
  assert.deepEqual(rawExpiry(RULE("raw/", 14)), { days: 14 });
});

test("the raw prefix is raw/<host>/<owner>/<repo>/<login>/<run id>/, every segment lowercased", () => {
  assert.equal(
    rawPrefixOf({ repo: "github.com/Acme/Widgets", login: "Dev-User", runId: "orc-5-1-ab" }),
    "raw/github.com/acme/widgets/dev-user/orc-5-1-ab/",
  );
  assert.equal(rawPrefixOf({ repo: "github.com/a/b", login: "../x", runId: "orc-1" }), null);
});

test("it uploads text files only after the privacy and lifecycle reads, create-only", async () => {
  const bucket = fakeBucket();
  const dir = folder({ "session.log": "transcript", "sub/brief.md": "brief" });
  writeFileSync(join(dir, "work.bundle"), Buffer.from([0xff, 0xfe, 0x00, 0xc3]));
  const lines = [];
  const done = await uploadRawFolder({
    s3: s3Of(bucket),
    fs: nodeFs,
    dir,
    repo: "github.com/o/r",
    login: "dev-user",
    runId: "orc-5-1-ab",
    stage: "plan",
    log: (l) => lines.push(l),
  });
  assert.deepEqual(done, { status: "uploaded", files: 2 });
  assert.deepEqual([...bucket.objects.keys()].sort(), [
    "raw/github.com/o/r/dev-user/orc-5-1-ab/session.log",
    "raw/github.com/o/r/dev-user/orc-5-1-ab/sub/brief.md",
  ]);
  const order = bucket.calls.map(
    (c) => `${c.method}${new URL(c.url).search.includes("lifecycle") ? ":lifecycle" : ""}`,
  );
  assert.ok(
    order.indexOf("GET:lifecycle") < order.indexOf("PUT"),
    "the lifecycle is read before any write",
  );
  assert.ok(bucket.puts().every((c) => c.headers["if-none-match"] === "*"));
  assert.ok(
    lines.some((l) => /non-text/.test(l)),
    "the bundle stays on the machine, said so",
  );
  // The same folder again: identical bytes count as uploaded; changed bytes stop it.
  assert.equal(
    (
      await uploadRawFolder({
        s3: s3Of(bucket),
        fs: nodeFs,
        dir,
        repo: "github.com/o/r",
        login: "dev-user",
        runId: "orc-5-1-ab",
        stage: "plan",
      })
    ).status,
    "uploaded",
  );
  bucket.objects.set("raw/github.com/o/r/dev-user/orc-5-1-ab/session.log", "different");
  const clash = await uploadRawFolder({
    s3: s3Of(bucket),
    fs: nodeFs,
    dir,
    repo: "github.com/o/r",
    login: "dev-user",
    runId: "orc-5-1-ab",
    stage: "plan",
  });
  assert.equal(clash.status, "refused");
  assert.equal(
    bucket.objects.get("raw/github.com/o/r/dev-user/orc-5-1-ab/session.log"),
    "different",
  );
});

test("nothing is put unless the bucket is private and a rule expires all of raw/", async () => {
  const dir = folder({ "session.log": "x" });
  const run = (bucket) =>
    uploadRawFolder({
      s3: s3Of(bucket),
      fs: nodeFs,
      dir,
      repo: "github.com/o/r",
      login: "u",
      runId: "orc-1",
      stage: "plan",
    });
  for (const [name, bucket, why] of [
    ["a public bucket", fakeBucket({ publicBucket: true }), /not private/],
    ["no lifecycle", fakeBucket({ lifecycleStatus: 404 }), /no lifecycle/],
    ["an unreadable lifecycle", fakeBucket({ lifecycleStatus: 403 }), /could not be read/],
    [
      "a rule on another prefix",
      fakeBucket({ lifecycle: RULE("records/") }),
      /no enabled lifecycle rule/,
    ],
    ["a rule with no age", fakeBucket({ lifecycle: RULE("raw/", 0) }), /no enabled lifecycle rule/],
  ]) {
    const done = await run(bucket);
    assert.equal(done.status, "refused", name);
    assert.match(done.detail, why, name);
    assert.equal(bucket.puts().length, 0, name);
    assert.ok(!JSON.stringify(done).includes(SECRET) && !JSON.stringify(done).includes(KEY));
  }
});

test("the security Stage never uploads, even with the flag", async () => {
  const bucket = fakeBucket();
  const dir = folder({ "session.log": "audit transcript" });
  const done = await uploadRawFolder({
    s3: s3Of(bucket),
    fs: nodeFs,
    dir,
    repo: "github.com/o/r",
    login: "u",
    runId: "orc-1",
    stage: "security",
  });
  assert.equal(done.status, "skipped");
  assert.equal(bucket.calls.length, 0, "not even a read");
});

/** A teardown over real files and a fake bucket and Sink. */
function rig({ uploadRaw, bucket }) {
  const root = mkdtempSync(join(tmpdir(), "d523t-"));
  dirs.push(root);
  const runsDir = join(root, "runs");
  mkdirSync(join(runsDir, "5-1-ab", "delegations", "d1"), { recursive: true });
  writeFileSync(join(runsDir, "5-1-ab", "session.log"), "chief");
  writeFileSync(join(runsDir, "5-1-ab", "delegations", "d1", "session.log"), "delegate");
  const records = [];
  const fetch = async (url, init = {}) => {
    if (new URL(url).host === "api.github.com") {
      if (new URL(url).pathname === "/repos/o/sink") return Response.json({ private: true });
      if ((init.method ?? "GET") === "GET") return new Response("{}", { status: 404 });
      records.push(JSON.parse(Buffer.from(JSON.parse(init.body).content, "base64").toString()));
      return Response.json({}, { status: 201 });
    }
    return bucket.fetch(url, init);
  };
  const lines = [];
  const t = createTeardown({
    fs: nodeFs,
    runsDir,
    slug: "o/r",
    identity: "dev-user",
    sink: { repo: "o/sink", token: "ghp_x" },
    s3: s3Of({ fetch }),
    uploadRaw,
    fetch,
    now: () => NOW,
    log: (l) => lines.push(l),
  });
  return { ...t, records, lines };
}
const END = (stage = "build", kind = "result") => ({
  issue: 5,
  stage,
  attempt: 1,
  claim: "5-1-ab",
  kind,
  result: {},
  trace: { delegations: [{ id: "d1", code: 0 }] },
});

test("without --upload-raw nothing raw leaves the machine: no request reaches the bucket", async () => {
  const bucket = fakeBucket();
  const r = rig({ uploadRaw: false, bucket });
  await r.teardown(END());
  assert.equal(bucket.calls.length, 0);
  assert.ok(r.records.length === 2 && r.records.every((x) => x.run.raw_upload === false));
});

test("with --upload-raw each run folder goes under its own run id, and each record says so", async () => {
  const bucket = fakeBucket();
  const r = rig({ uploadRaw: true, bucket });
  await r.teardown(END("build", "drain"));
  assert.deepEqual([...bucket.objects.keys()].sort(), [
    "raw/github.com/o/r/dev-user/orc-5-1-ab-d1/session.log",
    "raw/github.com/o/r/dev-user/orc-5-1-ab/session.log",
  ]);
  assert.ok(r.records.every((x) => x.run.raw_upload === true));
  assert.ok(!r.lines.join("\n").includes(SECRET));
});

test("with --upload-raw a security run still sends nothing raw, though its record says the flag was on", async () => {
  const bucket = fakeBucket();
  const r = rig({ uploadRaw: true, bucket });
  await r.teardown({ ...END("security"), trace: {} });
  assert.equal(bucket.calls.length, 0);
  assert.equal(r.records[0].run.raw_upload, true);
});

test("--upload-raw's settings come from the environment; a missing one refuses, naming it", () => {
  const runner = () => ({ status: 1, stdout: "", stderr: "" });
  const full = {
    AGENT_KIT_RAW_SINK_ENDPOINT: "https://s3.example.test",
    AGENT_KIT_RAW_SINK_BUCKET: "raw-bucket",
    AGENT_KIT_RAW_SINK_REGION: "us-east-1",
    ORCHESTRATE_S3_ACCESS_KEY_ID: KEY,
    ORCHESTRATE_S3_SECRET_ACCESS_KEY: SECRET,
    AGENT_KIT_RECORDS_SINK: "o/sink",
    AGENT_KIT_RECORDS_TOKEN: "ghp_t",
  };
  const ok = readSinks({ env: full, runner, uploadRaw: true });
  assert.equal(ok.refused, undefined);
  assert.equal(ok.raw.bucket, "raw-bucket");
  assert.deepEqual(ok.records, { repo: "o/sink", token: "ghp_t" });
  assert.equal(
    readSinks({ env: full, runner, uploadRaw: false }).raw,
    null,
    "not read without the flag",
  );
  const { ORCHESTRATE_S3_SECRET_ACCESS_KEY: _s, AGENT_KIT_RAW_SINK_BUCKET: _b, ...partial } = full;
  const refused = readSinks({ env: partial, runner, uploadRaw: true });
  assert.match(refused.refused, /AGENT_KIT_RAW_SINK_BUCKET, ORCHESTRATE_S3_SECRET_ACCESS_KEY/);
  assert.ok(!refused.refused.includes(KEY));
  for (const bad of [
    "http://s3.example.test",
    "https://s3.example.test/path",
    "not a url",
    "https://u:p@s3.example.test",
  ])
    assert.ok(
      readSinks({ env: { ...full, AGENT_KIT_RAW_SINK_ENDPOINT: bad }, runner, uploadRaw: true })
        .refused,
      bad,
    );
  assert.equal(
    readSinks({
      env: { ...full, AGENT_KIT_RAW_SINK_ENDPOINT: "http://localhost:9000" },
      runner,
      uploadRaw: true,
    }).refused,
    undefined,
  );
});

test("a Sink credential given as an op:// reference is read once with op, and a failure names the variable only", () => {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    return args.at(-1) === "op://v/sink/token"
      ? { status: 0, stdout: "ghp_from_op\n", stderr: "" }
      : { status: 1, stdout: "", stderr: "not signed in" };
  };
  const ok = readSinks({
    env: { AGENT_KIT_RECORDS_SINK: "o/sink", AGENT_KIT_RECORDS_TOKEN: "op://v/sink/token" },
    runner,
    uploadRaw: false,
  });
  assert.deepEqual(ok.records, { repo: "o/sink", token: "ghp_from_op" });
  const bad = readSinks({
    env: { AGENT_KIT_RECORDS_SINK: "o/sink", AGENT_KIT_RECORDS_TOKEN: "op://v/missing" },
    runner,
    uploadRaw: false,
  });
  assert.match(bad.refused, /AGENT_KIT_RECORDS_TOKEN/);
  const none = readSinks({ env: {}, runner, uploadRaw: false });
  assert.match(none.notice, /no Run Record will be kept: AGENT_KIT_RECORDS_SINK is not set/);
});
