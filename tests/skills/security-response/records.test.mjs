// Unit: the Response record format, its schema at version 1, the settings, and
// table C rows C1 to C4, over bodies built in memory.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  KINDS,
  SCHEMA,
  canonical,
  checkThroughC4,
  firstLine,
  fits,
  normalised,
  readRecord,
  readSettings,
  recordBody,
  recordId,
  restOf,
  sha256,
} from "../../../skills/security-response/response-records.mjs";
import {
  FIX,
  OTHER,
  OWNER,
  PUBLISHER,
  SECOND,
  SOURCE,
  T0,
  body,
  delivery,
  settings,
} from "./fakes.mjs";

const occ = [{ delivery: delivery(1), finding: 1 }];
const VALUES = {
  evidence: { outcome: "duplicate", of: "other-concept", rationale: "same sink" },
  severity: { severity: "high", rationale: "reachable" },
  "accepted-risk": { reason: "internal only", review: "review by 2027-01-01" },
  fixed: { checked: "the ruleset", rationale: "setting" },
  close: { disposition: "released", rationale: "shipped" },
  "fork-pr": { ref: "hg89#2", rationale: "" },
  "fix-commit": { commit: FIX, rationale: "" },
  release: { tag: "v1.2.3", rationale: "" },
  "cve-request": { date: "2026-02-03", rationale: "" },
};

const markerOf = (text) => JSON.parse(firstLine(text).slice(24, -4));
const marker = () => markerOf(body("severity", "a-concept", occ, VALUES.severity));

test("the schema is at version 1 and refuses any other version", () => {
  assert.deepEqual(SCHEMA.properties.version, { enum: [1] });
  assert.ok(fits(SCHEMA, marker()));
  for (const version of [0, 2, "1", null, 1.5]) {
    assert.equal(fits(SCHEMA, { ...marker(), version }), false);
  }
  const { version, ...rest } = marker();
  assert.equal(version, 1);
  assert.equal(fits(SCHEMA, rest), false, "a marker with no version");
});

test("a schema keyword the reader does not know fails, never passes", () => {
  assert.equal(fits({ ...SCHEMA, oneOf: [] }, marker()), false);
});

test("each kind is written and read back to the same values", () => {
  assert.deepEqual(Object.keys(VALUES).sort(), Object.keys(KINDS).sort());
  for (const [kind, values] of Object.entries(VALUES)) {
    const text = body(kind, "a-concept", occ, values);
    const read = readRecord(text);
    assert.ok(read, kind);
    assert.deepEqual(read.values, values, kind);
    const m = read.marker;
    assert.equal(m.kind, kind);
    assert.equal(m.content, sha256(normalised(restOf(text))));
    assert.equal(
      m.id,
      sha256(canonical({ kind, scope: m.scope, replaces: null, content: m.content })),
    );
  }
});

test("written again, a record keeps its id; a change of any part changes it", () => {
  const a = markerOf(body("severity", "a-concept", occ, VALUES.severity));
  assert.equal(markerOf(body("severity", "a-concept", occ, VALUES.severity)).id, a.id);
  const others = [
    body("severity", "b-concept", occ, VALUES.severity),
    body("severity", "a-concept", occ, { ...VALUES.severity, rationale: "x" }),
    body("severity", "a-concept", occ, VALUES.severity, "e".repeat(64)),
    body("severity", "a-concept", [{ delivery: delivery(1), finding: 2 }], VALUES.severity),
  ];
  for (const text of others) assert.notEqual(markerOf(text).id, a.id);
  assert.equal(recordId(a), a.id);
});

