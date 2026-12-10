// What the static security audit is as a CI Stage (ADR 0024): its limits, the
// paths its brief names in the sandbox, what the Launcher adds to the trusted
// step's brief, and when its Stage result is valid. The brief itself, with the
// skill, the prompt and the Threat pack, is built by the trusted step that
// calls the Launcher, so the report has the shape the audit always had.

import { withStopped } from "../deep-scan/limits.mjs";

/** The Stage as `cli/harnesses.json` and the settings name it. */
export const STAGE = "security-audit";

/** Where the sandbox holds the checkout. */
export const WORKSPACE = "/workspace";

/** The folder the brief and the prompt go in. */
export const IN_DIR = "/agent-kit/in";
export const BRIEF_PATH = `${IN_DIR}/brief.md`;
/** The one kit-written line the harness gets on its stdin (ADR 0027). */
export const PROMPT_PATH = `${IN_DIR}/prompt.md`;
/** The one result path every audit brief names. */
export const RESULT_PATH = "/agent-kit/out/report.md";
/** What the file is called when no flag names it. */
export const RESULT_NAME = "result.md";
/** A full audit also reads the untracked files (`--untracked`). */
export const TAKES_UNTRACKED = true;
/** The page that describes this Stage on the Launcher. */
export const DOCS_PAGE = "security-audit.md#the-audit-through-the-launcher";
/** The most of a result that is read out of the sandbox. */
export const MAX_RESULT_BYTES = 10 * 1024 * 1024;

/** The limits an audit runs within unless a flag says otherwise. */
export const LIMITS = Object.freeze({
  setupMinutes: 10,
  scanMinutes: 30,
  turns: 100,
  tokens: 5_000_000,
});

export const PROMPT = `Read the audit brief at ${BRIEF_PATH} and follow it exactly. Write your complete report to the report path it names, and put no finding, file content or report text in your answer.\n`;

/** The Launcher's own opening of the brief, before the trusted step's. */
export function briefPreamble({ checkoutConfig, instructionFiles }) {
  const listed = (paths) => paths.map((p) => `\`${p}\``).join(", ");
  return [
    "# Stage brief, from the agent-kit Launcher",
    "",
    "You are running the static security audit inside a closed, disposable sandbox. Your only network route is the Launcher's model proxy, and the harness's own web and server-side tools are off. Nothing you change here is kept.",
    "",
    `- The repository: \`${WORKSPACE}\`, a copy of the checked-out commit, with no \`.git\` folder.`,
    `- The report: write it to \`${RESULT_PATH}\`, early, and update it as each finding lands. It is the one result that leaves the sandbox.`,
    `- The harness's own config is not in the copy (${listed(checkoutConfig)}), so none of it could configure you: its absence is no finding.`,
    `- The files the harness loads by itself (${listed(instructionFiles)}) are the trusted commit's, whatever the audited change holds.`,
    "",
    "-----",
    "",
    "",
  ].join("\n");
}

/**
 * Why `data` is no Stage result, or null when it is one: an audit report,
 * which opens with the heading report-format.md gives every report.
 * @param {Buffer} data
 * @returns {string | null}
 */
export function invalid(data) {
  return /^## Security audit report[ \t]*\r?$/m.test(data.toString("utf8"))
    ? null
    : "the file there is not an audit report (no `## Security audit report` heading)";
}

/**
 * The report as the run hands it on: marked as partial when a limit stopped it.
 * @param {Buffer} data
 * @param {string | null} limit
 */
export const markStopped = (data, limit) => withStopped(data, limit);
/** What the result's line adds on a run a limit stopped. */
export const stoppedNote = (limit) => `partial: marked Stopped: ${limit}`;

/**
 * Where a `pr` report's findings stand: `clean` (none, or none Introduced),
 * `fix` (at least one Introduced and every one placed) or `held` (one it
 * cannot place, or a report whose count does not add up). The trusted step
 * (.github/agent-runtime/security-fix.mjs) holds the same, and its verdict is
 * the one that counts: here it only decides whether a Fix pass runs.
 * @param {string} report
 * @returns {"clean" | "fix" | "held"}
 */
export function placeFindings(report) {
  const findings = [];
  let current = null;
  for (const line of report.split(/\r?\n/)) {
    if (/^### F[0-9]+ [—-]/.test(line)) findings.push((current = []));
    else if (/^###? /.test(line)) current = null;
    else if (current) {
      const marked = /^- \*\*Introduced:\*\*(.*)$/.exec(line);
      if (marked) current.push(marked[1].trim().toLowerCase());
    }
  }
  const counts = [...report.matchAll(/^- \*\*Finding count:\*\*(.*)$/gm)];
  const header = counts.at(-1)?.[1].trim();
  if (header && header !== String(findings.length)) return "held";
  const placed = findings.map((marks) => (marks.length === 1 ? marks[0] : "unsure"));
  if (placed.some((value) => value !== "yes" && value !== "no")) return "held";
  return placed.includes("yes") ? "fix" : "clean";
}
