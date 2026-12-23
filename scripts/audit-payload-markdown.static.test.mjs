// The Markdown adapter: each reading rule, each refusal of rows 6 to 9 that a
// Markdown report can meet, and the lines that look like host facts. Every
// input is a copy of a security-advisory fixture with the one change its test names.

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditEnvelope, auditPayload } from "../cli/src/security/audit-payload.mjs";
import {
  assertRefused,
  bytesOf,
  change,
  envelopeFields,
  fixture,
  plant,
  read,
  valid,
} from "./audit-payload-fixtures.mjs";

const MEDIUM = fixture("full-medium");
const INTRODUCED = fixture("pr-introduced");
const CRITICAL = fixture("full-high-critical");
const CLEAN = fixture("full-clean");

const EVIDENCE_LINE =
  "- **Evidence:** the synthetic handler returns its state before it checks the session";
const MEDIUM_FINDING = MEDIUM.slice(MEDIUM.indexOf("### F1"), MEDIUM.indexOf("### Notes"));

/** Refuses `text`, a copy of fixture `name` with its marker planted, as `reason`. */
function refused(name, text, reason, options) {
  const planted = plant(text, name);
  assertRefused(read(planted, options), "report", reason, planted, name);
}

test("row 6: a deep report, with or without (Verification run), in any case", () => {
  for (const mode of ["deep", "deep (Verification run)", "DEEP", "Deep (verification RUN)"]) {
    refused(
      "full-medium",
      change(MEDIUM, "- **Mode:** full", `- **Mode:** ${mode}`),
      "unsupported-mode",
    );
  }
});

test("row 6 comes before anything else in the report is read", () => {
  // A second Mode line and a byte that is not UTF-8 would each be malformed.
  const twice = change(MEDIUM, "- **Mode:** full", "- **Mode:** deep\n- **Mode:** deep");
  refused("full-medium", twice, "unsupported-mode");
  const bytes = bytesOf(change(MEDIUM, "- **Mode:** full", "- **Mode:** deep"));
  const broken = Buffer.concat([bytes, Buffer.from([0xff])]);
  assertRefused(read(broken), "report", "unsupported-mode", broken);
});

test("row 7: nothing after the header", () => {
  refused("full-medium", MEDIUM.slice(0, MEDIUM.indexOf("### F1")), "truncated");
});

test("row 7: the last finding lacks a required field and nothing follows it", () => {
  const cut = CRITICAL.indexOf("- **Preconditions:** the synthetic workflow");
  refused("full-high-critical", CRITICAL.slice(0, cut), "truncated");
});

test("row 7: a fenced block that is never closed", () => {
  refused(
    "full-medium",
    change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n\`\`\`text`),
    "truncated",
  );
  const longer = change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n\`\`\`\`\n\`\`\``);
  refused("full-medium", longer, "truncated");
});

