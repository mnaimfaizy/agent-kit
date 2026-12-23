// The audit payload's envelope, its order of checks, the security-advisory
// fixtures and cases, both engines' hand-over, and the canonical byte form.
// Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { auditEnvelope, auditPayload, serialise } from "../cli/src/security/audit-payload.mjs";
import { REPORT_FORMAT_BLOB } from "../cli/src/security/audit-markdown.mjs";
import {
  BASE,
  HEAD,
  ROOT,
  SOURCE,
  assertRefused,
  envelopeFields,
  fixture,
  plant,
  read,
  record,
} from "./audit-payload-fixtures.mjs";

const schema = (name) => JSON.parse(readFileSync(join(ROOT, `cli/${name}.schema.json`), "utf8"));
const MEDIUM = Buffer.from(fixture("full-medium"));

test("each of the three schemas is at version 1 and refuses any other version", () => {
  const payload = read(MEDIUM).payload;
  const structured = {
    version: 1,
    header: {
      mode: "full",
      scope: "s",
      date: "2026-12-04",
      max_severity: "none",
      finding_count: 0,
    },
    findings: [],
    notes: null,
  };
  for (const [name, doc] of [
    ["audit-envelope", envelopeFields(MEDIUM)],
    ["audit-payload", payload],
    ["audit-structured", structured],
  ]) {
    const s = schema(name);
    assert.deepEqual(s.properties.version, { enum: [1] }, name);
    assert.deepEqual(problems(s, doc), [], name);
    for (const version of [0, 2, "1", null]) {
      assert.notDeepEqual(problems(s, { ...doc, version }), [], `${name} at ${version}`);
    }
    const { version, ...none } = doc;
    assert.notDeepEqual(problems(s, none), [], `${name} without a version`);
  }
});

test("the payload schema's envelope is the envelope schema", () => {
  const { $schema, title, description, ...envelope } = schema("audit-envelope");
  assert.deepEqual(schema("audit-payload").properties.envelope, envelope);
});

const good = envelopeFields(MEDIUM);
const prGood = envelopeFields(MEDIUM, { mode: "pr" });
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

const BAD_ENVELOPES = {
  "an unknown key": { ...good, trusted: true },
  "an unknown key in source": { ...good, source: { ...SOURCE, name: "x" } },
  "an unknown key in input": { ...good, input: { ...good.input, path: "x" } },
  "a missing source": without(good, "source"),
  "a source id that is not a positive integer": { ...good, source: { ...SOURCE, id: 0 } },
  "a fractional source id": { ...good, source: { ...SOURCE, id: 1.5 } },
  "a repository that is not owner/name": { ...good, source: { ...SOURCE, repository: "repo" } },
  ...Object.fromEntries(
    ["./repo", "../repo", "owner/.", "owner/..", "./.."].map((repository) => [
      `the repository ${repository}`,
      { ...good, source: { ...SOURCE, repository } },
    ]),
  ),
  "a mode of deep": { ...good, mode: "deep" },
  "a short head": { ...good, head: "1".repeat(39) },
  "a head that is not hex": { ...good, head: "g".repeat(40) },
  "an upper-case head": { ...good, head: "A".repeat(40) },
  "a base in full mode": { ...good, base: BASE },
  "a missing base in pr mode": without(prGood, "base"),
  "a base that is not 40 hex": { ...prGood, base: "2".repeat(41) },
  "an unknown completion": { ...good, completion: { state: "done" } },
  "a stopped run with no limit": { ...good, completion: { state: "stopped" } },
  "a stopped run with another limit": { ...good, completion: { state: "stopped", limit: "money" } },
  "a failed run with no exit code": { ...good, completion: { state: "failed" } },
  "a failed run with exit code 0": { ...good, completion: { state: "failed", exit_code: 0 } },
  "a failed run with a negative exit code": {
    ...good,
    completion: { state: "failed", exit_code: -1 },
  },
  "a failed run with a fractional exit code": {
    ...good,
    completion: { state: "failed", exit_code: 1.5 },
  },
  "a limit on a completed run": { ...good, completion: { state: "completed", limit: "turns" } },
  "a completed run with no input": without(good, "input"),
  "a no-report run with an input": { ...good, completion: { state: "no-report" } },
  "an empty input": { ...good, input: { ...good.input, size: 0 } },
  "an input digest that is not 64 hex": { ...good, input: { ...good.input, sha256: "ab" } },
  "an unknown input format": { ...good, input: { ...good.input, format: "html" } },
};

