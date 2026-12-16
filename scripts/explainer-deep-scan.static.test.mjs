// The Deep scan Explainer Page (docs/explainers/deep-scan.html) against the tree, so it cannot go
// stale unnoticed. The page is built from docs/explainers/deep-scan/; its README.md says how to
// fix each failure here.
//
//   the page is the build of its sources (no hand edit, no forgotten rebuild)
//   every `file:line` it cites still has the text its anchor records (anchors.json)
//   every fact in its manifest equals the constant or file value it names
//   every GLOSSARY term it cites is defined, and it loads nothing from the network
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { anchorProblems, ROOT } from "../docs/explainers/deep-scan/anchors.mjs";
import { html, PAGE } from "../docs/explainers/deep-scan/build.mjs";
import { MANIFEST } from "../docs/explainers/deep-scan/data.mjs";

const SOURCES = "docs/explainers/deep-scan";
const src = (file) => readFileSync(join(ROOT, file), "utf8");
const imp = (file) => import(pathToFileURL(join(ROOT, file)).href);
const block = (page, id) => {
  const open = `<script type="application/json" id="${id}">`;
  const at = page.indexOf(open);
  assert.notEqual(at, -1, `the page has no ${id} block`);
  return JSON.parse(page.slice(at + open.length, page.indexOf("</script>", at)));
};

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

/** The backtick-quoted values on the one line of `text` that starts with `prefix`. */
function quotedOnLine(text, prefix) {
  const line = text.split(/\r?\n/).find((l) => l.startsWith(prefix));
  assert.ok(line, `no line starting ${JSON.stringify(prefix)}`);
  return [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}

/** Each manifest key, read from the source it names. */
async function factsFromSource() {
  const limits = await imp("cli/src/deep-scan/limits.mjs");
  const lifecycle = await imp("cli/src/deep-scan/lifecycle.mjs");
  const agent = await imp("cli/src/deep-scan/agent.mjs");
  const recipe = await imp("cli/src/deep-scan/recipe.mjs");
  // SETUP_ORDER is not exported: read it from its declaration.
  const setupOrder = JSON.parse(
    src("cli/src/deep-scan/lifecycle.mjs").match(/const SETUP_ORDER = (\[[^\]]*\]);/)[1],
  );
  // The reusable workflow's four limit inputs, each `default:` under its name.
  const wf = src(".github/workflows/deep-scan-reusable.yml");
  const input = (name) =>
    Number(wf.match(new RegExp(`\\n {6}${name}:\\n(?: {8}.*\\n)*? {8}default: (\\d+)`))[1]);
  // The `Reproduced:` line of the `deep` additions: `yes | no | not attempted`.
  const reproduced = src("skills/security-audit/report-format.md")
    .split(/\r?\n/)
    .find((l) => l.startsWith("- **Reproduced:**") && l.includes("not attempted"))
    .replace(/^- \*\*Reproduced:\*\* /, "")
    .split(" | ");
  // The bullets of SKILL.md's `## Evidence classes` section.
  const evidenceSection = src("skills/security-audit/SKILL.md").split(/^## Evidence classes$/m)[1];
  const evidence = [...evidenceSection.split(/^## /m)[0].matchAll(/^- `([a-z-]+)`: /gm)].map(
    (m) => m[1],
  );
  return {
    deepScanSetupOrder: setupOrder,
    deepScanDefaultLimits: { ...limits.DEFAULT_LIMITS },
    verificationRunLimits: { ...limits.VERIFY_LIMITS },
    ciWorkflowLimitDefaults: {
      setup_minutes: input("setup_minutes"),
      scan_minutes: input("scan_minutes"),
      max_turns: input("max_turns"),
      max_tokens: input("max_tokens"),
    },
    ciPhaseCapMinutes: Number(wf.match(/^\s*MAX_PHASE_MINUTES=(\d+)\s*$/m)[1]),
    ciJobTimeoutMinutes: Number(wf.match(/^ {4}timeout-minutes: (\d+)\s*$/m)[1]),
    deepScanStoppedExit: limits.STOPPED_EXIT,
    deepScanStoppedValues: [limits.WALL_CLOCK, limits.TURNS, limits.TOKENS],
    sandboxPaths: {
      workspace: lifecycle.WORKSPACE,
      grounding: lifecycle.GROUNDING_DIR,
      report: lifecycle.REPORT_PATH,
      brief: agent.BRIEF_PATH,
    },
    defaultThreatPackPaths: { ...agent.DEFAULT_THREAT_PACK },
    defaultScanRecipePath: recipe.DEFAULT_RECIPE_PATH,
    scanRecipeFields: [...recipe.RECIPE_FIELDS],
    skillFilesHandedIn: [...agent.SKILL_FILES],
    ledgerStatusValues: quotedOnLine(
      src("examples/threat-pack/findings-ledger.md"),
      "Status values:",
    ),
    reproducedValues: reproduced,
    evidenceClasses: evidence,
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
  assert.deepEqual(block(html, "deep-scan-manifest"), MANIFEST);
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
  const urls = [...html.matchAll(/https?:\/\/[^\s"'<)]+/g)]
    .map((m) => m[0])
    .filter((u) => u !== "http://www.w3.org/2000/svg");
  assert.deepEqual(urls, []);
  assert.doesNotMatch(html, /<link\b|@import|\bfetch\(|\ssrc=/);
});
