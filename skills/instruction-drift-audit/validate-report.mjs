#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

import { readIncidentalOwners } from "./adapter.mjs";
import { isEntryPoint } from "./entry-point.mjs";
import { repoIo } from "./repo-io.mjs";
import { UpstreamReportRejected, normalizeUpstreamReport } from "./report.mjs";
import { renderUpstreamBrief } from "./render.mjs";

const USAGE =
  "usage: validate-report.mjs <report.json> [--out <normalized.json>] " +
  "[--render <brief.md>] [--repo <dir>]";

const LABEL = "upstream-report";

const cannotRun = (message) => {
  console.error(`${LABEL}: ${message}`);
  process.exit(2);
};

/**
 * One file's contents at a commit. `git show` rather than the working tree:
 * the checkout has moved on, and a local citation is a claim about the commit
 * the brief recorded, not about whatever is on disk now. This is also what
 * lets a frozen brief stay checkable forever.
 *
 * `<commit>:./<file>`, not `<commit>:<file>`: git resolves a bare path from
 * the repository root, but citations are relative to `--repo`, which may be
 * a folder inside it. The `./` makes git resolve it from `cwd`.
 */
export const gitSource = (commit, cwd) => (file) => {
  try {
    return execFileSync("git", ["show", `${commit}:./${file}`], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
};

/** Whether the recorded commit is one this clone actually has. */
export const gitHasCommit = (commit, cwd) => {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
};

/** Flags are `--name value`; the first bare token is the report path. */
export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[name] = next;
      i += 1;
    } else flags[name] = "";
  }
  return { positional, flags };
}

export function main(argv, { source = gitSource, hasCommit = gitHasCommit } = {}) {
  const { positional, flags } = parseArgs(argv);
  const [reportPath] = positional;
  if (!reportPath) cannotRun(USAGE);
  for (const flag of ["out", "render", "repo"])
    if (flag in flags && !flags[flag]) cannotRun(`--${flag} needs a path`);
  const cwd = flags.repo || process.cwd();

  let text;
  try {
    text = readFileSync(reportPath, "utf8");
  } catch (error) {
    cannotRun(`${reportPath}: ${error.message}`);
  }

  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    // Exit 1, not 2: the file was read fine. What it holds is not a report.
    console.error(`${LABEL}: ${reportPath} is not valid JSON: ${error.message}`);
    process.exit(1);
  }

  // Read before validation so a missing commit is reported as the reason
  // nothing could be checked, rather than as 40 fabricated citations.
  const commit = typeof raw?.commit === "string" ? raw.commit : "";
  if (!commit) {
    console.error(
      `${LABEL}: ${reportPath} records no commit, so no local citation could be ` +
        "compared to anything",
    );
    process.exit(1);
  }
  if (!hasCommit(commit, cwd))
    cannotRun(
      `${reportPath} records commit ${commit}, which is not in this clone. ` +
        "Deepen the checkout (`git fetch --deepen` or fetch-depth: 0) and run again.",
    );

  let report;
  try {
    report = normalizeUpstreamReport(raw, {
      readSource: source(commit, cwd),
      incidentalOwners: readIncidentalOwners(repoIo(cwd).read),
    });
  } catch (error) {
    if (!(error instanceof UpstreamReportRejected)) throw error;
    console.error(`${LABEL}: ${reportPath} is not a valid report`);
    for (const problem of error.problems) console.error(`  ${problem}`);
    process.exit(1);
  }

  try {
    if (flags.out) writeFileSync(flags.out, `${JSON.stringify(report, null, 2)}\n`);
    if (flags.render) writeFileSync(flags.render, renderUpstreamBrief(report));
  } catch (error) {
    cannotRun(`could not write output: ${error.message}`);
  }

  const { counts } = report;
  console.log(
    `${LABEL}: ${reportPath} — ${counts.findings} finding(s), ` +
      `${counts.checkedAndClear} checked and clear, ` +
      `${counts.opportunities} opportunit(ies), ` +
      `${counts.incidental} incidental, ` +
      // Always printed, including zero. A line that disappears when the count
      // is zero reads as a run that verified everything.
      `${counts.unverified} unverified`,
  );
  for (const u of report.unverified)
    console.log(`  unverified: ${u.where} (${u.reason}) — ${u.detail}`);
  return report;
}

// The helper lives in this directory, so the skill stays portable. It exists
// because the inline `file://${argv[1]}` comparison never matched on Windows,
// and the validator then exited 0 having validated nothing.
if (isEntryPoint(import.meta.url)) main(process.argv.slice(2));
