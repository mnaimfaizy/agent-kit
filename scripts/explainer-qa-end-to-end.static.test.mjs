// The QA end-to-end Explainer Page (docs/explainers/qa-end-to-end.html) against the tree, so it
// cannot go stale unnoticed. The page is built from docs/explainers/qa-end-to-end/; its README.md
// says how to fix each failure here.
//
//   the page is the build of its sources (no hand edit, no forgotten rebuild)
//   every `file:line` it cites still has the text its anchor records (anchors.json)
//   every fact in its manifest equals the constant it names
//   every GLOSSARY term it cites is defined, and it loads nothing from the network
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { anchorProblems, ROOT } from "../docs/explainers/qa-end-to-end/anchors.mjs";
import { html, PAGE } from "../docs/explainers/qa-end-to-end/build.mjs";
import { MANIFEST } from "../docs/explainers/qa-end-to-end/data.mjs";

const SOURCES = "docs/explainers/qa-end-to-end";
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

/** Each manifest key, read from the export that defines it. */
async function factsFromSource() {
  const plan = await imp("skills/qa-plan/adapter.mjs");
  const web = await imp("skills/manual-qa/web.mjs");
  const storyboard = await imp("skills/manual-qa/storyboard.mjs");
  const report = await imp("skills/manual-qa/report.mjs");
  const checks = await imp("cli/src/factory/checks/qa.mjs");
  const decide = await imp("cli/src/factory/qa/decide.mjs");
  // The shared-files contract is a test file; its list is read as text, not imported.
  const shared = src("scripts/qa-shared-files-contract.static.test.mjs").match(
    /const SHARED = (\[[^\]]*\]);/,
  )[1];
  const example = JSON.parse(src("examples/factory/factory-config.json"));
  return {
    planFormatsRead: [...plan.FORMATS],
    planFormatWritten: plan.FORMAT,
    planSharedFiles: JSON.parse(shared),
    planSurfaces: [...plan.SURFACES],
    planObservesValues: [...plan.OBSERVES],
    planCaptureValues: [...plan.CAPTURES],
    reportDefaultPlaces: [...plan.DEFAULT_PLACES],
    reportDefaultHoldingPlaces: [...plan.DEFAULT_HOLDS],
    webDriverActions: Object.keys(web.ACTIONS),
    webStepRecordKeys: [...web.STEP_KEYS],
    videoSessionKinds: [...storyboard.SESSION_KINDS],
    reportResults: [...report.RESULTS],
    reportHeadlines: Object.values(report.HEADLINES),
    reportMarker: report.REPORT_MARKER,
    factoryReportMarker: checks.QA_REPORT_MARKER,
    factoryQaRuleKey: decide.QA_RULE_KEY,
    factoryHeldPlace: decide.QA_PLACE,
    factoryQaStatusContext: checks.QA_CONTEXT,
    newConsumerAppPaths: example.qa.app_paths,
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
  assert.deepEqual(block(html, "qa-end-to-end-manifest"), MANIFEST);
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
  // The citation-anchors block quotes cited lines and is never loaded (scripts/check-explainer.mjs).
  const page = html.replace(
    /<script type="application\/json" id="citation-anchors">[\s\S]*?<\/script>/,
    "",
  );
  const urls = [...page.matchAll(/https?:\/\/[^\s"'<)]+/g)]
    .map((m) => m[0])
    .filter((u) => u !== "http://www.w3.org/2000/svg");
  assert.deepEqual(urls, []);
  assert.doesNotMatch(html, /<link\b|@import|\bfetch\(|\ssrc=/);
});