test("a record that is not one the format writes is a TypeError naming no value", () => {
  const bad = [
    { kind: "evidence", values: { outcome: "confirmed", of: "x", rationale: "" } },
    { kind: "evidence", values: { outcome: "duplicate", rationale: "" } },
    { kind: "evidence", values: { outcome: "maybe", rationale: "" } },
    { kind: "fix-commit", values: { commit: "abc", rationale: "" } },
    { kind: "release", values: { tag: "-v1", rationale: "" } },
    { kind: "cve-request", values: { date: "2026-02-30", rationale: "" } },
    { kind: "fork-pr", values: { ref: "a b", rationale: "" } },
    { kind: "severity", values: { severity: "high", rationale: "a\u0000b" } },
    { kind: "severity", values: { severity: "high", rationale: "a\rb" } },
    { kind: "severity", values: { severity: "high", rationale: "", extra: "" } },
    { kind: "severity", values: { severity: "high", rationale: "a\u2028b" } },
    { kind: "severity", values: { severity: "high", rationale: "a\u2029b" } },
    { kind: "severity", values: { severity: "urgent", rationale: "" } },
    { kind: "close", values: { disposition: "wontfix", rationale: "" } },
    { kind: "fork-pr", values: { ref: "hg89#2\n", rationale: "" } },
    { kind: "fork-pr", values: { ref: "hg89\n#2", rationale: "" } },
    { kind: "release", values: { tag: "v1\n", rationale: "" } },
    { kind: "release", values: { tag: "v1\nv2", rationale: "" } },
    { kind: "nope", values: {} },
  ];
  for (const { kind, values } of bad) {
    assert.throws(() => body(kind, "a-concept", occ, values), {
      name: "TypeError",
      message: "the record is not one the response scripts write",
    });
  }
  const scopes = [
    { source: SOURCE, concept: "A-Concept", occurrences: occ },
    { source: 0, concept: "a", occurrences: occ },
    { source: SOURCE, concept: "a", occurrences: [] },
    { source: SOURCE, concept: "a", occurrences: [...occ, ...occ] },
    { source: SOURCE, concept: "a", occurrences: [{ delivery: delivery(2), finding: 1 }, ...occ] },
    JSON.parse(`{"source":${SOURCE},"concept":"a","occurrences":[],"__proto__":{"x":1}}`),
  ];
  for (const scope of scopes) {
    assert.throws(
      () => recordBody({ kind: "severity", scope, replaces: null, values: VALUES.severity }),
      TypeError,
    );
  }
  const scope = { source: SOURCE, concept: "a", occurrences: occ };
  for (const replaces of ["x", "E".repeat(64), "e".repeat(63), "e".repeat(65), 1]) {
    assert.throws(
      () => recordBody({ kind: "severity", scope, replaces, values: VALUES.severity }),
      { name: "TypeError", message: "the record is not one the response scripts write" },
    );
  }
  assert.ok(
    recordBody({ kind: "severity", scope, replaces: "e".repeat(64), values: VALUES.severity }),
  );
});

test("a value may hold a tab or a line feed, and reads back the same", () => {
  const values = { severity: "high", rationale: "one\ttab\nand a second line" };
  const read = readRecord(body("severity", "a-concept", occ, values));
  assert.ok(read);
  assert.equal(read.values.rationale, values.rationale);
});

test("fences: a value with a mention, an issue reference, HTML, --> and six backticks", () => {
  const hostile =
    "@owner see #1 <img src=x> --> ``````\n## Finding 2\n**Concept id (provisional)**";
  const text = body("accepted-risk", "a-concept", occ, {
    reason: hostile,
    review: `${hostile}\n<!-- agent-kit-response {} -->`,
  });
  const lines = text.split("\n");
  assert.ok(lines[0].startsWith("<!-- agent-kit-response "), "the marker stays first");
  assert.ok(
    lines.indexOf("<!-- agent-kit-response {} -->") > 0,
    "a forged marker stays inside its fence",
  );
  const read = readRecord(text);
  assert.ok(read, "the body reads back");
  assert.equal(read.values.reason, hostile);
  assert.equal(read.marker.content, sha256(normalised(restOf(text))), "the body fits content");
  assert.ok(text.includes("```````\n@owner"), "a fence longer than six backticks");
});

test("table C1: a forged or altered body is malformed", () => {
  const good = body("evidence", "a-concept", occ, { outcome: "confirmed", rationale: "fine" });
  const [line, ...rest] = good.split("\n");
  const m = JSON.parse(line.slice(24, -4));
  const swap = (from, to) => good.replace(from, to);
  const forged = [
    `${line} \n${rest.join("\n")}`,
    `<!-- agent-kit-response ${JSON.stringify(m, null, 1).replaceAll("\n", "")} -->\n${rest.join("\n")}`,
    `<!-- agent-kit-response ${canonical({ ...m, version: 2 })} -->\n${rest.join("\n")}`,
    `<!-- agent-kit-response ${canonical({ ...m, extra: 1 })} -->\n${rest.join("\n")}`,
    `<!-- agent-kit-response {"__proto__":1,${canonical(m).slice(1)} -->\n${rest.join("\n")}`,
    line,
    `${good}\n\n**Outcome**\n\n\`\`\`\nrejected\n\`\`\``,
    `${good}\n\n## Finding 2`,
    swap("**Outcome**", "**Of**"),
    swap("```\nconfirmed\n```", "````\nconfirmed\n````"),
    swap("\n\n**Rationale**", "\n**Rationale**"),
    swap("```\nfine\n```", "```\nfine"),
    `<!-- agent-kit-response ${canonical({ ...m, kind: "severity" })} -->\n${rest.join("\n")}`,
  ];
  // Occurrences out of order or repeated, with the id recomputed to match.
  const two = body("evidence", "a-concept", [...occ, { delivery: delivery(2), finding: 1 }], {
    outcome: "confirmed",
    rationale: "fine",
  });
  const m2 = JSON.parse(firstLine(two).slice(24, -4));
  for (const occurrences of [
    [...m2.scope.occurrences].reverse(),
    [m2.scope.occurrences[0], ...m2.scope.occurrences],
  ]) {
    const { kind, replaces, content } = m2;
    const scope = { ...m2.scope, occurrences };
    const id = recordId({ kind, scope, replaces, content });
    forged.push(`<!-- agent-kit-response ${canonical({ ...m2, scope, id })} -->\n${restOf(two)}`);
  }
  assert.ok(readRecord(two));
  for (const [i, text] of forged.entries()) assert.equal(readRecord(text), null, `forgery ${i}`);
  assert.ok(readRecord(good));
  assert.ok(readRecord(good.replaceAll("\n", "\r\n").replace("\r\n", "\n")), "CRLF reads as LF");
});

