// The structured adapter: its refusals (rows 5, 6, 8 and 9) and that it gives
// the same `report` part as the Markdown adapter for the same content. Every
// input is the structured form of a security-advisory fixture with the one change named.

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditPayload, serialise } from "../cli/src/security/audit-payload.mjs";
import {
  assertRefused,
  envelopeFields,
  fixture,
  marker,
  read,
  valid,
} from "./audit-payload-fixtures.mjs";

// Written by hand from pr-introduced.md, not from either adapter's output.
const PR_INTRODUCED = {
  version: 1,
  header: {
    mode: "pr",
    scope: "the synthetic pull request's diff",
    date: "2026-12-04",
    max_severity: "high",
    finding_count: 1,
  },
  findings: [
    {
      title: "Synthetic upload handler joins a user path without a check",
      severity: "High",
      evidence_class: "code-path",
      introduced: "yes",
      asset: "store",
      location: "`src/upload.js:30`",
      attack_path:
        "a signed-in user -> names a path outside the upload folder -> overwrites a synthetic file",
      evidence:
        "the new synthetic handler joins the name it is given to the folder and writes there",
      preconditions: "uploads are on in the synthetic configuration",
      fix_direction: "resolve the path and refuse one outside the upload folder",
      concept_id: "synthetic-upload-path-join",
    },
  ],
  notes:
    "- No scanner hit was considered.\n- No ledger concept was skipped.\n- Every changed file was covered.",
};

/** The structured form of a valid Markdown fixture's report part. */
function structuredOf(name) {
  const { header, findings, notes } = valid(fixture(name)).report;
  const { other, ...head } = header;
  return {
    version: 1,
    header: head,
    findings: findings.map(({ other: _other, concept_id, ...f }) => ({
      ...f,
      concept_id: concept_id.id,
    })),
    notes,
  };
}

const MEDIUM = structuredOf("full-medium");
const CRITICAL = structuredOf("full-high-critical");

const planted = (doc, name) => ({
  ...doc,
  findings: doc.findings.map((f) => ({ ...f, evidence: `${f.evidence} ${marker(name)}` })),
});
const encode = (doc) => Buffer.from(JSON.stringify(doc));
const readDoc = (doc, mode = doc.header?.mode ?? "full") =>
  read(encode(doc), { mode, format: "structured" });

function refused(name, doc, reason, mode) {
  const bytes = encode(planted(doc, name));
  assertRefused(
    read(bytes, { mode: mode ?? doc.header.mode, format: "structured" }),
    "report",
    reason,
    bytes,
    name,
  );
}

const set = (doc, path, value) => {
  const copy = structuredClone(doc);
  const keys = path.split(".");
  const last = keys.pop();
  const at = keys.reduce((o, k) => o[k], copy);
  if (value === undefined) delete at[last];
  else at[last] = value;
  return copy;
};

test("pr-introduced in structured form gives the same report part as its Markdown", () => {
  const markdown = valid(fixture("pr-introduced")).report;
  const got = readDoc(PR_INTRODUCED);
  assert.equal(got.ok, true);
  assert.deepEqual(got.payload.report, markdown);
  assert.deepEqual(serialise(got.payload.report), serialise(markdown));
  assert.deepEqual(got.payload.report.findings[0].concept_id, {
    id: "synthetic-upload-path-join",
    provisional: true,
  });
});

test("full-medium and full-high-critical in structured form give their Markdown's report part", () => {
  for (const [name, doc] of [
    ["full-medium", MEDIUM],
    ["full-high-critical", CRITICAL],
  ]) {
    assert.deepEqual(readDoc(doc).payload.report, valid(fixture(name)).report, name);
  }
});

test("the payloads of both forms differ only in the envelope's input", () => {
  const bytes = encode(PR_INTRODUCED);
  const structured = auditPayload(
    envelopeFields(bytes, { mode: "pr", format: "structured" }),
    bytes,
  );
  const markdown = valid(fixture("pr-introduced"));
  assert.deepEqual(
    { ...structured.payload.envelope, input: null },
    { ...markdown.envelope, input: null },
  );
  assert.deepEqual(structured.payload.report, markdown.report);
});

test("row 5: a structured input whose version is missing or not 1", () => {
  for (const version of [undefined, 2, "1", 0, null]) {
    refused("pr-introduced", set(PR_INTRODUCED, "version", version), "unknown-version");
  }
});