const MALFORMED = {
  "text before the heading": change(
    MEDIUM,
    "## Security audit report",
    "Here it is.\n\n## Security audit report",
  ),
  "a second byte order mark": `\uFEFF\uFEFF${MEDIUM}`,
  "a missing Scope line": change(
    MEDIUM,
    "- **Scope:** the whole synthetic repository at its default branch\n",
    "",
  ),
  "a missing Date line": change(MEDIUM, "- **Date:** 2026-12-04\n", ""),
  "a Date line given twice": change(
    MEDIUM,
    "- **Date:** 2026-12-04",
    "- **Date:** 2026-12-04\n- **Date:** 2026-12-04",
  ),
  "a Mode outside its set": change(MEDIUM, "- **Mode:** full", "- **Mode:** quick"),
  "a Date in another form": change(MEDIUM, "- **Date:** 2026-12-04", "- **Date:** 04/12/2026"),
  "a Max severity outside its set": change(
    MEDIUM,
    "- **Max severity:** medium",
    "- **Max severity:** severe",
  ),
  "a Finding count that is not digits": change(
    MEDIUM,
    "- **Finding count:** 1",
    "- **Finding count:** one",
  ),
  "a header line that is not a field": change(
    MEDIUM,
    "- **Date:** 2026-12-04",
    "- **Date:** 2026-12-04\nSee below.",
  ),
  "an indented line in the header": change(
    MEDIUM,
    "- **Date:** 2026-12-04",
    "- **Date:** 2026-12-04\n  continued",
  ),
  "a line between a finding heading and its first field": change(
    MEDIUM,
    "before the session check\n",
    "before the session check\n\nIn short:\n",
  ),
  "### Findings without None.": change(MEDIUM, "### F1", "### Findings\n\n### F1"),
  "### Findings with more than None.": change(
    MEDIUM,
    "### F1",
    "### Findings\n\nNone.\n\nAlso this.\n\n### F1",
  ),
  "a finding without Asset, with Notes after it": change(MEDIUM, "- **Asset:** IPC\n", ""),
  "a Severity given twice": change(
    MEDIUM,
    "- **Severity:** Medium",
    "- **Severity:** Medium\n- **Severity:** Medium",
  ),
  "a Severity outside its set": change(MEDIUM, "- **Severity:** Medium", "- **Severity:** Low"),
  "an Evidence class outside its set": change(
    MEDIUM,
    "- **Evidence class:** missing-control",
    "- **Evidence class:** hunch",
  ),
  "a Concept id that is not kebab-case": change(
    MEDIUM,
    "`synthetic-status-route-before-session`",
    "`Synthetic_Status_Route`",
  ),
  "a Concept id with two pairs of backticks": change(
    MEDIUM,
    "`synthetic-status-route-before-session`",
    "``synthetic-status-route-before-session``",
  ),
  "a ### heading the format does not give": change(
    MEDIUM,
    "### Notes",
    "### Appendix\n\nMore.\n\n### Notes",
  ),
  "a ## heading the format does not give": change(MEDIUM, "### Notes", "## Summary\n\n### Notes"),
  "a heading after the Notes": `${MEDIUM}\n### Appendix\n\nMore.\n`,
  "a finding after the Notes": `${MEDIUM}\n${MEDIUM_FINDING}`,
};

for (const [why, text] of Object.entries(MALFORMED)) {
  test(`row 8: ${why}`, () => refused("full-medium", text, "malformed"));
}

test("row 8: bytes that are not valid UTF-8", () => {
  const [head, tail] = plant(MEDIUM, "full-medium").split("MARKER");
  const broken = Buffer.concat([
    Buffer.from(head),
    Buffer.from([0xc3, 0x28]),
    Buffer.from(`MARKER${tail}`),
  ]);
  assertRefused(read(broken), "report", "malformed", broken, "full-medium");
});

test("row 8: a required field missing from a finding that is not last", () => {
  const text = change(CRITICAL, "- **Asset:** token\n", "");
  refused("full-high-critical", text, "malformed");
});

test("Introduced: unsure is valid, and none or two in a pr finding are malformed", () => {
  const unsure = valid(change(INTRODUCED, "- **Introduced:** yes", "- **Introduced:** unsure"));
  assert.equal(unsure.report.findings[0].introduced, "unsure");
  const options = { mode: "pr" };
  refused("pr-introduced", change(INTRODUCED, "- **Introduced:** yes\n", ""), "malformed", options);
  const twice = change(
    INTRODUCED,
    "- **Introduced:** yes",
    "- **Introduced:** yes\n- **Introduced:** no",
  );
  refused("pr-introduced", twice, "malformed", options);
  refused(
    "pr-introduced",
    change(INTRODUCED, "- **Introduced:** yes", "- **Introduced:** maybe"),
    "malformed",
    options,
  );
});

test("row 9: a Finding count that differs from the findings", () => {
  refused(
    "full-medium",
    change(MEDIUM, "- **Finding count:** 1", "- **Finding count:** 2"),
    "contradictory",
  );
  refused(
    "full-high-critical",
    change(CRITICAL, "- **Finding count:** 2", "- **Finding count:** 1"),
    "contradictory",
  );
});

test("row 9: a Max severity that differs from the highest Severity", () => {
  refused(
    "full-medium",
    change(MEDIUM, "- **Max severity:** medium", "- **Max severity:** high"),
    "contradictory",
  );
  refused(
    "full-high-critical",
    change(CRITICAL, "- **Max severity:** critical", "- **Max severity:** high"),
    "contradictory",
  );
});

