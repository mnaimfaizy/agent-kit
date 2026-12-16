// The Factory lifecycle Explainer Page (docs/explainers/factory-lifecycle.html) against the
// tree, so it cannot go stale unnoticed. The page is built from docs/explainers/factory-lifecycle/;
// its README.md says how to fix each failure here.
//
//   the page is the build of its sources (no hand edit, no forgotten rebuild)
//   every `file:line` it cites still has the text its anchor records (anchors.json)
//   every fact in its manifest equals the constant or config value it names
//   every GLOSSARY term it cites is defined, and it loads nothing from the network
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { anchorProblems, ROOT } from "../docs/explainers/factory-lifecycle/anchors.mjs";
import { html, PAGE } from "../docs/explainers/factory-lifecycle/build.mjs";
import { MANIFEST } from "../docs/explainers/factory-lifecycle/data.mjs";

const SOURCES = "docs/explainers/factory-lifecycle";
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

/** Each manifest key, read from the source it names. */
async function factsFromSource() {
  const arr = (text, name) =>
    JSON.parse(
      text
        .match(new RegExp(name + String.raw` = Object\.freeze\((\[[\s\S]*?\])\)`))[1]
        .replace(/,\s*\]/, "]"),
    );
  const st = src("cli/src/factory/sweep/states.mjs");
  const gateCore = src("cli/src/factory/gate/gate-core.mjs");
  const cfg = JSON.parse(src(".github/factory/config.json"));
  const example = JSON.parse(src("examples/factory/factory-config.json"));
  const rel = await imp("cli/src/factory/claims/release.mjs");
  const ro = await imp("cli/src/factory/report/rollout.mjs");
  const gs = await imp("cli/src/factory/report/gate-section.mjs");
  const bu = await imp("cli/src/factory/budget/budget.mjs");
  const fa = await imp("cli/src/factory/report/facts.mjs");
  const me = await imp("cli/src/factory/report/metrics.mjs");
  const rc = await imp("cli/src/factory/report/command.mjs");
  // The closed refusal list as checks/refusal.mjs's header writes it; `<secret input name>` is
  // `<secret>` on the page.
  const refusals = [
    ...src("cli/src/factory/checks/refusal.mjs").matchAll(
      /^\/\/ {3}(credential:<secret|[a-z]+-[a-z]+(?= )|harness:<name>)/gm,
    ),
  ].map((m) => (m[1] === "credential:<secret" ? "credential:<secret>" : m[1]));
  const branch = st.match(/`factory\/\$\{(\w+)\}\/attempt-\$\{(\w+)\}`/);
  return {
    factoryStates: arr(st, "STATES"),
    runningStates: arr(st, "RUNNING_STATES"),
    heldStates: arr(st, "HELD_STATES"),
    pausedLabel: st.match(/PAUSED_LABEL = "([^"]+)"/)[1],
    readyLabel: st.match(/READY_LABEL = "([^"]+)"/)[1],
    stageCheckContexts: [
      ...src("cli/src/factory/checks/stage-check.mjs").matchAll(/: "(factory\/[a-z]+)"/g),
    ].map((m) => m[1]),
    guardedPaths: [...(await imp("cli/src/factory/gate/guarded.mjs")).GUARDED_PATHS],
    mergeModes: arr(gateCore, "MERGE_MODES"),
    gateDecisions: [...gateCore.matchAll(/^\/\/ {3}\{ decision: "([a-z-]+)"/gm)].map((m) => m[1]),
    codeDefaultPlanApproval: st.match(/plan_approval: "([a-z]+)"/)[1],
    invalidConfigPlanApproval: src("cli/src/factory/decision/plan.mjs").match(
      /UNREADABLE\) return \{ value: "([a-z]+)"/,
    )[1],
    agentKitConfigPlanApproval: cfg.plan_approval,
    exampleConfigPlanApproval: example.plan_approval,
    codeDefaultMergeMode: st.match(/merge: Object\.freeze\(\{ mode: "([a-z]+)"/)[1],
    agentKitConfigMergeMode: cfg.merge.mode,
    exampleConfigMergeMode: example.merge.mode,
    autoTiers: cfg.merge.auto_tiers,
    maxRunning: cfg.max_running,
    maxAttempts: cfg.max_attempts,
    claimGraceMinutes: Number(st.match(/CLAIM_GRACE_MINUTES = (\d+)/)[1]),
    dispatcherCron: src(".github/workflows/factory-dispatcher.yml").match(/cron: "([^"]+)"/)[1],
    // `factory/${issue}/attempt-${attempt}` in the source is written with <issue> and <n> on the page.
    buildBranchPattern: branch ? "factory/<issue>/attempt-<n>" : "not found in states.mjs",
    refusableStages: JSON.parse(
      src("cli/src/factory/sweep/refusal-pause.mjs")
        .match(/REFUSABLE_STAGES = Object\.freeze\((\[[^\]]*\])\)/)[1]
        .replace(/,\s*\]$/, "]"),
    ),
    refusalValues: refusals,
    releaseOutcomes: [...rel.OUTCOMES],
    releaseReasons: Object.keys(rel.REASONS),
    rolloutPhases: JSON.parse(JSON.stringify(ro.PHASES)),
    stagedBar: { ...ro.STAGED_BAR },
    shadowBar: { ...gs.SHADOW_BAR },
    gateTiers: [...gs.GATE_TIERS],
    budgetThresholdsPercent: [...bu.BUDGET_THRESHOLDS],
    agentKitConfigDailyTokens: cfg.budget.daily_tokens,
    reportRevertDays: fa.REVERT_DAYS,
    reportDefaultWindow: `${rc.parseSince(undefined)}d`,
    reportMetrics: Object.keys(me.metricsOf([], 0)),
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
  assert.deepEqual(block(html, "factory-lifecycle-manifest"), MANIFEST);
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
