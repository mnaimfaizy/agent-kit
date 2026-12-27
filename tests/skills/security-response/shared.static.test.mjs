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
import {
  FACTS,
  T0,
  addReport,
  entryBytesOf,
  executionOf,
  fakeApi,
  reportBodyOf,
  settings,
} from "./fakes.mjs";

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
      const digest = delivery.deliveryDigest(FACTS, subject).sha256;
      const body = cli.reportBody({ delivery: d, digest, subject });
      const execution = executionOf(subject);
      const bytes = cli.executionEntry({ delivery: d, digest, execution, facts: FACTS, subject });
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

// One subject for each row of `result` and `completion`, as `executionEntry` reads them.
function rowSubjects(mode) {
  const envelopeOf = (completion) => ({
    source: { id: 4242 },
    mode,
    head: "1".repeat(40),
    ...(mode === "pr" ? { base: "2".repeat(40) } : {}),
    completion,
  });
  const incomplete = [
    { state: "no-report" },
    { state: "stopped", limit: "turns" },
    { state: "failed", exit_code: 2 },
  ];
  const completed = envelopeOf({ state: "completed" });
  return [
    { envelope: completed, report: { findings: [] } },
    { envelope: completed, report: { findings: [{}] } },
    ...incomplete.map((c) => ({
      envelope: envelopeOf(c),
      refusal: { part: "run", reason: "run-not-completed" },
    })),
    { version: 1, refusal: { part: "execution", reason: "nothing-handed-over" } },
    { version: 1, refusal: { part: "execution", reason: "transfer-refused" } },
  ];
}

const executionFor = (mode) => ({
  version: 1,
  source: 4242,
  mode,
  head: "1".repeat(40),
  ...(mode === "pr" ? { base: "2".repeat(40) } : {}),
  execution: "run-1",
});

const cliEntry = (cli, mode, subject) =>
  cli.executionEntry({
    delivery: "c".repeat(64),
    digest: "d".repeat(64),
    execution: executionFor(mode),
    facts: FACTS,
    subject,
  });

// The CLI's own reading of an entry's bytes: its probe over an API that holds
// only those bytes, written by the publisher. A record of version 1 is an entry.
async function cliReads(cli, bytes) {
  const repo = "owner/destination";
  const path = `executions/${"c".repeat(64)}.json`;
  const answers = {
    "/installation/repositories": { repositories: [{ id: 77, full_name: repo }] },
    [`/repos/${repo}`]: {
      id: 77,
      full_name: repo,
      default_branch: "main",
      owner: { id: 5, type: "User" },
      visibility: "private",
      private: true,
    },
    [`/repos/${repo}/contents/${path}`]: {
      type: "file",
      path,
      encoding: "base64",
      content: bytes.toString("base64"),
      url: `https://api.github.com/repos/${repo}/contents/${path}`,
    },
    [`/repos/${repo}/commits`]: [
      {
        author: { id: 9 },
        committer: { id: 9 },
        commit: { verification: { verified: true, reason: "valid" } },
      },
    ],
  };
  const api = {
    request: async ({ path: asked }) => ({
      status: 200,
      headers: {},
      body: structuredClone(answers[asked.split("?")[0]]),
    }),
  };
  const dest = cli.confidentialDestination({
    api,
    boundary: { destination: 77, owner: 5, publisher: 9 },
  });
  const got = await dest.probe({ delivery: "c".repeat(64), part: "execution" });
  return got.found === "one" && got.record.version === 1;
}

test(
  "entries the CLI builds for every row of result and completion fit the copied entry rules",
  { skip },
  async () => {
    const { cli } = await load();
    for (const mode of ["full", "pr"]) {
      for (const subject of rowSubjects(mode)) {
        const bytes = cliEntry(cli, mode, subject);
        assert.ok(destination.entryFits(JSON.parse(bytes.toString("utf8")), bytes));
        assert.ok(await cliReads(cli, bytes), "and the CLI reads it as an entry");
      }
    }
  },
);

