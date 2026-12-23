// Reads the agent's Markdown report into the payload's `report` part, by the
// reading rules of docs/design/audit-payload.md. It returns a refusal reason
// rather than throwing, and never one that carries text from the report.

import {
  CONCEPT_ID,
  DATE,
  DEEP,
  EVIDENCE_CLASSES,
  INTRODUCED,
  MAX_SEVERITIES,
  MODES,
  SEVERITIES,
  conceptId,
  inSet,
  requiredFields,
} from "./audit-report.mjs";

// The Git blob id of skills/security-audit/report-format.md these rules were
// written against: a change to the format must be read here before it is trusted.
export const REPORT_FORMAT_BLOB = "1bb8522d1afb24aec1acf325aee74735c84b52e8";

const START = "## Security audit report";
const HEADER = {
  Mode: "mode",
  Scope: "scope",
  Date: "date",
  "Max severity": "max_severity",
  "Finding count": "finding_count",
};
const FIELDS = {
  Severity: "severity",
  "Evidence class": "evidence_class",
  Introduced: "introduced",
  Asset: "asset",
  Location: "location",
  "Attack path": "attack_path",
  Evidence: "evidence",
  Preconditions: "preconditions",
  "Fix direction": "fix_direction",
  "Concept id": "concept_id",
};
// `[^\n]` and not `.`, which stops at `\r`, U+2028 and U+2029: a line ends only at `\n`.
const FINDING = /^### F[0-9]+ (?:—|-) ([^\n]+)$/;
const FIELD = /^- \*\*([^*]+?):\*\*(?: ([^\n]*))?$/;
const STOPPED = "- **Stopped:**";

// A loop, not a regular expression: a long run of spaces would make a
// backtracking match take quadratic time on a report of any size.
function trimEnd(line) {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return line.slice(0, end);
}