test("row 5 comes before row 6, and bytes that are not JSON go on to row 8", () => {
  const deep = set(set(PR_INTRODUCED, "version", 2), "header.mode", "deep");
  refused("pr-introduced", deep, "unknown-version", "pr");
  const bytes = Buffer.from(`${JSON.stringify(PR_INTRODUCED).slice(0, -1)}`);
  assertRefused(read(bytes, { mode: "pr", format: "structured" }), "report", "malformed", bytes);
  const latin = Buffer.concat([
    encode(PR_INTRODUCED).subarray(0, 20),
    Buffer.from([0xff]),
    encode(PR_INTRODUCED).subarray(20),
  ]);
  assertRefused(read(latin, { mode: "pr", format: "structured" }), "report", "malformed", latin);
});

test("row 6: a deep report, with or without (Verification run)", () => {
  for (const mode of ["deep", "deep (Verification run)", "Deep"]) {
    refused("pr-introduced", set(PR_INTRODUCED, "header.mode", mode), "unsupported-mode", "pr");
  }
});

// Each case is a copy of pr-introduced with its marker planted, and the one
// change named; the error object is the one row 8 names.
const PLANTED = planted(PR_INTRODUCED, "pr-introduced");
const MALFORMED = {
  "an error object": { version: 1, error: "the audit could not run" },
  "an array": [PLANTED],
  "an unknown top-level key": set(PLANTED, "summary", "x"),
  "an unknown header key": set(PLANTED, "header.stopped", "turns"),
  "an unknown finding key": set(PLANTED, "findings.0.cvss", "9.8"),
  "a missing header key": set(PLANTED, "header.scope", undefined),
  "a missing finding key": set(PLANTED, "findings.0.asset", undefined),
  "a missing notes key": set(PLANTED, "notes", undefined),
  "a Mode outside its set": set(PLANTED, "header.mode", "quick"),
  "a Mode in another case": set(PLANTED, "header.mode", "PR"),
  "a Date in another form": set(PLANTED, "header.date", "04/12/2026"),
  "a Max severity outside its set": set(PLANTED, "header.max_severity", "severe"),
  "a Finding count given as text": set(PLANTED, "header.finding_count", "1"),
  "a fractional Finding count": set(PLANTED, "header.finding_count", 1.5),
  "a negative Finding count": set(PLANTED, "header.finding_count", -1),
  "a Severity outside its set": set(PLANTED, "findings.0.severity", "Low"),
  "an Evidence class outside its set": set(PLANTED, "findings.0.evidence_class", "hunch"),
  "an Introduced outside its set": set(PLANTED, "findings.0.introduced", "maybe"),
  "a pr finding without Introduced": set(PLANTED, "findings.0.introduced", undefined),
  "a Concept id that is not kebab-case": set(
    PR_INTRODUCED,
    "findings.0.concept_id",
    "Synthetic_Upload",
  ),
  "a Concept id in backticks": set(
    PR_INTRODUCED,
    "findings.0.concept_id",
    "`synthetic-upload-path-join`",
  ),
  "a title over two lines": set(PLANTED, "findings.0.title", "Synthetic\nupload"),
  "findings that are not a list": set(PLANTED, "findings", {}),
};

for (const [why, doc] of Object.entries(MALFORMED)) {
  test(`row 8: ${why}`, () => {
    const bytes = encode(doc);
    const got = read(bytes, { mode: "pr", format: "structured" });
    assertRefused(got, "report", "malformed", bytes, "pr-introduced");
  });
}

test("row 8: a structured key that stands for a host fact is malformed", () => {
  for (const key of ["envelope", "completion", "trusted", "head", "source"]) {
    refused("pr-introduced", set(PR_INTRODUCED, key, key === "trusted" ? true : {}), "malformed");
    refused("pr-introduced", set(PR_INTRODUCED, `header.${key}`, "completed"), "malformed");
  }
});

test("row 9: a structured report that contradicts itself or the envelope", () => {
  refused("pr-introduced", set(PR_INTRODUCED, "header.finding_count", 2), "contradictory");
  refused("pr-introduced", set(PR_INTRODUCED, "header.max_severity", "critical"), "contradictory");
  refused("full-high-critical", set(CRITICAL, "header.max_severity", "high"), "contradictory");
  refused("pr-introduced", PR_INTRODUCED, "contradictory", "full");
  refused("full-medium", set(MEDIUM, "findings.0.introduced", "no"), "contradictory");
});

