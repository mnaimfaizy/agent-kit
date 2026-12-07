#!/usr/bin/env node
// The dashboard demo: every state of the Factory dashboard and of the Orchestrate pages (the
// past-runs dashboard and the run board), rendered by the real code from the committed fixtures
// under `scripts/fixtures/dashboard-demo/`. Nothing reaches GitHub or a sink, and no clock is
// read, so the same fixtures always give the same pages.
//
//   npm run demo:dashboards            # writes tmp/dashboard-demo/, prints the index's link
//   node scripts/dashboard-demo.mjs --out <dir>   # replaces index.html, factory/ and orchestrate/
//                                                 # in <dir>, and touches nothing else there
//
// Change a page, run this, and open the index: each scenario says what it shows.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildFactoryDemo } from "./dashboard-demo/factory.mjs";
import { buildOrchestrateDemo } from "./dashboard-demo/orchestrate.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_OUT = join(ROOT, "tmp", "dashboard-demo");

const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The index page: one section per dashboard, one row per scenario, with what it shows. */
export function renderIndex(groups) {
  const section = ({ title, about, scenarios }) => `
<section>
<h2>${esc(title)}</h2>
<p class="muted">${esc(about)}</p>
<table>
<thead><tr><th>Scenario</th><th>What it is</th><th>Shows</th></tr></thead>
<tbody>
${scenarios
  .map(
    (s) =>
      `<tr><td><a href="${esc(s.file)}">${esc(s.title)}</a></td><td>${esc(s.description)}</td><td><ul>${s.shows
        .map((x) => `<li>${esc(x)}</li>`)
        .join("")}</ul></td></tr>`,
  )
  .join("\n")}
</tbody>
</table>
</section>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dashboard demo</title>
<style>
:root { color-scheme: light dark; }
body { font: 14px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 72rem; padding: 1rem 16px 3rem; }
.muted { opacity: .75; } table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: .35rem .6rem; border-bottom: 1px solid #8884; }
ul { margin: 0; padding-left: 1.1rem; }
</style>
</head>
<body>
<h1>Dashboard demo</h1>
<p class="muted">Every page here is rendered by the real dashboard code from the fixtures in <code>scripts/fixtures/dashboard-demo/</code>. Rebuild with <code>npm run demo:dashboards</code>.</p>
${groups.map(section).join("\n")}
</body>
</html>
`;
}

/** What the demo writes in its folder, and the only things it removes there before a build. */
export const OWNED = ["index.html", "factory", "orchestrate"];

/**
 * Builds both demos into `outDir` and returns the index's path. Only the demo's own entries
 * (`OWNED`) are replaced; anything else in the folder is left as it is.
 */
export async function buildDemo(outDir = DEFAULT_OUT) {
  mkdirSync(outDir, { recursive: true });
  for (const entry of OWNED) rmSync(join(outDir, entry), { recursive: true, force: true });
  const groups = [
    {
      title: "Factory dashboard",
      about:
        "agent-kit factory dashboard: what is running now, the Daily cap, recent pauses, refusals and escalations, and analytics. Each scenario is one tracker read through readModel().",
      scenarios: await buildFactoryDemo(outDir),
    },
    {
      title: "Orchestrate: past-runs dashboard and run board",
      about:
        "/orchestrate --dashboard over Run Records derived from the fixture run folders, and each run folder's live board.",
      scenarios: await buildOrchestrateDemo(outDir),
    },
  ];
  const index = join(outDir, "index.html");
  writeFileSync(index, renderIndex(groups));
  return index;
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const args = process.argv.slice(2);
  let out = DEFAULT_OUT;
  if (args.length === 2 && args[0] === "--out") out = resolve(args[1]);
  else if (args.length) {
    process.stderr.write(
      "usage: node scripts/dashboard-demo.mjs [--out <dir>] (replaces index.html, factory/ and orchestrate/ in <dir>, and nothing else)\n",
    );
    process.exit(2);
  }
  const index = await buildDemo(out);
  process.stdout.write(`${pathToFileURL(index).href}\n`);
}