/** Each line, after normalisation, with what it is: `blank`, `heading`, `field` or `text`. */
function mark(lines) {
  const marked = [];
  let fence = null;
  let stopped = false;
  for (const line of lines) {
    if (fence !== null) {
      const close = /^(`{3,}|~{3,})$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      marked.push({ line, kind: line === "" ? "blank" : "text" });
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(line);
    // As CommonMark has it: a backtick run with a backtick after it is inline
    // code, so a reader of the rendered page sees the lines that follow.
    if (open && !(open[1][0] === "`" && line.slice(open[1].length).includes("`"))) {
      fence = open[1];
      marked.push({ line, kind: "text" });
      continue;
    }
    stopped ||= line.startsWith(STOPPED);
    const field = FIELD.exec(line);
    if (line === "") marked.push({ line, kind: "blank" });
    else if (/^#{2,3}(?: |$)/.test(line)) marked.push({ line, kind: "heading" });
    else if (field) marked.push({ line, kind: "field", name: field[1], value: field[2] ?? "" });
    else marked.push({ line, kind: "text" });
  }
  return { marked, unclosed: fence !== null, stopped };
}

function joined(lines) {
  const kept = [...lines];
  while (kept.length && kept.at(-1) === "") kept.pop();
  return kept.join("\n");
}

function nextHeading(marked, from) {
  let at = from;
  while (at < marked.length && marked[at].kind !== "heading") at++;
  return at;
}

/**
 * The `report` part, or the reason the bytes are refused: `unsupported-mode`,
 * `truncated`, `malformed` or `contradictory` (only the contradictions this
 * reading finds; the caller compares counts, severities and the mode).
 * @param {Uint8Array} bytes
 * @returns {{ report: object } | { reason: string }}
 */
export function readMarkdownReport(bytes) {
  let utf8 = true;
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    utf8 = false;
  }
  // Decoded with replacement, so that a Deep scan's report is still refused as
  // such when another byte in it is not UTF-8.
  const text = new TextDecoder("utf-8", { ignoreBOM: true })
    .decode(bytes)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n");
  const { marked, unclosed, stopped } = mark(text.split("\n").map(trimEnd));

  const start = marked.findIndex((m) => m.kind !== "blank");
  const started = start !== -1 && marked[start].line === START;
  const headerEnd = started ? nextHeading(marked, start + 1) : marked.length;
  const headerLines = started ? marked.slice(start + 1, headerEnd) : [];
  if (headerLines.some((m) => m.kind === "field" && m.name === "Mode" && DEEP.test(m.value))) {
    return { reason: "unsupported-mode" };
  }
  if (unclosed) return { reason: "truncated" };
  if (!started) return { reason: "malformed" };
  const after = marked.slice(headerEnd);
  const opens = (m) => m.kind === "heading" && (m.line === "### Findings" || FINDING.test(m.line));
  if (!after.some(opens)) {
    return { reason: "truncated" };
  }

  const faults = new Set();
  if (!utf8) faults.add("malformed");

  const header = { other: [] };
  for (const m of headerLines) {
    if (m.kind === "blank") continue;
    if (m.kind !== "field") faults.add("malformed");
    else if (!Object.hasOwn(HEADER, m.name)) header.other.push({ name: m.name, value: m.value });
    else if (Object.hasOwn(header, HEADER[m.name])) faults.add("malformed");
    else header[HEADER[m.name]] = m.value;
  }
  const mode = inSet(MODES, header.mode ?? "");
  const max = inSet(MAX_SEVERITIES, header.max_severity ?? "");
  if (
    mode === undefined ||
    header.scope === undefined ||
    !DATE.test(header.date ?? "") ||
    max === undefined ||
    !/^[0-9]+$/.test(header.finding_count ?? "")
  ) {
    faults.add("malformed");
  } else {
    header.mode = mode;
    header.max_severity = max;
    header.finding_count = Number(header.finding_count);
  }

  // Read anywhere outside a fenced block: a completed run has no Stopped line,
  // and a full report never says whether a pull request introduced a finding.
  if (stopped) faults.add("contradictory");
  for (const m of marked) {
    if (m.kind === "field" && m.name === "Introduced" && mode === "full") {
      faults.add("contradictory");
    }
  }

  let at = headerEnd;
  let none = false;
  if (marked[at]?.line === "### Findings") {
    const end = nextHeading(marked, at + 1);
    const body = marked.slice(at + 1, end).filter((m) => m.kind !== "blank");
    none = body.length === 1 && body[0].line === "None.";
    if (!none) faults.add("malformed");
    at = end;
  }

  const findings = [];
  while (at < marked.length && FINDING.test(marked[at].line)) {
    const end = nextHeading(marked, at + 1);
    const finding = { title: FINDING.exec(marked[at].line)[1], other: [] };
    const fields = [];
    for (const m of marked.slice(at + 1, end)) {
      if (m.kind === "field") fields.push({ name: m.name, lines: [m.value] });
      else if (fields.length) fields.at(-1).lines.push(m.line);
      else if (m.kind !== "blank") faults.add("malformed");
    }
    for (const { name, lines } of fields) {
      const value = joined(lines);
      const key = FIELDS[name];
      if (!Object.hasOwn(FIELDS, name) || (key === "introduced" && mode !== "pr")) {
        if (key !== "introduced") finding.other.push({ name, value });
      } else if (Object.hasOwn(finding, key)) {
        faults.add("malformed");
      } else {
        finding[key] = value;
      }
    }
    if (requiredFields(mode).some((key) => !Object.hasOwn(finding, key))) {
      faults.add(end === marked.length ? "truncated" : "malformed");
    } else {
      finding.severity = inSet(SEVERITIES, finding.severity);
      finding.evidence_class = inSet(EVIDENCE_CLASSES, finding.evidence_class);
      const id = /^`([^\n]*)`$/.exec(finding.concept_id)?.[1] ?? finding.concept_id;
      if (mode === "pr") finding.introduced = inSet(INTRODUCED, finding.introduced);
      if (
        finding.severity === undefined ||
        finding.evidence_class === undefined ||
        (mode === "pr" && finding.introduced === undefined) ||
        !CONCEPT_ID.test(id)
      ) {
        faults.add("malformed");
      }
      finding.concept_id = conceptId(id);
    }
    findings.push(finding);
    at = end;
  }
  if (none && findings.length) faults.add("contradictory");

  let notes = null;
  if (marked[at]?.line === "### Notes") {
    const end = nextHeading(marked, at + 1);
    const lines = marked.slice(at + 1, end).map((m) => m.line);
    while (lines.length && lines[0] === "") lines.shift();
    notes = joined(lines);
    at = end;
  }
  if (at < marked.length) faults.add("malformed");

  for (const reason of ["truncated", "malformed", "contradictory"]) {
    if (faults.has(reason)) return { reason };
  }
  return { report: { header, findings, notes } };
}