test("the envelope constructor accepts each completion the host can know", () => {
  for (const fields of [
    good,
    prGood,
    { ...without(good, "input"), completion: { state: "no-report" } },
    { ...good, completion: { state: "stopped", limit: "wall clock" } },
    { ...without(good, "input"), completion: { state: "stopped", limit: "tokens" } },
    { ...good, completion: { state: "failed", exit_code: 2 } },
    { ...good, completion: { state: "failed", exit_code: 256 } },
    { ...good, completion: { state: "failed", exit_code: 3221225477 } },
    { ...good, source: { ...SOURCE, repository: "my.org_x/re.po-1" } },
    { ...without(good, "input"), completion: { state: "failed", exit_code: 255 } },
  ]) {
    const envelope = auditEnvelope(fields);
    assert.deepEqual(envelope, fields);
    assert.ok(Object.isFrozen(envelope) && Object.isFrozen(envelope.source));
  }
});

test("the envelope constructor refuses every value outside the rules, naming no value", () => {
  for (const [why, fields] of Object.entries(BAD_ENVELOPES)) {
    assert.throws(
      () => auditEnvelope(fields),
      (e) => e.reason === "envelope-invalid" && !e.message.includes("trusted"),
      why,
    );
  }
  for (const fields of [without(good, "version"), { ...good, version: 2 }, null, "x"]) {
    assert.throws(
      () => auditEnvelope(fields),
      (e) => e.reason === "unknown-version",
    );
  }
});

test("row 1: an envelope whose version is missing or not 1 is refused as unknown-version", () => {
  for (const envelope of [
    without(good, "version"),
    { ...good, version: 2 },
    { ...good, version: "1" },
  ]) {
    assertRefused(auditPayload(envelope, MEDIUM), "envelope", "unknown-version", MEDIUM);
  }
});

test("row 2: an envelope that breaks any rule is refused as envelope-invalid", () => {
  for (const [why, envelope] of Object.entries(BAD_ENVELOPES)) {
    const got = auditPayload(envelope, MEDIUM);
    assert.deepEqual(got, { ok: false, part: "envelope", reason: "envelope-invalid" }, why);
    assertRefused(got, "envelope", "envelope-invalid", MEDIUM);
  }
});

test("row 3: a run that did not complete is refused without reading its report", () => {
  const noInput = without(good, "input");
  for (const [envelope, bytes] of [
    [{ ...noInput, completion: { state: "no-report" } }, Buffer.alloc(0)],
    [{ ...good, completion: { state: "stopped", limit: "turns" } }, MEDIUM],
    [{ ...noInput, completion: { state: "stopped", limit: "wall clock" } }, Buffer.alloc(0)],
    [{ ...good, completion: { state: "failed", exit_code: 1 } }, MEDIUM],
    [{ ...noInput, completion: { state: "failed", exit_code: 2 } }, Buffer.alloc(0)],
    // Not a report at all: it is never read, so it is not refused as one.
    [{ ...good, completion: { state: "failed", exit_code: 1 } }, Buffer.from([0xff, 0xfe])],
  ]) {
    assertRefused(auditPayload(envelope, bytes), "run", "run-not-completed", bytes);
  }
});

test("row 4: bytes whose size or SHA-256 differ from the envelope's input are refused", () => {
  const sized = { ...good, input: { ...good.input, size: good.input.size + 1 } };
  assertRefused(auditPayload(sized, MEDIUM), "input", "input-mismatch", MEDIUM);
  const changed = Buffer.from(MEDIUM);
  changed[changed.length - 2] ^= 1;
  assertRefused(auditPayload(good, changed), "input", "input-mismatch", changed);
  assertRefused(auditPayload(good, MEDIUM.subarray(1)), "input", "input-mismatch", MEDIUM);
});