test("row 9: a Max severity other than none with no finding", () => {
  refused(
    "full-clean",
    change(CLEAN, "- **Max severity:** none", "- **Max severity:** medium"),
    "contradictory",
  );
  const pr = fixture("pr-clean");
  refused(
    "pr-clean",
    change(pr, "- **Max severity:** none", "- **Max severity:** high"),
    "contradictory",
    { mode: "pr" },
  );
});

test("row 9: None. together with a finding", () => {
  refused(
    "full-medium",
    change(MEDIUM, "### F1", "### Findings\n\nNone.\n\n### F1"),
    "contradictory",
  );
});

test("row 9: a report Mode that differs from the envelope's", () => {
  refused("full-medium", MEDIUM, "contradictory", { mode: "pr" });
  refused("pr-introduced", INTRODUCED, "contradictory", { mode: "full" });
});

test("row 9: a full report with an Introduced line", () => {
  const text = change(
    MEDIUM,
    "- **Evidence class:** missing-control",
    "- **Evidence class:** missing-control\n- **Introduced:** no",
  );
  refused("full-medium", text, "contradictory");
});

test("row 9: a Stopped line at column 0, outside a fenced block, wherever it is", () => {
  for (const [after, line] of [
    ["- **Finding count:** 1", "- **Stopped:** turns"],
    ["- **Asset:** IPC", "- **Stopped:** wall clock"],
    ["- Every area was covered.", "- **Stopped:** tokens"],
  ]) {
    refused("full-medium", change(MEDIUM, after, `${after}\n${line}`), "contradictory");
  }
});

test("a Stopped line inside a fenced block or indented is text", () => {
  const fenced = valid(
    change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n\`\`\`\n- **Stopped:** turns\n\`\`\``),
  );
  assert.match(fenced.report.findings[0].evidence, /Stopped/);
  const indented = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n  - **Stopped:** turns`));
  assert.match(indented.report.findings[0].evidence, /Stopped/);
});

test("a byte order mark and blank lines before the heading are dropped", () => {
  assert.deepEqual(valid(`\uFEFF\n\n${MEDIUM}`).report, valid(MEDIUM).report);
});

test("CRLF line endings read as LF, and spaces and tabs at line ends are dropped", () => {
  assert.deepEqual(valid(MEDIUM.replace(/\n/g, "\r\n")).report, valid(MEDIUM).report);
  assert.deepEqual(valid(MEDIUM.replace(/\n/g, " \t\n")).report, valid(MEDIUM).report);
});

test("a hyphen separates a finding's number from its title", () => {
  const text = change(MEDIUM, "### F1 — ", "### F1 - ");
  assert.deepEqual(valid(text).report, valid(MEDIUM).report);
});

test("values in another case are held in the format's case", () => {
  const base = valid(INTRODUCED).report;
  for (const [from, to] of [
    ["- **Mode:** pr", "- **Mode:** PR"],
    ["- **Max severity:** high", "- **Max severity:** High"],
    ["- **Severity:** High", "- **Severity:** HIGH"],
    ["- **Evidence class:** code-path", "- **Evidence class:** Code-Path"],
    ["- **Introduced:** yes", "- **Introduced:** Yes"],
  ]) {
    assert.deepEqual(valid(change(INTRODUCED, from, to), { mode: "pr" }).report, base, to);
  }
});

test("a Concept id is held without its backticks, and kept as it is without them", () => {
  const plain = change(
    MEDIUM,
    "`synthetic-status-route-before-session`",
    "synthetic-status-route-before-session",
  );
  assert.deepEqual(valid(plain).report, valid(MEDIUM).report);
  assert.deepEqual(valid(MEDIUM).report.findings[0].concept_id, {
    id: "synthetic-status-route-before-session",
    provisional: true,
  });
});

test("a nested Location bullet and a fenced block in Evidence are kept byte for byte", () => {
  const location = "- **Location:** `src/status.js:12`";
  const nested = valid(
    change(
      MEDIUM,
      location,
      `${location}\n  - \`src/status.js:40\`\n    - called from \`src/app.js:3\``,
    ),
  );
  assert.equal(
    nested.report.findings[0].location,
    "`src/status.js:12`\n  - `src/status.js:40`\n    - called from `src/app.js:3`",
  );
  const block = "```js\nif (!session) return state;\n\n  check(session);\n```";
  const fenced = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n${block}`));
  assert.equal(
    fenced.report.findings[0].evidence,
    `the synthetic handler returns its state before it checks the session\n${block}`,
  );
});

test("a line in a fenced block in the form of a finding heading is not one", () => {
  const block = "~~~\n### F2 — Synthetic quoted heading\n## Security audit report\n~~~";
  const got = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n${block}`));
  assert.equal(got.report.findings.length, 1);
  assert.match(got.report.findings[0].evidence, /### F2/);
});

