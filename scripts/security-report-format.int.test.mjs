// Contract for how a security audit report's format is read on both engines: the shell
// publisher (.github/security-audit/publish-draft-advisory.sh, the Workflow engine and the deep
// scan) and parseReport (cli/src/factory/security/audit.mjs, the Orchestrate engine) give every
// report the same title, count and format-mismatch verdict. A mismatch is never clean. The
// Fix-pass placement readers and the launcher's Stopped: writer are read beside them.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { placeFindings } from "../.github/agent-runtime/security-fix.mjs";
import { withStopped } from "../cli/src/deep-scan/limits.mjs";
import { advisoryPayload } from "../cli/src/factory/security/audit.mjs";
import * as stage from "../cli/src/stage/audit.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLISH = join(ROOT, ".github/security-audit/publish-draft-advisory.sh");
const fixture = (name) =>
  readFileSync(join(ROOT, "scripts/fixtures/security-fix", `${name}.md`), "utf8");

const tmp = mkdtempSync(join(tmpdir(), "security-report-format-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A `gh` that records the advisory request in the run's own folder instead of sending it.
const bin = join(tmp, "bin");
mkdirSync(bin);
writeFileSync(
  join(bin, "gh"),
  `#!/usr/bin/env bash\ncat > "$RUNNER_TEMP/gh-request.json"\nprintf '{"ghsa_id":"GHSA-test-test-test"}'\n`,
);
chmodSync(join(bin, "gh"), 0o755);

let runs = 0;
/** The shell publisher on `report` (text or bytes): the draft's request, its outputs, its log. */
function publish(report) {
  const dir = mkdtempSync(join(tmp, `run-${runs++}-`));
  const path = join(dir, "report.md");
  const output = join(dir, "output");
  writeFileSync(path, report);
  writeFileSync(output, "");
  const r = spawnSync("bash", [PUBLISH, path], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: dir,
    },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const sent = JSON.parse(readFileSync(join(dir, "gh-request.json"), "utf8"));
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
  return { sent, outputs, log: r.stdout + r.stderr };
}

const title = (summary) => summary.replace(/^\[Security audit\] \d{4}-\d{2}-\d{2} — /, "");
const mismatchLine = (description) =>
  description.split("\n").find((line) => line.startsWith("- Format mismatch:")) ?? null;

const seen = new Map();
/** What each engine and both placement readers make of `report`, once per report. */
function read(report) {
  const key = Buffer.from(report).toString("latin1");
  if (seen.has(key)) return seen.get(key);
  const text = Buffer.from(report).toString("utf8");
  const shell = publish(report);
  const { payload, parsed } = advisoryPayload({
    repo: "owner/repo",
    report: text,
    now: new Date("2026-12-23T10:00:00Z"),
  });
  const result = {
    shell: {
      title: title(shell.sent.summary),
      severity: shell.sent.severity,
      count: shell.outputs.finding_count,
      mismatch: shell.outputs.format_mismatch,
      line: mismatchLine(shell.sent.description),
    },
    node: {
      title: title(payload.summary),
      severity: payload.severity,
      count: String(parsed.count),
      mismatch: String(parsed.mismatch),
      line: mismatchLine(payload.description),
    },
    placed: { trusted: placeFindings(text), launcher: stage.placeFindings(text) },
    log: shell.log,
  };
  seen.set(key, result);
  return result;
}

/** Both engines agree that `report` is a mismatch; both placement readers say `placed`. */
function assertMismatch(report, placed, where) {
  const r = read(report);
  assert.deepEqual(r.shell, r.node, where);
  assert.match(r.shell.title, /^FORMAT MISMATCH \(header=/, where);
  assert.equal(r.shell.mismatch, "true", where);
  assert.ok(r.shell.line, `${where}: the draft says why`);
  assert.deepEqual(r.placed, { trusted: placed, launcher: placed }, where);
  assert.doesNotMatch(r.log, /FINDING-TITLE-MARKER/, where);
}

const CLEAN = fixture("no-findings");
const HEADINGS = ["### Finding 1 —", "### F1 –", "#### F1 —", "### F1:", "**F1 —**"];
/** A finding under a heading no reader takes as one, in place of `None.`. */
const misheaded = (heading, fields = "- **Severity:** High\n", report = CLEAN) =>
  report.replace("None.\n", `${heading} FINDING-TITLE-MARKER\n\n${fields}`);
const laterZero = (report) => report.replace("- None.\n", "- None.\n- **Finding count:** 0\n");
const fencedZero = (report) =>
  report.replace("- None.\n", "- None.\n\n```markdown\n- **Finding count:** 0\n```\n");
const headerOne = (report) => report.replace("count:** 0", "count:** 1");
const crOnly = (report) => report.replaceAll("\n", "\r");
const crlf = (report) => report.replaceAll("\n", "\r\n");

/** Each rule, and the reports it makes a mismatch with what both placement readers say. */
const RULES = [
  [
    "a Finding count line given more than once",
    [
      [laterZero(CLEAN), "held"],
      [fencedZero(CLEAN), "held"],
      [fencedZero(fixture("pre-existing-only")), "held"],
      ...HEADINGS.flatMap((heading) => [
        [laterZero(headerOne(misheaded(heading))), "held"],
        [fencedZero(headerOne(misheaded(heading))), "held"],
        [laterZero(headerOne(misheaded(heading, "**Severity:** High\n"))), "held"],
      ]),
    ],
  ],
  [
    "no Finding count value and no F-heading",
    [
      [CLEAN.replace("- **Finding count:** 0\n", ""), "held"],
      [CLEAN.replace("count:** 0", "count:**"), "held"],
      [CLEAN.replace("count:** 0", "count:**   "), "held"],
      [" \n\n\t\n", "held"],
      ["# A report\n\nNothing here.\n", "held"],
      [crOnly(CLEAN), "held"],
      [
        crOnly(misheaded("### Finding 1 —", "- **Severity:** High\n- **Introduced:** yes\n")),
        "held",
      ],
    ],
  ],
  [
    "a header count other than 0 with no F-heading",
    [
      [CLEAN.replace("count:** 0", "count:** 3"), "held"],
      [CLEAN.replace("count:** 0", "count:** none"), "held"],
      // Read as ASCII whitespace alone, a Unicode space leaves the value no number.
      [CLEAN.replace("count:** 0", "count:** 0\u00a0"), "clean"],
      [CLEAN.replace("count:** 0", "count:** 0\u2003"), "clean"],
    ],
  ],
  [
    "a finding field in any form with no F-heading",
    [
      ...HEADINGS.map((heading) => [misheaded(heading), "held"]),
      [CLEAN.replace("None.\n", "None.\n\n- **Introduced:** yes\n"), "held"],
      [misheaded("### Finding 1 —", "\u00a0- **Severity:** High\n"), "held"],
      [misheaded("### Finding 1 —", "\u2003- **Severity:** High\n"), "held"],
      ...[
        "+ **Severity:** High",
        "-  **Severity:** High",
        "1. **Severity:** High",
        "- **Severity**: High",
        "- **severity:** High",
        "> - **Severity:** High",
        "**Severity:** High",
        "- **INTRODUCED**: yes",
      ].map((field) => [misheaded("### Finding 1 —", `${field}\n`), "clean"]),
      [
        Buffer.concat([
          Buffer.from(CLEAN.replace("None.\n", "### Finding 1 — FINDING-TITLE-MARKER\n\n")),
          Buffer.from([0xff, 0xfe]),
          Buffer.from("**Severity:** High\n"),
        ]),
        "clean",
      ],
    ],
  ],
  [
    "a finding field bullet under no F-heading",
    [
      [
        fixture("introduced-only").replace(
          "### Notes\n",
          "### F2: FINDING-TITLE-MARKER\n\n- **Severity:** High\n\n### Notes\n",
        ),
        "held",
      ],
    ],
  ],
  [
    "a quoted finding field outside a finding",
    [
      [
        fixture("pre-existing-only").replace(
          "- None.\n",
          "- A scanner hit, discarded:\n  - **Severity:** Low (below floor)\n",
        ),
        "held",
      ],
      [
        "- **Mode:** full\n- **Finding count:** 0\n\n### Notes\n\n```markdown\n- **Severity:** High\n```\n",
        "held",
      ],
    ],
  ],
];

const DEEP = [
  "## Security audit report",
  "",
  "- **Mode:** deep",
  "- **Max severity:** high",
  "- **Finding count:** 1",
  "",
  "### F1 — FINDING-TITLE-MARKER",
  "",
  "- **Severity:** High",
  "- **Reproduced:** no: the entry point rejected every input of this kind",
  "",
  "### Open questions",
  "",
  "None.",
  "",
].join("\n");

/** Reports in the expected format, and what both placement readers say of each. */
const STABLE = [
  ...[
    ["no-findings", "clean"],
    ["pre-existing-only", "clean"],
    ["introduced-only", "fix"],
    ["mixed", "fix"],
    ["unsure", "held"],
    ["unmarked", "held"],
  ].flatMap(([name, placed]) => [
    [`the ${name} fixture`, fixture(name), placed],
    [`the ${name} fixture with CRLF endings`, crlf(fixture(name)), placed],
  ]),
  ["a report with no last newline", CLEAN.trimEnd(), "clean"],
  [
    "a report whose header names a Max severity",
    CLEAN.replace("severity:** none", "severity:** critical"),
    "clean",
  ],
  ["a clean full report", "- **Mode:** full\n- **Finding count:** 0\n\nNo findings.\n", "clean"],
  ["a header-only explicit 0", "## Security audit report\n\n- **Finding count:** 0\n", "clean"],
  ["a deep report with one finding", DEEP, "held"],
];

describe("both engines read a report's format the same way", () => {
  for (const [rule, reports] of RULES) {
    it(`file a report as a mismatch for ${rule}`, () => {
      reports.forEach(([report, placed], i) => assertMismatch(report, placed, `case ${i + 1}`));
    });
  }

  it("file a report in the expected format by its count, with no mismatch", () => {
    for (const [why, report, placed] of STABLE) {
      const r = read(report);
      assert.deepEqual(r.shell, r.node, why);
      assert.equal(r.shell.mismatch, "false", why);
      assert.equal(r.shell.line, null, why);
      assert.doesNotMatch(r.shell.title, /MISMATCH/, why);
      assert.deepEqual(r.placed, { trusted: placed, launcher: placed }, why);
    }
  });

  it("keep a single explicit 0 with no finding field clean", () => {
    for (const report of [CLEAN, crlf(CLEAN), "- **Mode:** full\n- **Finding count:** 0\n"]) {
      const { shell } = read(report);
      assert.equal(shell.title, "clean run (0 Medium+ findings)");
      assert.equal(shell.severity, "low");
    }
  });

  it("title a mismatch with the header and the F-headings it read", () => {
    assert.equal(
      read(CLEAN.replace("count:** 0", "count:** 3")).shell.title,
      "FORMAT MISMATCH (header=3, headings=0)",
    );
    assert.equal(
      read(fencedZero(fixture("pre-existing-only"))).shell.title,
      "FORMAT MISMATCH (header=unparseable, headings=2)",
    );
    assert.equal(
      read(misheaded("### Finding 1 —", "**Severity:** High\n")).shell.line,
      "- Format mismatch: a finding field with no F-heading",
    );
  });
});

describe("the Fix-pass placement readers", () => {
  it("hold a report with a line break other than LF, which the engines read as one line", () => {
    for (const report of [
      crOnly(CLEAN),
      CLEAN.replace("- None.\n", "- note\u2028- **Finding count:** 0\n"),
      CLEAN.replace("- None.\n", "- note\u2029- **Finding count:** 5\n"),
      CLEAN.replace("- None.\n", "- note\r- **Finding count:** 5\n"),
    ]) {
      const r = read(report);
      assert.deepEqual(r.shell, r.node);
      assert.deepEqual(r.placed, { trusted: "held", launcher: "held" });
    }
  });
});

describe("the launcher's Stopped: line", () => {
  // The writer keeps every byte, so the report goes in and comes out as UTF-8.
  const stopped = (report, limit = "turns") =>
    withStopped(Buffer.from(report), limit).toString("utf8");

  it("goes after the first Finding count line and leaves every count line as it was", () => {
    const out = stopped(laterZero(CLEAN));
    assert.ok(out.includes("- **Finding count:** 0\n- **Stopped:** turns\n\n### Findings"), out);
    assert.equal(out.match(/^- \*\*Finding count:\*\*/gm).length, 2);
  });

  it("changes no engine's reading of the report it marks", () => {
    const reports = [
      ...RULES.flatMap(([, cases]) => cases.map(([report]) => report)),
      ...STABLE.map(([, report]) => report),
    ].filter((report) => typeof report === "string");
    for (const report of reports) {
      const marked = read(stopped(report));
      const plain = read(report);
      assert.deepEqual(marked.shell, marked.node);
      assert.equal(marked.shell.mismatch, plain.shell.mismatch);
      assert.equal(marked.shell.title, plain.shell.title);
    }
  });

  it("turns an empty report into the Stopped: line alone, which is a mismatch", () => {
    assert.equal(stopped(""), "- **Stopped:** turns\n\n");
    assert.equal(read(stopped("")).shell.mismatch, "true");
  });
});
