// The "Revision evidence" subsection of a pull request's Evidence section: what
// the kit recorded, for which revisions, where it is kept and whether the
// head has moved since. Text a command printed is the agent's, so the caller
// passes the renderer that quotes it inertly; the kit writes everything else.
// Contract suite: scripts/evidence-render.static.test.mjs.

import { compareObservations } from "./compare.mjs";
import { evidenceFreshness } from "./freshness.mjs";
import { isStill } from "./record.mjs";

const EVIDENCE_KIND_LABEL = {
  "cli-output": "CLI output",
  "web-still": "Web still",
  "mobile-still": "Mobile still",
};
const EVIDENCE_ACCESS_LABEL = {
  "this-machine": "only this machine",
  repository: "people with access to the repository",
  organization: "everyone in the organization",
  public: "anyone",
  "consumer-defined": "as the Consumer's storage decides",
};
const EVIDENCE_RETENTION_LABEL = {
  "working-folder": "until the working folder is cleaned",
  "until-deleted": "until someone deletes it",
  "consumer-defined": "as the Consumer's storage decides",
};

/** Text for inside a code span: a backtick would end it. */
const span = (s) => s.replace(/`/g, "'");
const evidenceShortRevision = (revision) => revision.slice(0, 7);

function evidenceRetentionText(retention) {
  return retention.policy === "days"
    ? `${retention.days} days`
    : EVIDENCE_RETENTION_LABEL[retention.policy];
}

function evidenceObservationLines(record, side, text) {
  const o = record[side].observation;
  const label = side === "base" ? "Before" : "After";
  if (!o) return [`- ${label}: _not observed._`];
  if (isStill(record.kind)) {
    const where =
      record.storage.type === "local-only"
        ? "kept local"
        : `stored at ${text.line(record.storage.ref)}`;
    return [`- ${label}: \`${span(text.line(o.file))}\`, ${where}.`];
  }
  if (record.storage.type === "local-only")
    return [
      `- ${label}: \`${span(text.line(o.command))}\` exited ${o.exitCode}; its output is kept local.`,
    ];
  return [
    `- ${label}: \`${span(text.line(o.command))}\` exited ${o.exitCode}:`,
    "",
    text.quote(o.output),
    "",
  ];
}

function evidenceRecordLines(record, head, text) {
  const outdated = evidenceFreshness(record, head) === "outdated";
  const lines = [
    `#### ${EVIDENCE_KIND_LABEL[record.kind]}: ${record.status}${outdated ? " · outdated" : ""}`,
    "",
    `- Revisions: Before \`${evidenceShortRevision(record.base.revision)}\`, After \`${evidenceShortRevision(record.head.revision)}\`.`,
  ];
  if (outdated) {
    lines.push(
      `- **Outdated:** the head is now \`${evidenceShortRevision(head)}\`. This was taken on \`${evidenceShortRevision(record.head.revision)}\` and has not been taken again.`,
    );
  }
  lines.push(
    `- Stored: ${record.storage.type}, open to ${EVIDENCE_ACCESS_LABEL[record.storage.access]}, kept ${evidenceRetentionText(record.storage.retention)}.`,
  );
  if (record.reason) lines.push(`- Reason: ${text.line(record.reason)}`);
  if (record.missingTools?.length)
    lines.push(
      `- Missing tools: ${record.missingTools.map((t) => `\`${text.line(t)}\``).join(", ")}.`,
    );
  if (record.status === "verified") {
    const c = compareObservations(record.kind, record.base.observation, record.head.observation);
    lines.push(
      `- Comparison: ${c.outcome === "changed" ? `changed (${c.differences.join("; ")})` : "no difference observed"}.`,
    );
  }
  if (record.status !== "inapplicable") {
    lines.push(
      ...evidenceObservationLines(record, "base", text),
      ...evidenceObservationLines(record, "head", text),
    );
  }
  return lines;
}

/**
 * @param {object} input
 * @param {object[]} input.records valid evidence records
 * @param {string} input.head the pull request's current head
 * @param {{unmet: {kind: string, why: string}[]} | null} [input.requirements] from `evaluateRequirements`
 * @param {{quote: (s: string) => string, line: (s: string) => string}} input.text
 * @returns {string} empty when there is nothing to show
 */
export function renderRevisionEvidence({ records, head, requirements = null, text }) {
  if (!records.length && !requirements?.unmet.length) return "";
  const lines = [
    "### Revision evidence",
    "",
    `_Recorded by agent-kit against head \`${evidenceShortRevision(head)}\`. Evidence taken on another head is marked outdated._`,
  ];
  if (requirements?.unmet.length) {
    lines.push(
      "",
      "Required and not yet met:",
      "",
      ...requirements.unmet.map((u) => `- ${EVIDENCE_KIND_LABEL[u.kind]}: ${u.why}`),
    );
  }
  for (const record of records) lines.push("", ...evidenceRecordLines(record, head, text));
  return lines.join("\n");
}