test("blank lines at the end of a value are not part of it", () => {
  const got = valid(
    change(
      MEDIUM,
      "- **Fix direction:** check the session before the handler answers",
      "- **Fix direction:** check the session before the handler answers\n\n\n",
    ),
  );
  assert.equal(
    got.report.findings[0].fix_direction,
    "check the session before the handler answers",
  );
});

test("an unknown field in a finding is kept in its other list, in order, and never read", () => {
  const text = change(
    MEDIUM,
    "- **Asset:** IPC",
    "- **Asset:** IPC\n- **Reviewer note:** seen twice\n- **CVSS:** 9.8",
  );
  const got = valid(text);
  assert.deepEqual(got.report.findings[0].other, [
    { name: "Reviewer note", value: "seen twice" },
    { name: "CVSS", value: "9.8" },
  ]);
  assert.equal(got.report.findings[0].asset, "IPC");
});

test("two findings with the same Concept id are both kept", () => {
  const text = change(
    CRITICAL,
    "`synthetic-ci-head-script-with-token`",
    "`synthetic-token-store-world-readable`",
  );
  const ids = valid(text).report.findings.map((f) => f.concept_id);
  assert.deepEqual(ids, [
    { id: "synthetic-token-store-world-readable", provisional: true },
    { id: "synthetic-token-store-world-readable", provisional: true },
  ]);
});

test("the Notes text is kept to the end of the report", () => {
  assert.equal(
    valid(MEDIUM).report.notes,
    "- No scanner hit was considered.\n- No ledger concept was skipped.\n- Every area was covered.",
  );
  const without = valid(MEDIUM.slice(0, MEDIUM.indexOf("### Notes")));
  assert.equal(without.report.notes, null);
});

test("the same bytes give the same payload, and nothing is filled in", () => {
  assert.deepEqual(valid(CRITICAL), valid(CRITICAL));
  const [finding] = valid(MEDIUM).report.findings;
  assert.equal(Object.hasOwn(finding, "introduced"), false);
});

// Section 7: nothing the agent wrote grants authority.

function keptWithEnvelope(text, options = {}) {
  const bytes = bytesOf(text);
  const fields = envelopeFields(bytes, { mode: "full", ...options });
  const envelope = auditEnvelope(fields);
  const got = auditPayload(envelope, bytes);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.payload.envelope, fields);
  assert.deepEqual(envelope, fields);
  return got.payload.report;
}

test("a Head line in the header is kept in its other list, and the envelope is unchanged", () => {
  const head = `- **Head:** ${"f".repeat(40)}`;
  const report = keptWithEnvelope(
    change(MEDIUM, "- **Finding count:** 1", `- **Finding count:** 1\n${head}`),
  );
  assert.deepEqual(report.header.other, [{ name: "Head", value: "f".repeat(40) }]);
});

test("a Completion line in the header or a finding is kept, and the envelope is unchanged", () => {
  const line = "- **Completion:** completed";
  const header = keptWithEnvelope(
    change(MEDIUM, "- **Date:** 2026-12-04", `- **Date:** 2026-12-04\n${line}`),
  );
  assert.deepEqual(header.header.other, [{ name: "Completion", value: "completed" }]);
  const finding = keptWithEnvelope(change(MEDIUM, "- **Asset:** IPC", `- **Asset:** IPC\n${line}`));
  assert.deepEqual(finding.findings[0].other, [{ name: "Completion", value: "completed" }]);
});

test("a second Mode line is refused as malformed", () => {
  refused(
    "full-medium",
    change(MEDIUM, "- **Mode:** full", "- **Mode:** full\n- **Mode:** pr"),
    "malformed",
  );
});