test(
  "the copy and the CLI accept and refuse the same entries: each row, and one broken case of each field",
  { skip },
  async () => {
    const { cli } = await load();
    const fileOf = (mode, n) =>
      JSON.parse(cliEntry(cli, mode, rowSubjects(mode)[n]).toString("utf8"));
    const bytesOf = (file) => Buffer.from(records.canonical(file), "utf8");
    // Row 0 is clean, 1 report-expected, 2 to 4 run-not-completed, 5 and 6 the no-result ones.
    const broken = (n, change, mode = "full") => {
      const file = fileOf(mode, n);
      change(file.entry, file);
      file.marker.content = records.sha256(records.canonical(file.entry));
      return file;
    };
    const cases = {
      "version 2": broken(0, (e) => (e.version = 2)),
      "source 0": broken(0, (e) => (e.source = 0)),
      "mode other": broken(0, (e) => (e.mode = "deep")),
      "a short head": broken(0, (e) => (e.head = "1".repeat(39))),
      "base in full mode": broken(0, (e) => (e.base = "2".repeat(40))),
      "pr mode with no base": broken(0, (e) => delete e.base, "pr"),
      "an empty run id": broken(0, (e) => (e.run.id = "")),
      "attempt 0": broken(0, (e) => (e.run.attempt = 0)),
      "attempt 1.5": broken(0, (e) => (e.run.attempt = 1.5)),
      "an extra run key": broken(0, (e) => (e.run.x = 1)),
      "no run": broken(0, (e) => delete e.run),
      "a harness out of pattern": broken(0, (e) => (e.harness = "Claude Code")),
      "a kit with its v": broken(0, (e) => (e.kit = "v1.0.0-beta.25")),
      "a kit of another stage": broken(0, (e) => (e.kit = "1.0.0-gamma.1")),
      "usage known without tokens": broken(0, (e) => (e.usage = { state: "known" })),
      "usage with negative tokens": broken(0, (e) => (e.usage = { state: "known", tokens: -1 })),
      "usage unknown with tokens": broken(0, (e) => (e.usage = { state: "unknown", tokens: 1 })),
      "another result state": broken(0, (e) => (e.result = { state: "passed" })),
      "clean with a reason": broken(0, (e) => (e.result.reason = "run-not-completed")),
      "no-valid-result with no reason": broken(6, (e) => delete e.result.reason),
      "another reason": broken(6, (e) => (e.result.reason = "lost")),
      "no result": broken(0, (e) => delete e.result),
      "clean with no completion": broken(0, (e) => delete e.completion),
      "clean and stopped": broken(0, (e) => (e.completion = { state: "stopped", limit: "turns" })),
      "report-expected and failed": broken(
        1,
        (e) => (e.completion = { state: "failed", exit_code: 1 }),
      ),
      "run-not-completed and completed": broken(2, (e) => (e.completion = { state: "completed" })),
      "run-not-completed with no completion": broken(2, (e) => delete e.completion),
      "nothing-handed-over with a completion": broken(
        5,
        (e) => (e.completion = { state: "completed" }),
      ),
      "transfer-refused with a completion": broken(
        6,
        (e) => (e.completion = { state: "no-report" }),
      ),
      "an unknown limit": broken(3, (e) => (e.completion = { state: "stopped", limit: "minutes" })),
      "an extra entry key": broken(0, (e) => (e.x = 1)),
      "part report": broken(0, (e, f) => (f.marker.part = "report")),
    };
    for (const mode of ["full", "pr"]) {
      for (const n of rowSubjects(mode).keys()) {
        const file = fileOf(mode, n);
        assert.ok(destination.entryFits(file, bytesOf(file)), `${mode} row ${n}: the copy`);
        assert.ok(await cliReads(cli, bytesOf(file)), `${mode} row ${n}: the CLI`);
      }
    }
    // Every pair of the five results and the five completion forms, none
    // included: exactly the rows of rule 2 are accepted, by both readers.
    const RULE_2 = new Set([
      "clean/completed",
      "report-expected/completed",
      "no-valid-result:run-not-completed/stopped",
      "no-valid-result:run-not-completed/no-report",
      "no-valid-result:run-not-completed/failed",
      "no-valid-result:nothing-handed-over/none",
      "no-valid-result:transfer-refused/none",
    ]);
    for (const mode of ["full", "pr"]) {
      const rows = rowSubjects(mode).map((_, n) => fileOf(mode, n).entry);
      const results = [0, 1, 2, 5, 6].map((n) => rows[n].result);
      const completions = [undefined, ...[0, 2, 3, 4].map((n) => rows[n].completion)];
      assert.deepEqual(
        completions.map((c) => c?.state),
        [undefined, "completed", "no-report", "stopped", "failed"],
      );
      let accepted = 0;
      for (const result of results) {
        for (const completion of completions) {
          const pair = `${result.state}${result.reason ? `:${result.reason}` : ""}/${completion?.state ?? "none"}`;
          const file = broken(
            0,
            (e) => {
              e.result = structuredClone(result);
              if (completion === undefined) delete e.completion;
              else e.completion = structuredClone(completion);
            },
            mode,
          );
          const fits = RULE_2.has(pair);
          if (fits) accepted += 1;
          assert.equal(
            destination.entryFits(file, bytesOf(file)),
            fits,
            `${mode} ${pair}: the copy`,
          );
          assert.equal(await cliReads(cli, bytesOf(file)), fits, `${mode} ${pair}: the CLI`);
        }
      }
      assert.equal(accepted, RULE_2.size, `${mode}: every row of rule 2 is among the pairs`);
    }
    // A harness that fits the pattern is read although no list names it yet.
    const newer = broken(0, (e) => (e.harness = "a-harness-not-yet-listed"));
    assert.ok(destination.entryFits(newer, bytesOf(newer)), "the copy takes a newer harness");
    assert.ok(await cliReads(cli, bytesOf(newer)), "the CLI takes a newer harness");
    for (const [name, file] of Object.entries(cases)) {
      assert.equal(destination.entryFits(file, bytesOf(file)), false, `the copy refuses ${name}`);
      assert.equal(await cliReads(cli, bytesOf(file)), false, `the CLI refuses ${name}`);
    }
    const good = fileOf("full", 0);
    const wrong = { ...good, marker: { ...good.marker, content: "0".repeat(64) } };
    assert.equal(destination.entryFits(wrong, bytesOf(wrong)), false, "a wrong content");
    assert.equal(await cliReads(cli, bytesOf(wrong)), false, "a wrong content");
    const pretty = Buffer.from(JSON.stringify(good, null, 2), "utf8");
    assert.equal(destination.entryFits(good, pretty), false, "bytes that are not canonical");
    assert.equal(await cliReads(cli, pretty), false, "bytes that are not canonical");
  },
);

