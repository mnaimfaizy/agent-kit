// The setup handoff Explainer Page (docs/explainers/setup-handoff.html) against the tree, so it
// cannot go stale unnoticed. The page is built from docs/explainers/setup-handoff/; its README.md
// says how to fix each failure here.
//
//   the page is the build of its sources (no hand edit, no forgotten rebuild)
//   every `file:line` it cites still has the text its anchor records (anchors.json)
//   every fact in its manifest equals the constant it names
//   every manifest source's cited lines hold the constant it names
//   every GLOSSARY term it cites is defined
//   it loads nothing from the network, and the shipped page has no test hook
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { anchorProblems, ROOT } from "../docs/explainers/setup-handoff/anchors.mjs";
import { html, PAGE } from "../docs/explainers/setup-handoff/build.mjs";
import { MANIFEST } from "../docs/explainers/setup-handoff/data.mjs";

const SOURCES = "docs/explainers/setup-handoff";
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
      `If it changed, read the page's claim again and fix data.mjs, build.mjs or page.html (${SOURCES}/README.md).`,
  );
});

/** Each manifest key, read from the source it names. */
async function factsFromSource() {
  const carry = await imp("cli/src/stage/implement/carry.mjs");
  const implement = await imp("cli/src/stage/implement.mjs");
  const claudeCode = await imp("cli/src/harness/claude-code.mjs");
  const carryText = src("cli/src/stage/implement/carry.mjs");
  const sandboxText = src("cli/src/stage/implement/sandbox.mjs");
  // Not exported: the setup shell, the log tail and the path pattern are read as text.
  const shell = sandboxText.match(/const shell = name === "setup" \? "([^"]+)" : "bash";/);
  const tail = sandboxText.match(/const MAX_LOG_BYTES = ([\d_]+);/);
  const pattern = carryText.match(/^const PATH = \/(.+)\/;$/m);
  const exclude = carry.carryScript([]).match(/--exclude=(\S+)/);
  return {
    carryMaxBytes: carry.MAX_CARRY_BYTES,
    setupPathsRefusedSystem: [...carry.REFUSED_PATHS],
    setupPathsRefusedInHome: [...carry.REFUSED_IN_HOME],
    carryExcludes: exclude ? exclude[1] : "not found in carryScript",
    setupShell: shell ? shell[1] : "not found in sandbox.mjs",
    setupLogTailBytes: tail ? Number(tail[1].replaceAll("_", "")) : null,
    setupPathPattern: pattern ? pattern[1] : "not found in carry.mjs",
    implementResultMaxBytes: implement.MAX_RESULT_BYTES,
    implementBundleMaxBytes: implement.MAX_BUNDLE_BYTES,
    implementResultPath: implement.RESULT_PATH,
    implementPromptPath: implement.PROMPT_PATH,
    claudeCodeWebTools: [...claudeCode.WEB_TOOLS],
    claudeCodeTools: [...claudeCode.TOOLS],
    // The lists the adapter's plan hands the Launcher (the sandbox models its restore with them).
    claudeCodeInstructionFiles: [...claudeCode.claudeCode({}).instructionFiles],
    claudeCodeCheckoutConfig: [...claudeCode.claudeCode({}).checkoutConfig],
  };
}

test("every manifest fact equals its source", async () => {
  const facts = await factsFromSource();
  const { sources, ...claims } = MANIFEST;
  assert.deepEqual(
    Object.keys(claims).sort(),
    Object.keys(facts).sort(),
    "a manifest key has no source check here, or the reverse",
  );
  assert.deepEqual(
    Object.keys(sources).sort(),
    Object.keys(claims).sort(),
    "every manifest fact names its source",
  );
  for (const key of Object.keys(claims)) {
    assert.deepEqual(claims[key], facts[key], `manifest ${key}: fix data.mjs and the page's prose`);
  }
  assert.deepEqual(block(html, "setup-handoff-manifest"), MANIFEST);
});

// The sandbox builds its path check from the manifest's pattern: it must be the source's.
test("the manifest's path pattern accepts and refuses what setupPathsOf does", async () => {
  const carry = await imp("cli/src/stage/implement/carry.mjs");
  const re = new RegExp(MANIFEST.setupPathPattern);
  const syntaxOk = (p) => {
    const r = carry.setupPathsOf(p);
    return !("error" in r) || !r.error.startsWith("--setup-paths takes");
  };
  for (const p of [
    "/root/.cache/ms-playwright",
    "/opt/flutter",
    "/usr",
    "/a b",
    "a/b",
    "/",
    "/x//y",
  ])
    assert.equal(re.test(p), syntaxOk(p), p);
});

// An anchor only records what a line says, so an anchor written from a wrong line keeps a wrong
// citation green. Where a manifest source names its constant, the cited lines must hold it.
test("every manifest source cites the line that holds its constant", () => {
  const wrong = [];
  for (const [key, source] of Object.entries(MANIFEST.sources)) {
    const m = /^(\S+):(\d+)(?:-(\d+))?(?: (\w+))?$/.exec(source);
    assert.ok(m, `manifest source ${key} is not "path:line[-line] [CONSTANT]": ${source}`);
    const [, file, start, end, name] = m;
    const cited = src(file)
      .split(/\r?\n/)
      .slice(Number(start) - 1, Number(end ?? start))
      .join("\n");
    const want = name ?? (typeof MANIFEST[key] === "string" ? MANIFEST[key] : null);
    if (want === null) continue;
    if (!cited.includes(want)) wrong.push(`${key}: ${source}`);
  }
  assert.deepEqual(wrong, [], "a manifest source cites a line that does not hold its constant");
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

test("the shipped page has no test hook", () => {
  assert.doesNotMatch(html, /__explainer/);
});