test("the first failure is the one returned", () => {
  const stopped = { ...good, completion: { state: "stopped", limit: "tokens" } };
  const other = Buffer.from(fixture("full-clean"));
  assertRefused(auditPayload(stopped, other), "run", "run-not-completed", other);
  const deep = Buffer.from(fixture("deep-not-reproduced"));
  assertRefused(auditPayload(good, deep), "input", "input-mismatch", deep);
  assertRefused(
    auditPayload({ ...BAD_ENVELOPES["a base in full mode"], version: 2 }, MEDIUM),
    "envelope",
    "unknown-version",
    MEDIUM,
  );
  const invalid = { ...BAD_ENVELOPES["a base in full mode"], completion: { state: "no-report" } };
  assertRefused(auditPayload(invalid, MEDIUM), "envelope", "envelope-invalid", MEDIUM);
});

test("the envelope is read once: a getter cannot show the checks one value and the payload another", () => {
  let reads = 0;
  const shifty = {
    ...without(good, "head"),
    get head() {
      reads += 1;
      return reads === 1 ? HEAD : "EVIL";
    },
  };
  const got = auditPayload(shifty, MEDIUM);
  assert.equal(got.ok, true);
  assert.equal(got.payload.envelope.head, HEAD);
  reads = 0;
  assert.equal(auditEnvelope(shifty).head, HEAD);
});

test("an envelope that cannot be copied is envelope-invalid", () => {
  const proxy = new Proxy({ ...good }, {});
  assertRefused(auditPayload(proxy, MEDIUM), "envelope", "envelope-invalid", MEDIUM);
  assert.throws(
    () => auditEnvelope(proxy),
    (e) => e.reason === "envelope-invalid",
  );
  const withFunction = { ...good, source: { ...SOURCE, id: () => 1 } };
  assertRefused(auditPayload(withFunction, MEDIUM), "envelope", "envelope-invalid", MEDIUM);
});

test("an envelope nested too deeply to copy is envelope-invalid, never an exception", () => {
  let nested = 1;
  for (let i = 0; i < 200_000; i++) nested = [nested];
  const deep = { ...good, source: { ...SOURCE, id: nested } };
  assertRefused(auditPayload(deep, MEDIUM), "envelope", "envelope-invalid", MEDIUM);
  assert.throws(
    () => auditEnvelope(deep),
    (e) => e.reason === "envelope-invalid",
  );
});

test("the payload's envelope is a copy: changing the host's object afterwards changes nothing", () => {
  const fields = structuredClone(good);
  const got = auditPayload(fields, MEDIUM);
  fields.head = "f".repeat(40);
  fields.source.repository = "other/repo";
  assert.equal(got.payload.envelope.head, HEAD);
  assert.equal(got.payload.envelope.source.repository, SOURCE.repository);
});

test("the size is checked on the copy, so a view that misreports its length is refused", () => {
  const short = MEDIUM.length - 10;
  class Short extends Uint8Array {
    get length() {
      return short;
    }
  }
  const view = new Short(MEDIUM);
  const lying = { ...good, input: { ...good.input, size: short } };
  assertRefused(auditPayload(lying, view), "input", "input-mismatch", MEDIUM);
});

test("the bytes are copied before the digest, whatever buffer holds them", () => {
  const shared = new Uint8Array(new SharedArrayBuffer(MEDIUM.length));
  shared.set(MEDIUM);
  const got = auditPayload(good, shared);
  assert.equal(got.ok, true);
  assert.deepEqual(got.payload, read(MEDIUM).payload);
});

test("bytes must be given as bytes", () => {
  assert.throws(() => auditPayload(good, fixture("full-medium")), TypeError);
});

const ADVISORY_SEVERITY = (max) => (max === "none" ? "low" : max);
const publisherCount = (rec) => {
  const line = rec.publisher.output.find((l) => l.startsWith("finding_count="));
  return Number(line.slice("finding_count=".length));
};

