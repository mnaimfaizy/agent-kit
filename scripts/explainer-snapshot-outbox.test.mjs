// The Snapshot and Outbox Explainer Page (docs/explainers/snapshot-outbox.html) against the tree,
// so it cannot go stale unnoticed. The page is built from docs/explainers/snapshot-outbox/; its
// README.md says how to fix each failure here.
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

import { anchorProblems, ROOT } from "../docs/explainers/snapshot-outbox/anchors.mjs";
import { html, PAGE } from "../docs/explainers/snapshot-outbox/build.mjs";
import { MANIFEST } from "../docs/explainers/snapshot-outbox/data.mjs";

const SOURCES = "docs/explainers/snapshot-outbox";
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
  const write = await imp("cli/src/factory/snapshot/write.mjs");
  const factory = await imp("cli/src/factory/build/factory.mjs");
  const stage = await imp("cli/src/stage/build.mjs");
  const check = await imp("cli/src/factory/outbox/check.mjs");
  const rulings = await imp("cli/src/factory/outbox/rulings.mjs");
  const pull = await imp("cli/src/factory/build/pull-request.mjs");
  // run/command.mjs starts the whole engine's imports; its two poll constants are read as text.
  const run = src("cli/src/factory/run/command.mjs");
  const ms = (name) =>
    Number(run.match(new RegExp(`export const ${name} = ([0-9_]+);`))[1].replace(/_/g, ""));
  return {
    snapshotVersion: write.SNAPSHOT_VERSION,
    snapshotTextCaps: { ...write.CAPS },
    buildPumpMs: factory.BUILD_PUMP_MS,
    refusalWindowPumps: factory.REFUSAL_SWEEPS,
    resultExitGraceMs: factory.EXIT_GRACE_MS,
    liveLinkPumpMs: stage.PUMP_MS,
    engineSweepDefaultMs: ms("DEFAULT_POLL_MS"),
    engineSweepMinMs: ms("MIN_POLL_MS"),
    outboxFileBytes: stage.MAX_OUTBOX_FILE_BYTES,
    outboxTotalBytes: stage.MAX_OUTBOX_BYTES,
    snapshotBytes: stage.MAX_SNAPSHOT_BYTES,
    snapshotBundlesBytes: stage.MAX_SNAPSHOT_BUNDLES_BYTES,
    outboxKinds: [...check.OUTBOX_KINDS],
    outboxResults: [...check.RESULTS],
    outboxTextCaps: { ...check.OUTBOX_CAPS },
    maxRunningDelegations: check.MAX_DELEGATIONS,
    maxResultQuestions: check.MAX_QUESTIONS,
    rulingIdPattern: rulings.RULING_ID.source,
    maxRulingOptions: rulings.MAX_RULING_OPTIONS,
    maxRulingEvidence: rulings.MAX_RULING_EVIDENCE,
    maxRulingsRendered: rulings.MAX_RULINGS,
    sandboxSnapshotPath: stage.SNAPSHOT_PATH,
    sandboxSnapshotsDir: stage.SNAPSHOTS_DIR,
    sandboxOutboxPath: stage.OUTBOX_PATH,
    factoryPullTitleChars: pull.PR_TITLE_CAP,
    factoryPullBodyChars: pull.PR_BODY_CAP,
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
  assert.deepEqual(block(html, "snapshot-outbox-manifest"), MANIFEST);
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
