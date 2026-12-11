#!/usr/bin/env node
// Reports the comments of the whole repository, or of one folder: flagged ones
// by folder, candidates apart, then rules worth adding. A report, not a gate:
// exit 0 whatever it finds, 2 on a config or usage problem.

import { posix } from "node:path";
import { parseArgs } from "node:util";

import { languageOf } from "./comments.mjs";
import { excluder } from "./config.mjs";
import { describeHit, detect, suggestRules } from "./detect.mjs";
import { openRepo, readSetup } from "./repo.mjs";

const USAGE = "usage: audit.mjs [<folder>] [--repo <dir>]";

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const commentCount = (hits) => new Set(hits.map((hit) => `${hit.path}:${hit.start}`)).size;
const lineCount = (hits) =>
  new Set(hits.flatMap((hit) => hit.lines.map((line) => `${hit.path}:${line}`))).size;

/** Hits by folder, the folder with the most flagged lines first. */
function byArea(hits) {
  const areas = new Map();
  for (const hit of hits) {
    const folder = posix.dirname(hit.path);
    areas.set(folder, [...(areas.get(folder) ?? []), hit]);
  }
  return [...areas].sort(
    ([a, left], [b, right]) => lineCount(right) - lineCount(left) || a.localeCompare(b),
  );
}

function printAreas(title, hits) {
  console.log(`\n## ${title}`);
  if (!hits.length) console.log("\nNone.");
  for (const [folder, inFolder] of byArea(hits)) {
    const size = `${plural(commentCount(inFolder), "comment")}, ${plural(lineCount(inFolder), "line")}`;
    console.log(`\n### ${folder}: ${size}\n`);
    for (const hit of inFolder) console.log(`- ${describeHit(hit)}`);
  }
}

/** Built-in rules that are off but would flag something, then repeated openings. */
function suggestions(files, rules, ledger) {
  const offOnly = Object.entries(rules.builtin).map(([name, settings]) => [
    name,
    { ...settings, severity: settings.severity === "off" ? "warn" : "off" },
  ]);
  const trial = { builtin: Object.fromEntries(offOnly), custom: [] };
  const wouldFlag = files.flatMap(({ path, text }) => detect(path, text, trial, ledger));
  const lines = [];
  for (const name of Object.keys(rules.builtin)) {
    const hits = wouldFlag.filter((hit) => hit.rule === name);
    if (!hits.length) continue;
    const count = plural(commentCount(hits), "comment");
    lines.push(
      `\`${name}\` is off: it would flag ${count}, such as ${hits[0].path}:${hits[0].line}`,
    );
  }
  for (const { pattern, count, example } of suggestRules(files, rules, ledger))
    lines.push(
      `${count} comments open with "${pattern}", such as ${example.path}:${example.line}; a custom rule could cover it`,
    );
  return lines;
}

function audit(dir, folder) {
  const repo = openRepo(dir);
  const { configPath, config, entries } = readSetup(repo);
  const tracked = repo.tracked();
  const wanted = posix.normalize(folder.replaceAll("\\", "/")).replace(/\/$/, "");
  const under = tracked.filter(
    (path) => wanted === "." || path === wanted || path.startsWith(`${wanted}/`),
  );
  if (wanted !== "." && !under.length) throw new Error(`no tracked file is under ${folder}`);

  const excluded = excluder(config);
  const files = under
    .filter((path) => languageOf(path) && !excluded(path))
    .map((path) => ({ path, text: repo.read(path) }))
    .filter((file) => file.text !== null);

  console.log(`# Comment audit: ${plural(files.length, "file")} read`);
  if (configPath === null)
    console.log("\nThere is no comment-audit config, so nothing is flagged: suggestions only.");
  else {
    const hits = files.flatMap(({ path, text }) => detect(path, text, config.rules, entries));
    printAreas(
      "Flagged comments",
      hits.filter((hit) => !hit.candidate),
    );
    printAreas(
      "Candidates (a person decides)",
      hits.filter((hit) => hit.candidate),
    );
  }

  console.log("\n## Suggested rules\n");
  const suggested = suggestions(files, config.rules, entries);
  if (!suggested.length) console.log("None.");
  for (const line of suggested) console.log(`- ${line}`);
}

function main(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { repo: { type: "string", default: "." } },
    });
    if (positionals.length > 1) throw new Error(USAGE);
    audit(values.repo, positionals[0] ?? ".");
    return 0;
  } catch (error) {
    console.error(`comment-audit: ${error.stderr?.trim() || error.message}`);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
