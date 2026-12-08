// The Launcher sandbox Explainer Page (docs/explainers/launcher-sandbox.html) against the tree,
// so it cannot go stale unnoticed. The page is built from docs/explainers/launcher-sandbox/;
// its README.md says how to fix each failure here.
//
//   the page is the build of its sources (no hand edit, no forgotten rebuild)
//   every `file:line` it cites still has the text its anchor records (anchors.json)
//   every fact in its manifest equals the constant it names
//   every manifest source's cited lines hold the constant it names
//   it loads nothing from the network
//   the shipped page has no test hook (window.__explainer)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { anchorProblems, ROOT } from "../docs/explainers/launcher-sandbox/anchors.mjs";
import { html, PAGE } from "../docs/explainers/launcher-sandbox/build.mjs";
import { MANIFEST } from "../docs/explainers/launcher-sandbox/data.mjs";

const SOURCES = "docs/explainers/launcher-sandbox";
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
  const preflight = await imp("cli/src/deep-scan/preflight.mjs");
  const docker = await imp("cli/src/deep-scan/docker-driver.mjs");
  const runtime = await imp("cli/src/deep-scan/runtime.mjs");
  const workspace = await imp("cli/src/stage/workspace.mjs");
  const carry = await imp("cli/src/stage/implement/carry.mjs");
  const proxy = await imp("cli/src/model-proxy/core.mjs");
  const responder = await imp(".github/agent-review-response/review-response.mjs");
  // Not exported: the publish script's bundle cap, and the sandbox's name.
  const bundleCap = src(".github/agent-runtime/implement-publish.mjs").match(
    /const MAX_BUNDLE_BYTES = (\d+) \* 1024 \* 1024;/,
  );
  const name = src("cli/src/deep-scan/docker-driver.mjs").match(
    /const name = `([a-z-]+)\$\{id\}`;/,
  );
  const { major, minor, patch } = runtime.MIN_SBX;
  return {
    githubTokenVarsRefused: [...preflight.GITHUB_TOKEN_VARS],
    isolatedNetworkOptions: [...docker.ISOLATED_OPTIONS],
    minSbxVersion: `${major}.${minor}.${patch}`,
    minDockerEngineForVmRuntimes: `${runtime.MIN_DOCKER_ENGINE.major}.${runtime.MIN_DOCKER_ENGINE.minor}`,
    workspaceCopyMaxBytes: workspace.MAX_WORKSPACE_BYTES,
    untrackedCopyMaxBytes: workspace.MAX_UNTRACKED_BYTES,
    setupCarryMaxBytes: carry.MAX_CARRY_BYTES,
    modelProxyMaxInFlight: proxy.MAX_IN_FLIGHT,
    resourceLabel: docker.LABEL,
    sandboxNamePrefix: name ? name[1] : "not found in docker-driver.mjs",
    publishBundleMaxBytes: bundleCap ? Number(bundleCap[1]) * 1024 * 1024 : null,
    publishBundleMaxCommits: responder.MAX_ROUND_COMMITS,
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
  assert.deepEqual(block(html, "launcher-sandbox-manifest"), MANIFEST);
});

// An anchor only records what a line says, so an anchor written from a wrong line keeps a wrong
// citation green. Where a manifest source names its constant, the cited lines must hold it.
test("every manifest source cites the line that holds its constant", () => {
  const wrong = [];
  for (const [key, source] of Object.entries(MANIFEST.sources)) {
    const m = /^(\S+):(\d+)(?:-(\d+))?(?: (\w+))?$/.exec(source);
    assert.ok(m, `manifest source ${key} is not "path:line[-line] [CONSTANT]": ${source}`);
    const [, file, start, end, name] = m;
    if (!name) continue;
    const cited = src(file)
      .split(/\r?\n/)
      .slice(Number(start) - 1, Number(end ?? start))
      .join("\n");
    if (!new RegExp(String.raw`\b${name}\b`).test(cited)) wrong.push(`${key}: ${source}`);
  }
  assert.deepEqual(wrong, [], "a manifest source cites a line that does not hold its constant");
});

test("the page loads nothing from the network", () => {
  const urls = [...html.matchAll(/https?:\/\/[^\s"'<)]+/g)]
    .map((m) => m[0])
    // The SVG namespace, and the address a predict checkpoint asks about.
    .filter((u) => u !== "http://www.w3.org/2000/svg" && u !== "https://api.github.com");
  assert.deepEqual(urls, []);
  assert.doesNotMatch(html, /<link\b|@import|\bfetch\(|\ssrc=/);
});

test("the shipped page has no test hook", () => {
  assert.doesNotMatch(html, /__explainer/);
});