const SKILL = new URL("skills/security-response/", root);
const textOf = (url) => readFileSync(url, "utf8");

// The text of a top-level declaration: from `start` to the first line after it
// that closes it at column 0.
function declaration(source, start) {
  const at = source.indexOf(start);
  assert.notEqual(at, -1, `the source has no ${start}`);
  const end = /\n(\}|\};|\];)\n/g;
  end.lastIndex = at;
  const close = end.exec(source);
  assert.ok(close, `${start} is not closed`);
  return source.slice(at, close.index + close[0].length - 1);
}

test("the copied claims, markerOf, shown and fenced are the CLI's text", { skip }, () => {
  const cli = textOf(cliModule);
  const copy = textOf(new URL("response-destination.mjs", SKILL));
  assert.equal(
    declaration(copy, "function claims("),
    declaration(cli, "function claims("),
    "claims (A4) is the CLI's",
  );
  // The two differences are named: the copy checks the marker with its own
  // schema reading, which the cases below hold to the CLI's schema, and builds
  // the line with the canonical JSON held equal above.
  const cliMarker = declaration(cli, "function markerOf(")
    .replace(
      "if (!isObject(marker) || problems(MARKER_SCHEMA, marker).length) return null;",
      "if (!deliveryMarkerFits(marker)) return null;",
    )
    .replace("markerLine(marker)", "deliveryLine(marker)");
  assert.equal(declaration(copy, "function markerOf("), cliMarker, "markerOf is the CLI's");
  const recordsText = textOf(new URL("response-records.mjs", SKILL));
  const hidden = (text) => text.split("\n").find((l) => l.startsWith("const HIDDEN = "));
  assert.equal(hidden(recordsText), hidden(cli), "HIDDEN is the CLI's");
  // From `shown` through `fenced`, which follows it in both, with `export` dropped.
  const shownOf = (text) => declaration(text.replace(/^export /gm, ""), "const shown = ");
  assert.equal(shownOf(recordsText), shownOf(cli), "shown and fenced are the CLI's");
});

// Copies that differ from the CLI on purpose, pinned on both sides: a change to
// either fails here, and the person who made it checks the copy against the
// CLI, then pins the pair again.
const PINNED = [
  {
    what: "the commit attribution: writtenByPublisher is commitWriter(...) === 'publisher'",
    cli: ["function commitWriter("],
    copy: ["response-destination.mjs", "function writtenByPublisher("],
    digests: [
      "915b8e02243af5e151c5dde383e5c1c7038fba35317780aacc38ef5a979c190c",
      "88c915549c699fc7fe9699ce539412e20526b963c7eba36416fbf1331aa398e8",
    ],
  },
  {
    what: "the Execution entry rules: entryFits refuses what entryFile reads as another version",
    cli: ["function entryFile("],
    copy: ["response-destination.mjs", "export function entryFits("],
    digests: [
      "e2b1085ca78fb32804cbfe5c802164019a926571be26a28bc7a40905905cd06d",
      "3b3a65887e72e9ea2c4ff7cd83fbf82a32700049cc1b8f8cc31c290c3312b06d",
    ],
  },
  {
    what: "the repository checks: destinationRepo, from nameOf, repository and repoOf",
    cli: ["async function nameOf(", "async function repository(", "const repoOf = "],
    copy: ["response-destination.mjs", "export async function destinationRepo("],
    digests: [
      "767e8b45277c557410b923646a2e32ce060e99f16fd0073bf855b83cc53c17dd",
      "5d74b2ccf6c39ccecdbee6028d5359aabc586dfe5b4a870b5d226bf6a414c377",
    ],
  },
  {
    what: "the reader checks: READERS, an unreadable answer read as a refusal",
    cli: ["const READERS = ["],
    copy: ["response-submit.mjs", "const READERS = ["],
    digests: [
      "c8522dfb8c35a778849fc546361f223e2067aa37de59800d491ba568556439c8",
      "e2e4c4b50650c5ce6a8cefc59f9cde8d778c5804e0f62aecbef038829ef32d38",
    ],
  },
];