for (const name of [
  "full-clean",
  "full-medium",
  "full-high-critical",
  "pr-clean",
  "pr-introduced",
  "pr-pre-existing",
]) {
  test(`the ${name} fixture gives a valid payload that agrees with its record`, () => {
    const rec = record(name);
    const bytes = Buffer.from(fixture(name));
    const got = read(bytes, { mode: rec.mode });
    assert.equal(got.ok, true);
    const { report } = got.payload;
    assert.deepEqual(problems(schema("audit-payload"), got.payload), []);
    assert.equal(report.header.mode, rec.mode);
    assert.equal(report.findings.length, publisherCount(rec));
    assert.equal(ADVISORY_SEVERITY(report.header.max_severity), rec.publisher.severity);
    assert.equal(report.findings.length, report.header.finding_count);
    for (const f of report.findings) assert.equal(f.concept_id.provisional, true);
  });
}

test("the deep-not-reproduced fixture is refused as unsupported-mode", () => {
  const bytes = Buffer.from(fixture("deep-not-reproduced"));
  for (const mode of ["full", "pr"]) {
    assertRefused(read(bytes, { mode }), "report", "unsupported-mode", bytes);
  }
  const planted = plant(fixture("deep-not-reproduced"), "deep-not-reproduced");
  assertRefused(read(planted), "report", "unsupported-mode", planted, "deep-not-reproduced");
});

// The Deep scan's records have no envelope: version 1 holds only `full` and `pr` runs.
const ENGINE_KEYS = (rec) => [
  ...Object.keys(rec.workflow).map((mode) => [`workflow.${mode}`, rec.workflow[mode], mode]),
  ["orchestrate", rec.orchestrate, "pr"],
];

test("each no-report case gives run-not-completed for the envelope its host would build", () => {
  const rec = record("no-report");
  assert.deepEqual(Object.keys(rec.workflow).sort(), ["full", "pr"]);
  for (const [key, , mode] of ENGINE_KEYS(rec)) {
    for (const completion of [{ state: "no-report" }, { state: "failed", exit_code: 1 }]) {
      const fields = without(envelopeFields(MEDIUM, { mode }), "input");
      const envelope = auditEnvelope({ ...fields, completion });
      const got = auditPayload(envelope, Buffer.alloc(0));
      assert.deepEqual(got, { ok: false, part: "run", reason: "run-not-completed" }, key);
    }
  }
});

test("each publish-failed case gives a valid payload for the report fixture it names", () => {
  const rec = record("publish-failed");
  const cases = [["publisher", rec.publisher], ...ENGINE_KEYS(rec).map(([k, v]) => [k, v])];
  assert.equal(rec.deep_scan.fixture, "deep-not-reproduced");
  for (const [key, value] of cases) {
    const mode = record(value.fixture).mode;
    const text = plant(fixture(value.fixture), `publish-failed-${key}`);
    const got = read(text, { mode });
    assert.equal(got.ok, true, key);
    assert.equal(got.payload.report.findings.length, publisherCount(record(value.fixture)), key);
  }
});

const completionOf = (code, report) => {
  if (code !== 0) return { state: "failed", exit_code: code };
  return report.length ? { state: "completed" } : { state: "no-report" };
};
const inputOf = (report) =>
  report.length
    ? {
        input: {
          size: report.length,
          sha256: createHash("sha256").update(report).digest("hex"),
          format: "markdown",
        },
      }
    : {};

// security-audit-reusable.yml: the id is not read today, so `repository_id`
// stands for what the job would read from the `github` context.
function workflowEnvelope({ github, inputs, launchCode, report }) {
  const pr = inputs.mode === "pr";
  return auditEnvelope({
    version: 1,
    source: { id: github.repository_id, repository: github.repository },
    mode: inputs.mode,
    head: pr ? inputs.head_sha : github.sha,
    ...(pr ? { base: inputs.base_sha } : {}),
    completion: completionOf(Number(launchCode), report),
    ...inputOf(report),
  });
}

// pipelines.mjs: the engine runs only `pr` audits; the id is not read today.
function orchestrateEnvelope({ ctx, repositoryId, target, exitCode, report }) {
  return auditEnvelope({
    version: 1,
    source: { id: repositoryId, repository: ctx.repo },
    mode: "pr",
    head: target.head_sha,
    base: target.base_sha,
    completion: completionOf(exitCode, report),
    ...inputOf(report),
  });
}