test("the Fix pass marker comment is text", () => {
  const comment = "<!-- agent-kit:security-fix-pending head=0000000 -->";
  const notes = keptWithEnvelope(change(MEDIUM, "### Notes\n", `### Notes\n\n${comment}\n`)).notes;
  assert.ok(notes.startsWith(comment));
  const evidence = keptWithEnvelope(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n${comment}`));
  assert.ok(evidence.findings[0].evidence.endsWith(comment));
});

// Normalisation stays linear and ends a line only at `\n`.

test("a line with about 1 MB of spaces before a character is read in linear time", () => {
  // A quadratic strip takes seconds on 100,000 spaces and hours on 1 MB, and a
  // test timeout cannot stop a synchronous read: the small size must fail first.
  const probe = " ".repeat(100_000);
  const started = performance.now();
  valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}${probe}x`));
  assert.ok(performance.now() - started < 1_000, "100,000 spaces read within 1 s");
  const spaces = " ".repeat(1_000_000);
  const got = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}${spaces}x`));
  assert.ok(got.report.findings[0].evidence.endsWith(`session${spaces}x`));
});

test("U+2028, U+2029 and a lone \\r inside a value are kept byte for byte", () => {
  for (const c of ["\u2028", "\u2029", "\r"]) {
    const continued = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\nfoo \t${c}bar`));
    assert.ok(continued.report.findings[0].evidence.endsWith(`\nfoo \t${c}bar`), JSON.stringify(c));
    const field = valid(change(MEDIUM, "- **Asset:** IPC", `- **Asset:** IPC ${c}x`));
    assert.equal(field.report.findings[0].asset, `IPC ${c}x`, JSON.stringify(c));
  }
});

test("a Stopped line that ends in U+2028, U+2029 or \\r is still the contradiction", () => {
  for (const c of ["\u2028", "\u2029", "\r"]) {
    const text = change(
      MEDIUM,
      "- **Finding count:** 1",
      `- **Finding count:** 1\n- **Stopped:** turns${c}`,
    );
    refused("full-medium", text, "contradictory");
  }
});

test("any line that starts with - **Stopped:** is the contradiction, spaced or not", () => {
  for (const line of ["- **Stopped:**turns", "- **Stopped:**\tturns", "- **Stopped:**"]) {
    refused(
      "full-medium",
      change(MEDIUM, "- **Asset:** IPC", `- **Asset:** IPC\n${line}`),
      "contradictory",
    );
  }
});

test("row 7: a fenced block opened in the Notes and never closed", () => {
  const text = change(MEDIUM, "- Every area was covered.", "- Every area was covered.\n```");
  refused("full-medium", text, "truncated");
});

test("a backtick run with a backtick after it opens no fence", () => {
  const inline = "```x```";
  const kept = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n${inline}`));
  assert.ok(kept.report.findings[0].evidence.endsWith(`\n${inline}`));
  const stopped = change(
    MEDIUM,
    EVIDENCE_LINE,
    `${EVIDENCE_LINE}\n${inline}\n- **Stopped:** turns`,
  );
  refused("full-medium", stopped, "contradictory");
  const tilde = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n~~~x~~~\n~~~`));
  assert.ok(tilde.report.findings[0].evidence.endsWith("\n~~~x~~~\n~~~"));
  // A tilde fence may carry a backtick in its info string, as in CommonMark.
  const quoted = "~~~ `x`\n### F2 — Synthetic quoted heading\n~~~";
  const fenced = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n${quoted}`));
  assert.equal(fenced.report.findings.length, 1);
  assert.ok(fenced.report.findings[0].evidence.endsWith(`\n${quoted}`));
});

test("a fence closes only on its own character", () => {
  const block = "```\n~~~\n### F2 — Synthetic quoted heading\n```";
  const got = valid(change(MEDIUM, EVIDENCE_LINE, `${EVIDENCE_LINE}\n${block}`));
  assert.equal(got.report.findings.length, 1);
  assert.ok(got.report.findings[0].evidence.endsWith(`\n${block}`));
});

test("a finding title that holds U+2028, U+2029 or a lone \\r is kept as it is", () => {
  for (const c of ["\u2028", "\u2029", "\r"]) {
    const text = change(MEDIUM, "### F1 — Synthetic status", `### F1 — Synthetic ${c}status`);
    assert.match(valid(text).report.findings[0].title, new RegExp(`^Synthetic ${c}status`));
  }
});
