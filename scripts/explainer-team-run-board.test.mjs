// The Team Run Shared Board Explainer Page (docs/explainers/team-run-board.html) against the tree,
// so it cannot go stale unnoticed. The page is built from docs/explainers/team-run-board/; its
// README.md says how to fix each failure here.
//
//   the page is the build of its sources (no hand edit, no forgotten rebuild)
//   every `file:line` it cites still has the text its anchor records (anchors.json)
//   every fact in its manifest equals the constant, table or line it names
//   every GLOSSARY term it cites is defined, and it loads nothing from the network
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { anchorProblems, ROOT } from "../docs/explainers/team-run-board/anchors.mjs";
import { html, PAGE } from "../docs/explainers/team-run-board/build.mjs";
import { MANIFEST } from "../docs/explainers/team-run-board/data.mjs";

const SOURCES = "docs/explainers/team-run-board";
const src = (file) => readFileSync(join(ROOT, file), "utf8");
const imp = (file) => import(pathToFileURL(join(ROOT, file)).href);
const block = (page, id) => {
  const open = `<script type="application/json" id="${id}">`;
  const at = page.indexOf(open);
  assert.notEqual(at, -1, `the page has no ${id} block`);
  return JSON.parse(page.slice(at + open.length, page.indexOf("</script>", at)));
};
/** The body rows of the first Markdown table after `heading`, as arrays of trimmed cells. */
function tableAfter(text, heading) {
  const lines = text.split(/\r?\n/);
  let i = lines.findIndex((l) => l.trim() === heading);
  assert.notEqual(i, -1, `no "${heading}" heading`);
  while (i < lines.length && !lines[i].startsWith("|")) i++;
  const rows = [];
  for (i += 2; i < lines.length && lines[i].startsWith("|"); i++)
    rows.push(
      lines[i]
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  return rows;
}
const unquote = (cell) => cell.replace(/^`|`$/g, "");

test("the committed page is the build of its sources", () => {
  const committed = readFileSync(PAGE, "utf8").replace(/\r\n/g, "\n");
  assert.ok(
    committed === html,
    `${SOURCES}.html differs from its build: run node ${SOURCES}/build.mjs and commit the page`,
  );
});

test("every citation on the page still has its anchored text", () => {
  const anchors = JSON.parse(src(`${SOURCES}/anchors.json`));
  const problems = anchorProblems(html, anchors);
  assert.deepEqual(
    problems.map((p) => p.text),
    [],
    `Cited lines changed. If the text only moved: node ${SOURCES}/anchors.mjs --relocate, then rebuild. ` +
      `If it changed, read the page's claim again and fix data.mjs or build.mjs (${SOURCES}/README.md).`,
  );
});

/** Each manifest key, read from the source it names. */
async function factsFromSource() {
  const cfg = await imp("skills/orchestrate/config.mjs");
  const rec = await imp("skills/orchestrate/records.mjs");
  const team = src("skills/orchestrate/TEAM.md");
  const trackers = src("skills/orchestrate/TRACKERS.md");
  // The marker line in TEAM.md's "The row" block: everything up to and including the space after
  // the marker's name, the prefix the tracker files' `row` commands search for.
  const rowBlock = team.slice(team.indexOf("### The row"), team.indexOf("### States and labels"));
  const marker = rowBlock.split("\n").find((l) => l.startsWith("<!-- "));
  const rowMarkerPrefix = marker ? marker.match(/^<!-- \S+ /)[0] : "not found in TEAM.md";
  for (const file of [
    "skills/orchestrate/trackers/github.md",
    "skills/orchestrate/trackers/gitlab.md",
  ])
    assert.ok(
      src(file).includes(`contains("${rowMarkerPrefix}")`),
      `${file}'s row command does not search for ${rowMarkerPrefix}`,
    );
  // "none: …" in the Coarse state column is "none" on the page.
  const fineToCoarseState = Object.fromEntries(
    tableAfter(team, "### States and labels").map(([fine, coarse]) => [
      unquote(fine),
      coarse.startsWith("none") ? "none" : unquote(coarse),
    ]),
  );
  // The States and labels table whole: the coarse state cell and the headline, as written.
  const fineStateRows = Object.fromEntries(
    tableAfter(team, "### States and labels").map(([fine, coarse, headline]) => [
      unquote(fine),
      { coarse, headline },
    ]),
  );
  const operationRows = tableAfter(trackers, "# Tracker operations");
  const trackerOperations = Object.fromEntries(
    operationRows.map(([op, kind]) => [unquote(op), kind]),
  );
  const trackerOperationGives = Object.fromEntries(
    operationRows.map(([op, , gives]) => [unquote(op), gives]),
  );
  // Every code span of each bullet under "### Milestones", in order; ``…`` spans hold a backtick.
  const milestoneLines = team.slice(
    team.indexOf("### Milestones"),
    team.indexOf("\n## ", team.indexOf("### Milestones")),
  );
  const milestones = milestoneLines
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .flatMap((l) => [...l.matchAll(/``\s?(.+?)\s?``|`([^`]+)`/g)].map((m) => m[1] ?? m[2]));
  return {
    teamStates: [...cfg.TEAM_STATES],
    defaultTeamLabels: { ...cfg.DEFAULTS.team_labels },
    recentActivityDefault: cfg.DEFAULTS.recent_activity,
    trackerValues: [...cfg.TRACKERS],
    trackerHosts: { ...cfg.TRACKER_HOSTS },
    trackerOperations,
    trackerOperationGives,
    rowMarkerPrefix,
    fineToCoarseState,
    fineStateRows,
    milestones,
    teammateBlockerClass: rec.CAUSES["teammate-blocker"],
  };
}

test("every manifest fact equals its source", async () => {
  const facts = await factsFromSource();
  assert.deepEqual(
    Object.keys(MANIFEST).sort(),
    Object.keys(facts).sort(),
    "a manifest key has no source check here, or the reverse",
  );
  for (const key of Object.keys(MANIFEST)) {
    assert.deepEqual(
      MANIFEST[key],
      facts[key],
      `manifest ${key}: fix data.mjs and the page's prose`,
    );
  }
  assert.deepEqual(block(html, "team-run-board-manifest"), MANIFEST);
});

test("every GLOSSARY term the page cites is defined", () => {
  const glossary = src("GLOSSARY.md");
  const terms = [...html.matchAll(/GLOSSARY\.md \(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(terms.length > 0);
  assert.deepEqual(
    [...new Set(terms)].filter((t) => !glossary.includes(`**${t}**`)),
    [],
    "a GLOSSARY term the page names is not defined",
  );
});

test("the page loads nothing from the network", () => {
  // The citation-anchors block quotes cited lines as data and is never loaded; a URL elsewhere
  // needs a real host (`https://<repo>/…`, a placeholder the page explains, names none).
  const page = html.replace(
    /<script type="application\/json" id="citation-anchors">[\s\S]*?<\/script>/,
    "",
  );
  const urls = [...page.matchAll(/https?:\/\/[\w.-]+\.[a-z]{2,}[^\s"'<)]*/g)]
    .map((m) => m[0])
    .filter((u) => u !== "http://www.w3.org/2000/svg");
  assert.deepEqual(urls, []);
  assert.doesNotMatch(html, /<link\b|@import|\bfetch\(|\ssrc=/);
});