test("the engine values the envelope table names are where it says", () => {
  const workflow = readFileSync(
    join(ROOT, ".github/workflows/security-audit-reusable.yml"),
    "utf8",
  );
  for (const name of [
    "inputs.mode",
    "inputs.head_sha",
    "inputs.base_sha",
    "github.sha",
    "github.repository",
    "name: Run security audit (agent-kit stage audit)",
    "name: Collect transcript",
  ]) {
    assert.ok(workflow.includes(name), name);
  }
  const pipelines = readFileSync(join(ROOT, "cli/src/factory/run/pipelines.mjs"), "utf8");
  for (const name of ["ctx.repo", "head_sha", "base_sha"])
    assert.ok(pipelines.includes(name), name);
});

test("pr-introduced as both engines hand it over gives identical serialised bytes", () => {
  const report = Buffer.from(fixture("pr-introduced"));
  const workflow = workflowEnvelope({
    github: { repository_id: SOURCE.id, repository: SOURCE.repository, sha: "9".repeat(40) },
    inputs: { mode: "pr", head_sha: HEAD, base_sha: BASE },
    launchCode: "0",
    report,
  });
  const orchestrate = orchestrateEnvelope({
    ctx: { repo: SOURCE.repository },
    repositoryId: SOURCE.id,
    target: { head_sha: HEAD, base_sha: BASE },
    exitCode: 0,
    report,
  });
  const a = auditPayload(workflow, report);
  const b = auditPayload(orchestrate, report);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(serialise(a.payload), serialise(b.payload));
  assert.equal(a.payload.report.findings[0].concept_id.id, "synthetic-upload-path-join");
  assert.equal(a.payload.report.findings[0].concept_id.provisional, true);
});

test("a full run on the Workflow engine audits github.sha and carries no base", () => {
  const report = Buffer.from(fixture("full-medium"));
  const envelope = workflowEnvelope({
    github: { repository_id: SOURCE.id, repository: SOURCE.repository, sha: HEAD },
    inputs: { mode: "full", head_sha: "", base_sha: "" },
    launchCode: "0",
    report,
  });
  assert.equal(envelope.head, HEAD);
  assert.equal(Object.hasOwn(envelope, "base"), false);
  assert.equal(auditPayload(envelope, report).ok, true);
});

test("serialise sorts keys by code point, writes no whitespace and keeps array order", () => {
  const value = { b: [3, 1, 2], a: { "\u{1F600}": 1, "\uFFFF": 2, z: "x y" }, "": null };
  assert.equal(
    serialise(value).toString("utf8"),
    '{"":null,"a":{"z":"x y","\uFFFF":2,"\u{1F600}":1},"b":[3,1,2]}',
  );
});

test("deep-equal payloads give identical bytes, whatever order their keys were set in", () => {
  const { payload } = read(MEDIUM);
  const reordered = JSON.parse(JSON.stringify(payload), function (key, value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).reverse());
  });
  assert.deepEqual(reordered, payload);
  assert.deepEqual(serialise(reordered), serialise(payload));
  assert.deepEqual(read(MEDIUM).payload, payload);
});

test("serialise refuses what is not a JSON value", () => {
  for (const value of [{ a: undefined }, { a: NaN }, { a: new Date(0) }, { a: () => 1 }]) {
    assert.throws(() => serialise(value), TypeError);
  }
});

test("the SHA-256 of serialise for pr-introduced under a fixed envelope is pinned", () => {
  const { payload } = read(fixture("pr-introduced"), { mode: "pr" });
  assert.equal(
    createHash("sha256").update(serialise(payload)).digest("hex"),
    "bf8048c1a9c231c6164a6553ed3d3c4eba96b5a694fd0627e014f7b3e896e7a4",
  );
});

test("skills/security-audit/report-format.md is the version the Markdown adapter reads", () => {
  const file = "skills/security-audit/report-format.md";
  const bytes = readFileSync(join(ROOT, file));
  const blob = createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
    .digest("hex");
  assert.equal(
    blob,
    REPORT_FORMAT_BLOB,
    `${file} changed: check cli/src/security/audit-markdown.mjs against it, then set REPORT_FORMAT_BLOB`,
  );
});
