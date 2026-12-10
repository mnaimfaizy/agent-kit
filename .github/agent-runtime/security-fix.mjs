// The trusted verdict of a `pr` security audit (ADR 0055), run from the trusted
// commit in a step where no agent runs.
//
//   node security-fix.mjs --report <file> --head <sha> --ledger <path>
//        --threat-model <path> [--bundle <file>] [--power <path>]...
//
// It reads which findings the pull request Introduced, checks the Fix pass's
// patch (a git bundle of one commit on the head) as git objects, and writes
// `result=<word>` to GITHUB_OUTPUT:
//
//   clean    no finding, or Pre-existing findings alone
//   held     a finding it cannot place, or an Introduced one with no usable patch
//   fixed    Introduced findings, and a patch on ordinary paths alone
//   suggest  Introduced findings, and a patch that touches a power path, which
//            the kit never pushes: workflows, local actions, the kit's runtime,
//            every harness's config and instruction files (implement's
//            protected paths), the threat model, and each --power path
//
// A patch that touches the findings ledger, adds a symbolic link or submodule,
// names a path unsafe to check out, or is not that one commit under the fixed
// message and author is refused: held. It pushes nothing.
//
// The report and the bundle are the agent's: both are read as data, and nothing
// of them, nor of git's output about them, is printed.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { isRefusedInRound, isUnportablePath } from "../agent-review-response/review-response.mjs";
import { isHarnessPath, LOCAL_ACTIONS } from "./implement-publish.mjs";

/** The patch's commit message and author (cli/src/stage/audit.mjs holds the same). */
export const FIX_COMMIT_MESSAGE = "fix(security): apply the security audit Fix pass";
export const FIX_IDENTITY = Object.freeze({
  name: "github-actions[bot]",
  email: "41898282+github-actions[bot]@users.noreply.github.com",
});

const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;
const REF = "refs/agent-kit/security-fix";

/**
 * Where a `pr` report's findings stand: `clean` (none, or none Introduced),
 * `fix` (at least one Introduced and every one placed) or `held` (one it
 * cannot place, or a report whose count does not add up).
 * cli/src/stage/audit.mjs holds the same.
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

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** A path as a case-insensitive checkout sees it. */
const fold = (path) =>
  path
    .split("/")
    .map((segment) => segment.toLowerCase().replace(/[. ]+$/, ""))
    .join("/");

const plain = (path) => path.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");

/** Is the bundle's one commit on `head` the Fix pass's, under its fixed message and author? */
function isFixCommit(cwd, tip, head) {
  const raw = git(cwd, ["cat-file", "commit", tip]);
  const end = raw.indexOf("\n\n");
  const headers = raw.slice(0, end).split("\n");
  const who = `${FIX_IDENTITY.name} <${FIX_IDENTITY.email}> `;
  const signed = (line, role) =>
    line.startsWith(`${role} ${who}`) &&
    /^[0-9]+ [+-][0-9]{4}$/.test(line.slice(role.length + 1 + who.length));
  return (
    headers.length === 4 &&
    /^tree [0-9a-f]+$/.test(headers[0]) &&
    headers[1] === `parent ${head}` &&
    signed(headers[2], "author") &&
    signed(headers[3], "committer") &&
    raw.slice(end + 2) === `${FIX_COMMIT_MESSAGE}\n`
  );
}

/**
 * The paths the patch changes, or null when it is refused. Throws when git
 * cannot read it.
 */
function patchPaths({ cwd, bundle, head, ledger }) {
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  const stat = statSync(bundle, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_BUNDLE_BYTES) return null;
  if (!readFileSync(bundle).subarray(0, 16).toString().startsWith("# v2 git bundle\n")) return null;
  // The bundle names its tip HEAD; the refspec is ours. fsck on the way in.
  git(cwd, [
    "-c",
    "fetch.fsckObjects=true",
    "-c",
    "transfer.fsckObjects=true",
    ...["hasDotgit", "hasDot", "hasDotdot", "zeroPaddedFilemode"].flatMap((id) => [
      "-c",
      `fetch.fsck.${id}=error`,
    ]),
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-auto-maintenance",
    "--no-write-fetch-head",
    resolve(cwd, bundle),
    `+HEAD:${REF}`,
  ]);
  const tip = git(cwd, ["rev-parse", "--verify", `${REF}^{commit}`]).trim();
  if (!isFixCommit(cwd, tip, head)) return null;
  const fields = git(cwd, ["diff-tree", "-r", "-z", "--no-renames", head, tip]).split("\0");
  const paths = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const mode = fields[at].split(" ")[1];
    const path = fields[at + 1];
    if (mode === "120000" || mode === "160000") return null;
    if (isUnportablePath(path) || fold(path) === fold(ledger)) return null;
    paths.push(path);
  }
  return paths.length ? paths : null;
}

/**
 * The audit's one word. `bundle` is the Fix pass's patch, when one came out.
 * @param {{ report: string, ledger: string, threatModel: string, power?: string[], cwd?: string, head?: string, bundle?: string }} input
 * @returns {"clean" | "held" | "fixed" | "suggest"}
 */
export function auditResult({ report, ledger, threatModel, power = [], cwd, head, bundle }) {
  const placed = placeFindings(report);
  if (placed !== "fix") return placed;
  if (!bundle || !head || !cwd) return "held";
  let paths;
  try {
    paths = patchPaths({ cwd, bundle, head, ledger: plain(ledger) });
  } catch {
    return "held";
  }
  if (paths === null) return "held";
  const extra = [LOCAL_ACTIONS, ...[threatModel, ...power].map(plain).filter(Boolean)];
  return paths.some((path) => isRefusedInRound(path, extra) || isHarnessPath(path))
    ? "suggest"
    : "fixed";
}

function main(argv) {
  let result = "held";
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        report: { type: "string" },
        bundle: { type: "string" },
        head: { type: "string" },
        ledger: { type: "string" },
        "threat-model": { type: "string" },
        power: { type: "string", multiple: true },
      },
    });
    result = auditResult({
      report: readFileSync(values.report, "utf8"),
      ledger: values.ledger,
      threatModel: values["threat-model"],
      power: values.power,
      cwd: process.cwd(),
      head: values.head,
      bundle: values.bundle,
    });
  } catch {
    // Held: why is not printed, since it can quote the report or the patch.
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `result=${result}\n`);
  else console.log(`result=${result}`);
}

// By the real path: Node names this module by it, and the staged copy may be
// reached through a link.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2));
}