test("a structured report keeps two findings with the same Concept id", () => {
  const doc = set(CRITICAL, "findings.1.concept_id", CRITICAL.findings[0].concept_id);
  const ids = readDoc(doc).payload.report.findings.map((f) => f.concept_id.id);
  assert.deepEqual(ids, [CRITICAL.findings[0].concept_id, CRITICAL.findings[0].concept_id]);
});

const json = (doc) => JSON.stringify(planted(doc, "pr-introduced"));
const refusedText = (text) => {
  const bytes = Buffer.from(text);
  const got = read(bytes, { mode: "pr", format: "structured" });
  assertRefused(got, "report", "malformed", bytes, "pr-introduced");
};

test("row 8: a key given twice, at any level, is malformed", () => {
  const text = json(PR_INTRODUCED);
  refusedText(text.replace('{"version":1,', '{"version":2,"version":1,'));
  refusedText(text.replace('"mode":"pr",', '"mode":"pr","mode":"pr",'));
  refusedText(text.replace('"asset":"store",', '"asset":"store","asset":"store",'));
  refusedText(text.replace('"asset":"store",', '"asset":"store","\\u0061sset":"store",'));
});

test("a value that holds what looks like a key is not read as one", () => {
  const notes = 'see "notes": here, {"notes":1}, and \\ "a\\"b"';
  const doc = set(PR_INTRODUCED, "notes", notes);
  const got = read(Buffer.from(JSON.stringify(doc)), { mode: "pr", format: "structured" });
  assert.equal(got.ok, true);
  assert.equal(got.payload.report.notes, notes);
});

test("row 8: a string that is not well-formed Unicode is malformed", () => {
  const text = json(PR_INTRODUCED);
  refusedText(text.replace('"asset":"store"', '"asset":"st\\ud800ore"'));
  refusedText(text.replace('"asset":"store"', '"as\\udc00set":"store"'));
});

test("a repeated key or a malformed string never hides an earlier row", () => {
  const text = json(PR_INTRODUCED);
  const result = (t) => read(Buffer.from(t), { mode: "pr", format: "structured" });
  const twice = (t) => t.replace('"asset":"store",', '"asset":"store","asset":"store",');
  const surrogate = (t) => t.replace('"asset":"store"', '"asset":"st\\ud800ore"');
  const v2 = text.replace('{"version":1,', '{"version":2,');
  const deep = text.replace('"mode":"pr"', '"mode":"deep"');
  for (const [t, part, reason] of [
    [twice(v2), "report", "unknown-version"],
    [surrogate(v2), "report", "unknown-version"],
    [twice(deep), "report", "unsupported-mode"],
    [surrogate(deep), "report", "unsupported-mode"],
  ]) {
    assertRefused(result(t), part, reason, Buffer.from(t), "pr-introduced");
  }
  // JSON.parse keeps the last of two `version` keys, so the reason follows the
  // last one: 2 is unknown-version, and 1 goes on to row 8 as a repeated key.
  const last2 = text.replace('{"version":1,', '{"version":1,"version":2,');
  assertRefused(result(last2), "report", "unknown-version", Buffer.from(last2), "pr-introduced");
  const last1 = text.replace('{"version":1,', '{"version":2,"version":1,');
  assertRefused(result(last1), "report", "malformed", Buffer.from(last1), "pr-introduced");
});

test("input nested 200,000 levels deep gives a refusal, never an exception", () => {
  const n = 200_000;
  const nest = `${"[".repeat(n)}${"]".repeat(n)}`;
  const objects = `${'{"a":'.repeat(n)}1${"}".repeat(n)}`;
  const text = json(PR_INTRODUCED);
  const result = (t) => read(Buffer.from(t), { mode: "pr", format: "structured" });
  for (const [t, reason] of [
    [text.replace('{"version":1,', `{"version":1,"x":${nest},`), "malformed"],
    [text.replace('{"version":1,', `{"version":1,"x":${objects},`), "malformed"],
    [text.replace('"notes":', `"notes":${nest},"was":`), "malformed"],
    [text.replace('"asset":"store"', `"asset":${objects}`), "malformed"],
    [text.replace('"mode":"pr"', `"mode":${nest}`), "malformed"],
    [text.replace('{"version":1,', `{"version":2,"x":${nest},`), "unknown-version"],
  ]) {
    assertRefused(result(t), "report", reason, Buffer.from(t), "pr-introduced");
  }
});