test("the copies that differ from the CLI on purpose are pinned on both sides", { skip }, () => {
  const cli = textOf(cliModule);
  for (const {
    what,
    cli: starts,
    copy: [file, start],
    digests,
  } of PINNED) {
    const cliText = starts.map((s) => declaration(cli, s)).join("\n");
    const copyText = declaration(textOf(new URL(file, SKILL)), start);
    assert.equal(records.sha256(cliText), digests[0], `the CLI changed ${what}: check the copy`);
    assert.equal(records.sha256(copyText), digests[1], `the copy changed ${what}: check the CLI`);
  }
});

test(
  "markers and entries the copy refuses, and what the CLI's schemas say of them",
  { skip },
  async () => {
    const { cli } = await load();
    const { problems } = await import(new URL("cli/src/harness/custom/schema.mjs", root));
    const schema = (name) => JSON.parse(textOf(new URL(`cli/${name}.schema.json`, root)));
    const markerSchema = schema("delivery-report-marker");
    const entrySchema = schema("delivery-execution-entry");
    const entryOf = (mode) =>
      JSON.parse(cliEntry(cli, mode, rowSubjects(mode)[0]).toString("utf8"));
    const bytesOf = (file) => Buffer.from(records.canonical(file), "utf8");
    // Each case breaks one rule: `content` is computed again unless the case is about it.
    const changed = (mode, change, { content = true } = {}) => {
      const file = entryOf(mode);
      change(file);
      if (content) file.marker.content = records.sha256(records.canonical(file.entry));
      return file;
    };
    const cases = [
      { name: "base in full mode", file: changed("full", (f) => (f.entry.base = "2".repeat(40))) },
      { name: "pr mode with no base", file: changed("pr", (f) => delete f.entry.base) },
      {
        name: "a wrong content",
        file: changed("full", (f) => (f.marker.content = "0".repeat(64)), { content: false }),
      },
      { name: "source 0", file: changed("full", (f) => (f.entry.source = 0)) },
      { name: "source 1.5", file: changed("full", (f) => (f.entry.source = 1.5)) },
      { name: "part report", file: changed("full", (f) => (f.marker.part = "report")) },
      { name: "an extra entry key", schema: true, file: changed("full", (f) => (f.entry.x = 1)) },
      { name: "an extra file key", schema: true, file: changed("full", (f) => (f.x = 1)) },
      { name: "an extra marker key", schema: true, file: changed("full", (f) => (f.marker.x = 1)) },
      { name: "version 2", schema: true, file: changed("full", (f) => (f.entry.version = 2)) },
      {
        name: "an unknown limit",
        schema: true,
        file: changed("full", (f) => (f.entry.completion = { state: "stopped", limit: "minutes" })),
      },
    ];
    for (const mode of ["full", "pr"]) {
      const file = entryOf(mode);
      assert.ok(destination.entryFits(file, bytesOf(file)), `${mode}: the CLI's own entry fits`);
      assert.equal(problems(entrySchema, file).length, 0);
    }
    for (const { name, file, schema: bySchema = false } of cases) {
      assert.equal(destination.entryFits(file, bytesOf(file)), false, `the copy refuses ${name}`);
      assert.equal(problems(entrySchema, file).length > 0, bySchema, `the CLI's schema on ${name}`);
    }
    const good = entryOf("full");
    const pretty = Buffer.from(JSON.stringify(good, null, 2), "utf8");
    assert.equal(destination.entryFits(good, pretty), false, "bytes that are not canonical");

    const markers = [
      { ...good.marker, x: 1 },
      { ...good.marker, version: 2 },
      { ...good.marker, part: "other" },
      { ...good.marker, delivery: "c".repeat(63) },
      { ...good.marker, digest: "D".repeat(64) },
      Object.fromEntries(Object.entries(good.marker).filter(([k]) => k !== "content")),
    ];
    assert.ok(destination.deliveryMarkerFits(good.marker));
    assert.equal(problems(markerSchema, good.marker).length, 0);
    for (const [n, m] of markers.entries()) {
      assert.equal(destination.deliveryMarkerFits(m), false, `marker case ${n}`);
      assert.ok(problems(markerSchema, m).length > 0, `the CLI's schema refuses marker case ${n}`);
    }
  },
);
