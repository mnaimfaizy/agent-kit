// Static: the rules the skill copies from cli/src/security/confidential-destination.mjs
// stay equal to their originals, and bodies and entries the CLI builds, from
// subjects made from copies of scripts/fixtures/security-advisory/, read as
// table A row A7. The CLI is not installed with the skill, so a copy of the
// skill alone skips this suite.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import * as records from "../../../skills/security-response/response-records.mjs";
import * as destination from "../../../skills/security-response/response-destination.mjs";
import { T0, addReport, entryBytesOf, fakeApi, reportBodyOf, settings } from "./fakes.mjs";

const root = new URL("../../../", import.meta.url);
const cliModule = new URL("cli/src/security/confidential-destination.mjs", root);
const skip = existsSync(cliModule) ? false : "the CLI is not beside this copy of the skill";

const load = async () => ({
  cli: await import(cliModule),
  payload: await import(new URL("cli/src/security/audit-payload.mjs", root)),
  delivery: await import(new URL("cli/src/security/audit-delivery.mjs", root)),
});

const FIXTURES = new URL("scripts/fixtures/security-advisory/", root);

// Each fixture report that reads as a payload with findings, under a synthetic
// completed envelope, as the payload suites make one. The files are read only.
async function subjects() {
  const { payload } = await load();
  const out = [];
  for (const name of readdirSync(FIXTURES).filter((f) => f.endsWith(".md") && f !== "README.md")) {
    const text = readFileSync(new URL(name, FIXTURES), "utf8");
    const mode = /^- \*\*Mode:\*\* pr$/m.test(text) ? "pr" : "full";
    for (const copy of [
      text,
      text.replaceAll("### Notes\n", "### Notes\n\n@owner #1 <b>x</b> --> `````` ok\n"),
    ]) {
      const bytes = Buffer.from(copy, "utf8");
      const envelope = payload.auditEnvelope({
        version: 1,
        source: { id: 4242, repository: "owner/repo" },
        mode,
        head: "1".repeat(40),
        ...(mode === "pr" ? { base: "2".repeat(40) } : {}),
        completion: { state: "completed" },
        input: { size: bytes.length, sha256: records.sha256(bytes), format: "markdown" },
      });
      const read = payload.auditPayload(envelope, bytes);
      if (read.ok && read.payload.report.findings.length) out.push({ name, subject: read.payload });
    }
  }
  return out;
}

test("the copied constants equal the CLI's", { skip }, async () => {
  const { cli } = await load();
  assert.equal(records.MARKER_PREFIX, cli.MARKER_PREFIX);
  assert.equal(records.REPORT_TITLE, cli.REPORT_TITLE);
  assert.equal(records.BODY_LIMIT, cli.BODY_LIMIT);
  const source = readFileSync(cliModule, "utf8");
  assert.ok(source.includes(`const MARKER_SUFFIX = "${records.MARKER_SUFFIX}";`));
  assert.ok(source.includes(`const PER_PAGE = ${records.PER_PAGE};`));
  const labels = [...source.matchAll(/^ {2}\["([^"]+)", "[a-z_]+"\],$/gm)].map((m) => m[1]);
  assert.deepEqual(labels, destination.FINDING_LABELS);
});

test("the copied normalisation and canonical JSON equal the CLI's", { skip }, async () => {
  const { cli, payload } = await load();
  const texts = ["", "a", "a\r\nb\rc\n", "x \t\n\u00a0\u2028", "\r\r\n\n", " lead", "a\n\n\n"];
  for (const t of texts) assert.equal(records.normalised(t), cli.normalised(t));
  const values = [
    null,
    1,
    -0.5,
    "é\u2028",
    [1, { b: 1, a: [] }],
    { "\u00e9": 1, z: 2, Z: 3, "\ud83d\ude00": 4 },
  ];
  for (const v of values)
    assert.ok(Buffer.from(records.canonical(v), "utf8").equals(payload.serialise(v)));
});

test("the copied marker and entry shapes equal the CLI's schemas", { skip }, () => {
  const marker = JSON.parse(
    readFileSync(new URL("cli/delivery-report-marker.schema.json", root), "utf8"),
  );
  assert.deepEqual(marker.required, destination.MARKER_KEYS);
  assert.deepEqual(Object.keys(marker.properties), destination.MARKER_KEYS);
  assert.deepEqual(marker.properties.part.enum, ["execution", "report"]);
  for (const k of ["delivery", "digest", "content"])
    assert.equal(marker.properties[k].pattern, "^[0-9a-f]{64}$");
  const entry = JSON.parse(
    readFileSync(new URL("cli/delivery-execution-entry.schema.json", root), "utf8"),
  );
  assert.deepEqual(entry.properties.marker.required, destination.MARKER_KEYS);
  assert.deepEqual(entry.properties.entry.required, destination.ENTRY_KEYS);
  assert.deepEqual(entry.properties.entry.properties.mode.enum, ["full", "pr"]);
  const shapes = entry.properties.entry.properties.completion.anyOf.map((s) => ({
    state: s.properties.state.enum[0],
    keys: s.required.filter((k) => k !== "state"),
  }));
  assert.deepEqual(
    shapes,
    destination.COMPLETIONS.map(({ state, keys }) => ({ state, keys })),
  );
  assert.deepEqual(entry.properties.entry.properties.completion.anyOf[2].properties.limit.enum, [
    "wall clock",
    "turns",
    "tokens",
  ]);
});

test(
  "bodies and entries the CLI builds from fixture subjects are the suites' own, and read as A7",
  { skip },
  async () => {
    const { cli, delivery } = await load();
    const list = await subjects();
    assert.ok(list.length >= 4, "fixture subjects with findings");
    for (const [n, { subject }] of list.entries()) {
      const d = `c0ffee${String(n + 1).padStart(58, "0")}`;
      const digest = delivery.subjectDigest(subject).sha256;
      const body = cli.reportBody({ delivery: d, digest, subject });
      const bytes = cli.executionEntry({ delivery: d, digest, subject });
      assert.equal(
        body,
        reportBodyOf({ delivery: d, digest, subject }),
        "the suites build the CLI's body",
      );
      assert.ok(bytes.equals(entryBytesOf({ delivery: d, digest, subject })), "and its entry");
      const api = fakeApi();
      api.issues = [];
      addReport(api, { n: n + 1, concepts: [], time: T0, body, entryBytes: bytes });
      const s = settings({ source: subject.envelope.source.id });
      const [issue] = (await destination.readDestination({ api, settings: s })).issues;
      assert.equal(issue.result, "report", "row A7");
      assert.deepEqual(
        issue.findings.map((f) => f.concept),
        subject.report.findings.map((f) => f.concept_id.id),
      );
    }
  },
);

test(
  "entries the CLI builds for every completion state fit the copied entry rules",
  { skip },
  async () => {
    const { cli } = await load();
    const completions = [
      { state: "completed" },
      { state: "no-report" },
      { state: "stopped", limit: "turns" },
      { state: "failed", exit_code: 2 },
    ];
    for (const mode of ["full", "pr"]) {
      for (const completion of completions) {
        const envelope = {
          source: { id: 4242 },
          mode,
          head: "1".repeat(40),
          base: "2".repeat(40),
          completion,
        };
        const bytes = cli.executionEntry({
          delivery: "c".repeat(64),
          digest: "d".repeat(64),
          subject: { envelope },
        });
        assert.ok(destination.entryFits(JSON.parse(bytes.toString("utf8")), bytes));
      }
    }
  },
);
