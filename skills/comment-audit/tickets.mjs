#!/usr/bin/env node
// Files one GitHub issue per area of flagged comments, for a person to triage.
// Runs `gh` as GitHub Actions' bot. With no config it calls nothing.

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { posix, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { detect } from "./detect.mjs";
import { openRepo, readSetup, sources } from "./repo.mjs";

const PREFIX = "Comment audit: ";
const LABEL = "comment-audit";
const BOT = "app/github-actions";
const MAX_FILES = 10;
const MAX_LINES = 300;
// A person decides what an agent works on, so these are never added.
const QUEUEING = ["ready-for-agent", "factory:queued"];
// GitHub refuses a longer title, and a body over 65536 characters.
const MAX_TITLE = 256;
const MAX_LISTING = 50_000;
const MARKER = /<!-- comment-audit-files:([A-Za-z0-9+/=]+) -->/;

const printable = (text) => text.replace(/\p{Cc}/gu, "?");
// A ticket's commands get run, and a folder can be named `$(...)`.
const quoted = (text) => `'${printable(text).replaceAll("'", "'\\''")}'`;

function titleOf(folder, part) {
  const suffix = part ? ` (part ${part})` : "";
  const name = printable(folder);
  const room = MAX_TITLE - PREFIX.length - suffix.length;
  return PREFIX + (name.length > room ? `…${name.slice(1 - room)}` : name) + suffix;
}

/** Each folder's flagged files, in path order. */
function byFolder(hits) {
  const files = new Map();
  for (const hit of hits) files.set(hit.path, [...(files.get(hit.path) ?? []), hit]);
  const folders = new Map();
  for (const path of [...files.keys()].sort()) {
    const inFile = files.get(path);
    const folder = posix.dirname(path);
    const lines = new Set(inFile.flatMap((hit) => hit.lines)).size;
    folders.set(folder, [...(folders.get(folder) ?? []), { path, hits: inFile, lines }]);
  }
  return folders;
}

/** Runs of files within both caps. A file over the line cap is a run of its own. */
function split(files) {
  const parts = [];
  let lines = 0;
  for (const file of files) {
    const part = parts.at(-1);
    if (!part || part.length === MAX_FILES || lines + file.lines > MAX_LINES) {
      parts.push([file]);
      lines = file.lines;
    } else {
      part.push(file);
      lines += file.lines;
    }
  }
  return parts;
}

/** The files an open part's ticket names, or null when its body does not say. */
function coveredBy(issue) {
  const encoded = MARKER.exec(issue.body ?? "")?.[1];
  try {
    const paths = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
    return Array.isArray(paths) ? paths : null;
  } catch {
    return null;
  }
}

/**
 * The areas that need a ticket, most flagged lines first. An area is a folder's
 * own files, or a numbered part of them when they pass a cap.
 */
function planAreas(hits, open) {
  const areas = [];
  for (const [folder, files] of byFolder(hits)) {
    if (open.some((issue) => issue.title === titleOf(folder))) continue;
    const parts = new Map();
    for (const issue of open) {
      const number = Number(/ \(part (\d+)\)$/.exec(issue.title)?.[1]);
      if (number && issue.title === titleOf(folder, number)) parts.set(number, coveredBy(issue));
    }
    if ([...parts.values()].includes(null)) continue;
    // Parts are cut from what no open ticket holds, so files that move between
    // parts after a cleanup are never in two tickets.
    const covered = new Set([...parts.values()].flat());
    const runs = split(files.filter((file) => !covered.has(file.path)));
    const whole = parts.size === 0 && runs.length === 1;
    let number = 0;
    for (const run of runs) {
      do number += 1;
      while (parts.has(number));
      areas.push({
        title: titleOf(folder, whole ? 0 : number),
        folder,
        whole,
        files: run,
      });
    }
  }
  const weight = (area) =>
    new Set(
      area.files
        .flatMap((file) => file.hits)
        .filter((hit) => !hit.candidate)
        .flatMap((hit) => hit.lines.map((line) => `${hit.path}:${line}`)),
    ).size;
  return areas.sort((a, b) => weight(b) - weight(a));
}

/** A code block that nothing inside it can close. */
function fenced(text, language = "text") {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${language}\n${text}\n${ticks}`;
}

// Paths and rule names come from the repository, so they only appear inside code
// blocks, and a comment's own text does not appear at all.
function bodyOf(area, { skill, ledger }) {
  const hits = area.files.flatMap((file) => file.hits);
  const rows = [
    ...new Set(
      hits.map((hit) =>
        printable(
          `${hit.path}:${hit.line}  ${hit.rule}  ${hit.candidate ? "candidate" : "finding"}`,
        ),
      ),
    ),
  ];
  const shown = [];
  let size = 0;
  for (const row of rows) {
    size += row.length + 1;
    if (size > MAX_LISTING) break;
    shown.push(row);
  }
  const rest = rows.length - shown.length;
  const paths = area.files.map((file) => file.path);
  const allowed = area.whole
    ? "the files directly in this folder, not in its subfolders"
    : "these files";

  return [
    "The weekly comment audit flagged the comments below. A person triages this ticket.",
    "",
    "## Flagged comments",
    "",
    "Each row is `path:line`, the rule, then `finding` or `candidate`. A candidate is a rule's guess: delete it only when nothing is lost.",
    "",
    fenced(shown.join("\n")),
    ...(rest ? ["", `${rest} more not listed. The audit command prints all of them.`] : []),
    "",
    "## The rule",
    "",
    "A code comment must be a **Reason comment**: it says why the code is as it is, or names a constraint the code cannot express, and no doc page already holds it. Anything else is an **Avoidable comment**.",
    "",
    "## What to do",
    "",
    "- Delete a comment the code already says, one that records history, or one a doc page holds.",
    "- Rewrite one with a reason buried in it: keep the reason, drop the rest.",
    "- Keep a Reason comment that a rule flags anyway, and record why in the ledger.",
    "",
    fenced(
      [
        `node ${quoted(`${skill}/audit.mjs`)} ${quoted(area.folder)}`,
        `node ${quoted(`${skill}/ledger.mjs`)} add <path>:<line> --reason "<why it stays>"`,
        `node ${quoted(`${skill}/ledger.mjs`)} prune`,
      ].join("\n"),
      "bash",
    ),
    "",
    "The first command also reads subfolders. Act on only the rows for the allowed path below.",
    "",
    "## Allowed path",
    "",
    `Change comments only, and only in ${allowed}:`,
    "",
    fenced(area.whole ? printable(area.folder) : paths.map(printable).join("\n")),
    "",
    "The one other file that may change is the ledger:",
    "",
    fenced(printable(ledger)),
    "",
    "Open one pull request for this ticket. A later run files the area again if the ticket is closed with its comments still flagged.",
    "",
    `<!-- comment-audit-files:${Buffer.from(JSON.stringify(paths)).toString("base64")} -->`,
    "",
  ].join("\n");
}

/** Where this skill sits in the repository, for the commands a ticket shows. */
function skillFolder(root) {
  const here = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
  const path = relative(realpathSync(root), here).split(sep).join("/");
  return path.startsWith("..") ? "<skill>" : path;
}

/**
 * @param {{
 *   repoDir: string,
 *   gh: (args: string[], stdin?: string) => { status: number | null, stdout: string, stderr: string },
 *   log: (line: string) => void,
 *   triageLabel?: string,
 *   skip?: string[],
 * }} io `skip` names folders, each ending in /, that get no ticket
 */
export function fileTickets({ repoDir, gh, log, triageLabel = "needs-triage", skip = [] }) {
  if (QUEUEING.includes(triageLabel.toLowerCase()))
    throw new Error(`the triage label is "${triageLabel}", but the audit never queues work`);
  const repo = openRepo(repoDir);
  const { configPath, config, entries } = readSetup(repo);
  if (configPath === null)
    return log("comment-audit: no comment-audit config, so no ticket is filed");
  const paths = repo.tracked().filter((path) => !skip.some((folder) => path.startsWith(folder)));
  const hits = sources(repo, config, paths).flatMap(({ path, text }) =>
    detect(path, text, config.rules, entries),
  );
  if (!hits.length) return log("comment-audit: nothing flagged, so no ticket is filed");

  const run = (args, stdin) => {
    const done = gh(args, stdin);
    if (done.status !== 0)
      throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${done.stderr}`);
    return done.stdout.trim();
  };
  // GitHub compares label names without case.
  const labels = JSON.parse(run(["label", "list", "--limit", "1000", "--json", "name"])).map(
    (label) => label.name.toLowerCase(),
  );
  if (!labels.includes(triageLabel.toLowerCase()))
    throw new Error(
      `the repository has no label "${triageLabel}": create it, or name yours in needs_triage_label`,
    );
  const open = JSON.parse(
    run([
      "issue",
      "list",
      "--state",
      "open",
      "--author",
      BOT,
      "--limit",
      "1000",
      "--json",
      "title,body",
    ]),
  );

  const areas = planAreas(hits, open);
  if (!areas.length) return log("comment-audit: every flagged area has an open ticket");
  const now = areas.slice(0, config.max_tickets_per_run);
  if (!labels.includes(LABEL))
    run([
      "label",
      "create",
      LABEL,
      "--color",
      "c5def5",
      "--description",
      "Avoidable comments found by the comment audit",
    ]);
  const context = { skill: skillFolder(repo.root), ledger: config.ledger };
  for (const area of now) {
    const url = run(
      [
        "issue",
        "create",
        "--title",
        area.title,
        "--label",
        LABEL,
        "--label",
        triageLabel,
        "--body-file",
        "-",
      ],
      bodyOf(area, context),
    );
    log(`comment-audit: opened ${url}`);
  }
  const left = areas.length - now.length;
  if (left) log(`comment-audit: ${left} more areas wait for a later run`);
}

function main(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        repo: { type: "string", default: "." },
        "needs-triage-label": { type: "string" },
        skip: { type: "string", multiple: true },
      },
    });
    fileTickets({
      repoDir: values.repo,
      triageLabel: values["needs-triage-label"] || undefined,
      skip: values.skip,
      gh: (args, input) => spawnSync("gh", args, { input, encoding: "utf8", cwd: values.repo }),
      log: console.log,
    });
    return 0;
  } catch (error) {
    console.error(`comment-audit: ${error.stderr?.trim() || error.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  process.exitCode = main(process.argv.slice(2));