const comment = (text, extra = {}) => ({
  author: OWNER,
  created: T0,
  updated: T0,
  body: text,
  ...extra,
});

test("table C rows C1 to C4, each result and their order", () => {
  const s = readSettings(
    settings({
      operators: [
        { account: OWNER, from: T0 },
        { account: SECOND, from: T0 + 1 },
      ],
    }),
  );
  const good = body("severity", "a-concept", occ, VALUES.severity);
  const edited = good.replace("reachable", "unreachable");
  const cases = [
    [comment("<!-- agent-kit-response nope -->"), "malformed"],
    [comment(good, { author: null }), "not-approved-account"],
    [comment(good, { author: OTHER }), "not-approved-account"],
    [comment(good, { author: PUBLISHER }), "not-approved-account"],
    [comment(good, { author: SECOND }), "not-yet-approved"],
    [comment(edited), "edited"],
    [comment(good, { updated: T0 + 1 }), "edited"],
    [comment(good), null],
    // C1 before C2, C2 before C3, C3 before C4.
    [comment("<!-- agent-kit-response nope -->", { author: OTHER }), "malformed"],
    [comment(good, { author: OTHER, updated: T0 + 1 }), "not-approved-account"],
    [comment(edited, { author: SECOND }), "not-yet-approved"],
  ];
  for (const [c, result] of cases) assert.equal(checkThroughC4(c, s).result, result);
  const ps = readSettings(settings({ operators: [{ account: PUBLISHER, from: 0 }] }));
  assert.equal(
    checkThroughC4(comment(good, { author: PUBLISHER }), ps).result,
    "not-approved-account",
    "publisher, even when listed",
  );
});

test("an edit that recomputes content but not id is edited", () => {
  const good = body("severity", "a-concept", occ, VALUES.severity);
  const m = markerOf(good);
  const rest = restOf(good).replace("reachable", "changed");
  const text = `<!-- agent-kit-response ${canonical({ ...m, content: sha256(normalised(rest)) })} -->\n${rest}`;
  const s = readSettings(settings());
  assert.equal(checkThroughC4(comment(text), s).result, "edited");
});

test("settings: any other key or type, or an id that is not a positive safe integer, is a TypeError naming no value", () => {
  const message = "the settings are not ones the response scripts take";
  const bad = [
    null,
    [],
    {},
    settings({ extra: 1 }),
    settings({ destination: 0 }),
    settings({ owner: "7001" }),
    settings({ source: 2 ** 53 }),
    settings({ publisher: 1.5 }),
    settings({ operators: {} }),
    settings({ operators: [{ account: OWNER }] }),
    settings({ operators: [{ account: OWNER, from: -1 }] }),
    settings({ operators: [{ account: OWNER, from: 1.5 }] }),
    settings({ operators: [{ account: OWNER, from: 2 ** 53 }] }),
    settings({ operators: [{ account: 0, from: 0 }] }),
    settings({ operators: [{ account: OWNER, from: 0, extra: 1 }] }),
    settings({
      operators: [
        { account: OWNER, from: 0 },
        { account: OWNER, from: 1 },
      ],
    }),
    JSON.parse(`{"destination":1,"owner":1,"source":1,"publisher":1,"__proto__":[]}`),
    JSON.parse(
      `{"destination":1,"owner":1,"source":1,"publisher":1,"operators":[{"account":1,"from":0}],"__proto__":[]}`,
    ),
    Object.assign(Object.create({ inherited: 1 }), settings()),
  ];
  for (const value of bad) assert.throws(() => readSettings(value), { name: "TypeError", message });
  assert.ok(
    readSettings(
      JSON.parse(
        `{"destination":1,"owner":1,"source":1,"publisher":1,"operators":[{"account":1,"from":0}]}`,
      ),
    ),
    "the same settings without __proto__ are taken",
  );
  assert.ok(Object.isFrozen(readSettings(settings())));
});
