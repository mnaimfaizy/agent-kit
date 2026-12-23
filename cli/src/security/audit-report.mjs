// The words of skills/security-audit/report-format.md that both input adapters
// share, in the format's own case, and the checks that compare a report's
// header with its findings and with the envelope.

export const MODES = ["full", "pr"];
export const MAX_SEVERITIES = ["none", "medium", "high", "critical"];
export const SEVERITIES = ["Critical", "High", "Medium"];
export const EVIDENCE_CLASSES = ["dependency-advisory", "code-path", "missing-control"];
export const INTRODUCED = ["yes", "no", "unsure"];

export const CONCEPT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
export const DEEP = /^deep( \(verification run\))?$/i;

const FULL_FIELDS = [
  "severity",
  "evidence_class",
  "asset",
  "location",
  "attack_path",
  "evidence",
  "preconditions",
  "fix_direction",
  "concept_id",
];

/** The payload keys of the fields a finding must carry once in `mode`. */
export const requiredFields = (mode) =>
  mode === "pr" ? [...FULL_FIELDS, "introduced"] : FULL_FIELDS;

/** The member of `set` that `value` names, case ignored, or undefined. */
export const inSet = (set, value) => set.find((word) => word.toLowerCase() === value.toLowerCase());

// A Concept id stays as the agent wrote it until triage, so no reader may take
// it for the ledger's stable id.
export const conceptId = (id) => ({ id, provisional: true });

const RANK = { none: 0, medium: 1, high: 2, critical: 3 };

/** Whether the report's header disagrees with its findings, or its mode with the envelope's. */
export function contradicts(report, mode) {
  const { header, findings } = report;
  if (header.mode !== mode || header.finding_count !== findings.length) return true;
  const top = findings.reduce((max, f) => Math.max(max, RANK[f.severity.toLowerCase()]), 0);
  return RANK[header.max_severity] !== top;
}
