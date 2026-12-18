#!/usr/bin/env node
// The agent's words are untrusted, so a diagnosis is checked against the evidence and every word
// is escaped before it reaches a comment.
//
// Usage: node report.mjs check <dir>      validates <dir>/diagnosis.json against <dir>/evidence.json
//        node report.mjs comment <dir>    prints the rendered comment (checks first)

import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CONFIDENCE = ["high", "medium", "low"];
export const NEXT_ACTIONS = [
  "wait",
  "investigate",
  "suggest-fix",
  "report-incident",
  "ask-a-person",
];
const MAX_TEXT = 600;

/** @returns {string[]} one problem per line, empty when the diagnosis holds */
export function problemsIn(diagnosis, evidence) {
  const problems = [];
  const text = (value, where) => {
    if (typeof value !== "string" || value.trim() === "")
      problems.push(`${where} must be non-empty text`);
    else if (value.length > MAX_TEXT)
      problems.push(`${where} is longer than ${MAX_TEXT} characters`);
  };
  if (!diagnosis || typeof diagnosis !== "object") return ["the diagnosis is not an object"];
  const causes = diagnosis.causes;
  if (!Array.isArray(causes)) problems.push("causes must be a list");
  const failed = new Set(evidence.failed);
  const covered = new Set();
  for (const [i, cause] of (Array.isArray(causes) ? causes : []).entries()) {
    const where = `causes[${i}]`;
    if (!failed.has(cause?.check))
      problems.push(`${where}.check is not a failing check in the evidence`);
    else covered.add(cause.check);
    text(cause?.cause, `${where}.cause`);
    if (!CONFIDENCE.includes(cause?.confidence))
      problems.push(`${where}.confidence must be one of ${CONFIDENCE.join(", ")}`);
    else if (cause.confidence === "high" && evidence.access === "metadata")
      problems.push(`${where}.confidence cannot be high: the evidence is metadata only`);
  }
  for (const name of failed)
    if (!covered.has(name)) problems.push(`failing check ${JSON.stringify(name)} has no cause`);
  if (!Array.isArray(diagnosis.unavailable)) problems.push("unavailable must be a list");
  else {
    for (const [i, gap] of diagnosis.unavailable.entries()) {
      text(gap?.kind, `unavailable[${i}].kind`);
      if (gap?.reason !== undefined) text(gap.reason, `unavailable[${i}].reason`);
    }
    const said = new Set(diagnosis.unavailable.map((u) => u?.kind));
    for (const gap of evidence.unavailable)
      if (!said.has(gap.kind)) problems.push(`unavailable does not mention ${gap.kind}`);
  }
  const next = diagnosis.nextAction;
  if (!NEXT_ACTIONS.includes(next?.kind))
    problems.push(`nextAction.kind must be one of ${NEXT_ACTIONS.join(", ")}`);
  text(next?.detail, "nextAction.detail");
  return problems;
}

const noMarker = (value) => value.replaceAll("<!--", "<!​--");
const prose = (value) =>
  noMarker(String(value))
    .replace(/\s*[\r\n]\s*/g, " ")
    .replaceAll("<", "&lt;")
    .replace(/!(?=\[)/g, "!​")
    .replace(/@(?=[A-Za-z0-9])/g, "@​");
const code = (value) => `\`${noMarker(String(value).replace(/[`\r\n]/g, " "))}\``;

export function render(diagnosis, evidence) {
  const { subject } = evidence;
  const what =
    subject.kind === "pull-request"
      ? `pull request #${subject.number}`
      : subject.kind === "run"
        ? `run ${subject.runId}`
        : `branch ${subject.branch}`;
  const out = [
    `### CI diagnosis for ${prose(what)}${subject.fork ? " (from a fork)" : ""}`,
    "",
    `Head ${code(evidence.head)}. Diagnosis only: nothing was changed, posted or retried.`,
    "",
    "**Causes**",
    "",
    ...diagnosis.causes.map(
      (c) => `- ${code(c.check)}: ${prose(c.cause)} (confidence: ${c.confidence})`,
    ),
    "",
    "**Not available**",
    "",
    ...(diagnosis.unavailable.length
      ? diagnosis.unavailable.map(
          (u) => `- ${code(u.kind)}${u.reason ? `: ${prose(u.reason)}` : ""}`,
        )
      : ["- nothing"]),
    "",
    `**Next action:** ${code(diagnosis.nextAction.kind)}. ${prose(diagnosis.nextAction.detail)}`,
    "",
  ];
  return out.join("\n");
}

function main(argv) {
  const [command, dir] = argv;
  if (!["check", "comment"].includes(command) || !dir) {
    process.stderr.write("usage: report.mjs check <dir>\n       report.mjs comment <dir>\n");
    process.exit(2);
  }
  const read = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const evidence = read("evidence.json");
  const diagnosis = read("diagnosis.json");
  const problems = problemsIn(diagnosis, evidence);
  if (problems.length) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(command === "check" ? "ok\n" : render(diagnosis, evidence));
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)))
  main(process.argv.slice(2));
