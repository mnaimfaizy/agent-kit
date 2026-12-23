// What the static security audit is as a CI Stage (ADR 0024): its limits, the
// paths its brief names in the sandbox, what the Launcher adds to the trusted
// step's brief, and when its Stage result is valid. The brief itself, with the
// skill, the prompt and the Threat pack, is built by the trusted step that
// calls the Launcher, so the report has the shape the audit always had.

import { withStopped } from "../deep-scan/limits.mjs";
import { BUNDLE_PATH, IDENTITY } from "./implement.mjs";

export {
  BUNDLE_PATH,
  EXCLUDE_PATH,
  invalidBundle,
  MAX_BUNDLE_BYTES,
  PACK_PATH,
  seedFiles,
  seedScript,
  SKIP_PATH,
} from "./implement.mjs";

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
/**
 * It can run a Fix pass (ADR 0055): `--bundle <file>`, where the patch goes,
 * asks for one.
 */
export const TAKES_FIX_PASS = true;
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
 * cannot place, or a report whose count is missing, repeated or does not add
 * up). The trusted step (.github/agent-runtime/security-fix.mjs) holds the
 * same, and its verdict is the one that counts: here it only decides whether a
 * Fix pass runs.
 * @param {string} report
 * @returns {"clean" | "fix" | "held"}
 */
export function placeFindings(report) {
  const findings = [];
  let current = null;
  /** A finding's field under no heading read as a finding: one was missed. */
  let astray = false;
  // One line model for findings and counts: LF alone, one trailing CR dropped,
  // as the publisher reads a report.
  const lines = report.split("\n").map((line) => line.replace(/\r$/, ""));
  for (const line of lines) {
    if (/^### F[0-9]+ [—-]/.test(line)) findings.push((current = []));
    else if (/^###? /.test(line)) current = null;
    else if (!current) {
      astray ||= /^\s*[-*] \*\*(?:Severity|Introduced):\*\*/.test(line);
    } else {
      const marked = /^- \*\*Introduced:\*\*(.*)$/.exec(line);
      if (marked) current.push(marked[1].trim().toLowerCase());
    }
  }
  const counts = lines.map((line) => /^- \*\*Finding count:\*\*(.*)$/s.exec(line)).filter(Boolean);
  // A second count line, wherever it sits, leaves the header saying two things.
  const header = counts.length === 1 ? counts[0][1].trim() : undefined;
  // Another line break (a lone CR, U+2028, U+2029) would let a line read here as
  // one thing hold a count line that another reader splits out.
  const split = lines.some((line) => /[\r\u2028\u2029]/.test(line));
  if (astray || split || header !== String(findings.length)) return "held";
  const placed = findings.map((marks) => (marks.length === 1 ? marks[0] : "unsure"));
  if (placed.some((value) => value !== "yes" && value !== "no")) return "held";
  return placed.includes("yes") ? "fix" : "clean";
}

/** The patch's commit message (.github/agent-runtime/security-fix.mjs holds the same). */
export const FIX_COMMIT_MESSAGE = "fix(security): apply the security audit Fix pass";

/** Where the Fix pass reads its brief, the line on its stdin, and the audit's report. */
export const FIX_BRIEF_PATH = `${IN_DIR}/fix-brief.md`;
export const FIX_PROMPT_PATH = `${IN_DIR}/fix-prompt.md`;
export const FIX_REPORT_PATH = `${IN_DIR}/report.md`;

export const FIX_PROMPT = `Read the Fix pass brief at ${FIX_BRIEF_PATH} and follow it exactly. Change the files it asks for, and put no finding, file content or report text in your answer.\n`;

export const FIX_BRIEF = [
  "# Fix pass brief, from the agent-kit Launcher",
  "",
  "The security audit of this pull request is finished. This is its Fix pass, in the same closed sandbox: you turn the findings the pull request introduced into a patch for that same pull request.",
  "",
  `- The audit's report: \`${FIX_REPORT_PATH}\`. The audit's brief, with the threat model and the findings ledger: \`${BRIEF_PATH}\`.`,
  `- The repository: \`${WORKSPACE}\`, put back to the pull request's head, now a git repository holding that one commit.`,
  "- Fix every finding the report marks `Introduced: yes`, and nothing else. Leave a finding marked `Introduced: no` exactly as it is: a public fix would disclose a vulnerability that is already live.",
  "- Make the smallest change that closes each one, and run what checks you can.",
  "- The patch becomes public. Put no finding text, title, severity, attack description or finding number in the code, a comment, a test name or a file name.",
  "- Never change the findings ledger: a patch that touches it is thrown away.",
  "- Change a workflow, a local action, the kit's files under `.github/`, a harness's config or instruction file, or the threat model only when a fix cannot be made without it: a patch that touches one is never pushed, only suggested to a person.",
  "- Edit the files in place and leave nothing else behind: no scratch file, no new symbolic link. Do not commit; the Launcher makes the one commit from what you changed.",
  "",
].join("\n");

/**
 * The script that makes the Fix pass's one commit on `commit`, whatever the
 * agent committed itself, under the fixed message and author, and bundles it.
 * It exits 4 when nothing changed.
 * @param {string} commit
 */
export function fixBundleScript(commit) {
  return [
    "set -e",
    `cd ${WORKSPACE}`,
    `git reset -q --soft ${commit}`,
    "git add -A",
    "if git diff --cached --quiet; then exit 4; fi",
    `git -c core.hooksPath=/dev/null -c user.name='${IDENTITY.name}' -c user.email='${IDENTITY.email}' commit -q --no-verify --no-gpg-sign -m '${FIX_COMMIT_MESSAGE}'`,
    `rm -f ${BUNDLE_PATH}`,
    `git -c core.hooksPath=/dev/null bundle create -q ${BUNDLE_PATH} ^${commit} HEAD`,
  ].join("\n");
}
