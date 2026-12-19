// The Factory dashboard demo (scripts/dashboard-demo/factory.mjs): every fixture is read through
// the real `readModel()` and drawn by the real page, no `gh` call goes unanswered, and together
// the fixtures show every state the code can produce. The sets below come from the code where
// the code names them (FEED_KINDS, the budget sources, admissionOf()'s kinds), so a new kind fails
// here until a fixture shows it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BUDGET_SOURCE_CONFIG, BUDGET_SOURCE_OVERRIDE } from "../cli/src/factory/budget/budget.mjs";
import { ORCHESTRATE, WORKFLOW } from "../cli/src/factory/dashboard/model.mjs";
import { FEED_KINDS } from "../cli/src/factory/sweep/feed.mjs";
import {
  buildFactoryDemo,
  factoryScenarios,
  readFactoryScenario,
  renderFactoryScenario,
} from "./dashboard-demo/factory.mjs";

const scenarios = factoryScenarios();
const read = new Map(scenarios.map((f) => [f.scenario, readFactoryScenario(f)]));
const repoOf = (f) => read.get(f.scenario).state.model?.repos[f.repo] ?? null;
const repos = scenarios.map(repoOf).filter(Boolean);
const panels = repos.map((r) => r.panels);
const claims = panels.flatMap((p) => p.running.claims);
const checks = panels.flatMap((p) => p.running.checks);
const engines = panels.flatMap((p) => (p.budget.status === "ok" ? p.budget.engines : []));

/** What every scenario shows of a thing, as a set. */
const seen = (values) => new Set(values);
const missing = (want, got) => [...want].filter((w) => !got.has(w));
const covers = (want, got, what) =>
  assert.deepEqual(missing(want, got), [], `no scenario shows ${what}`);

/** The `kind` values `admissionOf()` returns, read from its source. */
const admissionKinds = () => {
  const src = readFileSync(
    new URL("../cli/src/factory/sweep/sweep-core.mjs", import.meta.url),
    "utf8",
  );
  const start = src.indexOf("export function admissionOf(");
  const body = src.slice(start, src.indexOf("\n}\n", start));
  return new Set([...body.matchAll(/kind: "([a-z-]+)"/g)].map((m) => m[1]));
};

/**
 * What the page's Actions run cell draws for a Claim: one value per branch of `runCell` in
 * page.mjs, a run's status crossed with its conclusion. No module exports this set.
 */
const runDisplay = (claim) => {
  if (claim.engine !== WORKFLOW) return "n/a";
  const r = claim.actionsRun;
  if (r == null) return "no run found";
  if (r.unread) return "unread";
  return r.status + (r.conclusion ? ` (${r.conclusion})` : "");
};

test("every fixture names its scenario, title, description and what it shows", () => {
  assert.ok(scenarios.length >= 5);
  const files = readdirSync(new URL("./fixtures/dashboard-demo/factory/", import.meta.url)).filter(
    (f) => f.endsWith(".json"),
  );
  assert.equal(scenarios.length, files.length);
  for (const f of scenarios) {
    assert.match(f.scenario, /^[a-z0-9-]+$/);
    assert.equal(f.repo, "demo-org/demo-repo", f.scenario);
    assert.ok(Number.isFinite(Date.parse(f.now)), f.scenario);
    assert.ok(f.title && f.description, f.scenario);
    assert.ok(
      f.shows.every((s) => typeof s === "string" && s.length > 0),
      f.scenario,
    );
  }
});

test("every scenario renders through readModel(), and every gh answer it cans is asked for", () => {
  for (const f of scenarios) {
    const { state, ghCalls } = read.get(f.scenario);
    if (state.model) {
      assert.equal(state.model.schema, "factory-dashboard/1", f.scenario);
      assert.deepEqual(Object.keys(state.model.repos), [f.repo], f.scenario);
    }
    // a canned answer nothing asks for is a fixture gone stale
    assert.deepEqual(
      Object.keys(f.gh ?? {}).filter((k) => !ghCalls.includes(k)),
      [],
      `${f.scenario}: canned gh answers never asked for`,
    );
    const { html, model } = renderFactoryScenario(f);
    assert.match(html, /^<!doctype html>/, f.scenario);
    assert.deepEqual(model, state.model, f.scenario);
  }
});

test("a gh call or a tracker read the fixture does not answer fails loudly", () => {
  const busy = scenarios.find((f) => f.scenario === "busy");
  const noUser = structuredClone(busy);
  delete noUser.gh["api user --jq .login"];
  assert.throws(() => readFactoryScenario(noUser), /uncanned gh call: gh api user/);
  const noControl = structuredClone(busy);
  delete noControl.tracker.readControl;
  assert.throws(() => readFactoryScenario(noControl), /uncanned tracker\.readControl\(\)/);
  const live = { ...structuredClone(busy), page: { mode: "live" } };
  delete live.gh["api user --jq .login"];
  assert.throws(() => readFactoryScenario(live), /uncanned/, "not turned into a stale page");
});

test("coverage: every feed kind", () => {
  covers(FEED_KINDS, seen(panels.flatMap((p) => p.feed.items.map((i) => i.kind))), "feed kind");
  assert.ok(
    panels.some((p) => p.feed.items.some((i) => i.at === null)),
    "a feed item with no time",
  );
  assert.ok(
    panels.some((p) => p.feed.items.length === 0),
    "an empty feed",
  );
});

test("coverage: every Actions run display state, linked and not", () => {
  covers(
    [
      "n/a",
      "no run found",
      "unread",
      "queued",
      "in_progress",
      "completed (success)",
      "completed (failure)",
    ],
    seen(claims.map(runDisplay)),
    "Actions run state",
  );
  const runs = claims.map((c) => c.actionsRun).filter((r) => r && !r.unread);
  assert.ok(
    runs.some((r) => r.url),
    "a run with its GitHub link",
  );
  assert.ok(
    runs.some((r) => r.url === null),
    "a run whose link is not GitHub's",
  );
});

test("coverage: Claims of both engines, overdue and not; pending checks overdue, not, and of unknown age", () => {
  covers([WORKFLOW, ORCHESTRATE], seen(claims.map((c) => c.engine)), "Claims of engine");
  covers([true, false], seen(claims.map((c) => c.overdue)), "Claim overdue");
  covers(["qa", "security"], seen(checks.map((c) => c.stage)), "pending check of Stage");
  covers([true, false], seen(checks.map((c) => c.overdue)), "pending check overdue");
  assert.ok(
    checks.some((c) => c.pendingSince === null),
    "a pending check whose status has no time",
  );
  assert.ok(
    panels.some((p) => !p.running.claims.length && !p.running.checks.length),
    "nothing running",
  );
});

test("coverage: every Kill switch value, and the Engine lease held, none, and identity unknown", () => {
  covers(
    ["true", "false", null],
    seen(panels.map((p) => p.running.workflow.killSwitch)),
    "Kill switch",
  );
  const leases = seen(
    panels.map(({ running: { orchestrate: o } }) =>
      o.lease ? "held" : o.identity ? "none" : "identity unknown",
    ),
  );
  covers(["held", "none", "identity unknown"], leases, "Engine lease");
});

test("coverage: the Specs panel with no spec, a spec with counts, a Spec plan and an unread spec", () => {
  const rows = panels.flatMap((p) => p.specs.specs);
  assert.ok(
    panels.some((p) => p.specs.specs.length === 0),
    "no open spec",
  );
  assert.ok(
    rows.some((r) => r.counts && r.subIssues > 0),
    "a spec with its sub-issues counted",
  );
  assert.ok(
    rows.some((r) => r.counts && r.subIssues === 0 && r.unread === null),
    "a Spec plan with no sub-issue yet",
  );
  assert.ok(
    rows.some((r) => r.counts === null && r.unread),
    "a spec whose sub-issues could not be read",
  );
  const counted = rows.find((r) => r.counts && r.subIssues > 0);
  covers(
    ["queued", "running", "merged", "closed", "other"],
    seen(
      Object.entries(counted.counts)
        .filter(([, n]) => n > 0)
        .map(([k]) => k),
    ),
    "a sub-issue bucket in the counted spec",
  );
});

test("coverage: the Daily cap none, normal and blocked, from either source, and every Stage answer", () => {
  covers(["none", "ok"], seen(panels.map((p) => p.budget.status)), "budget status");
  assert.ok(
    engines.some((e) => !e.blocked),
    "an engine not blocked",
  );
  assert.ok(
    engines.some((e) => /^the Daily cap is not readable/.test(e.blocked ?? "")),
    "an unreadable cap",
  );
  assert.ok(
    engines.some((e) => /^tokens spent today could not be read \(.+\)$/.test(e.blocked ?? "")),
    "a spend read that failed",
  );
  assert.ok(
    engines.some((e) => /Stage's token cap is not readable$/.test(e.blocked ?? "")),
    "an engine blocked by a Stage cap",
  );
  covers(
    [BUDGET_SOURCE_CONFIG, BUDGET_SOURCE_OVERRIDE],
    seen(engines.filter((e) => !e.blocked).map((e) => e.source)),
    "cap source",
  );
  const stages = engines.flatMap((e) => e.answer.stages);
  covers([true, false], seen(stages.map((s) => s.fits)), "Stage fits");
  // admissionOf()'s kinds: a per-Stage answer, and `blocked` the engine's whole answer
  covers(
    admissionKinds(),
    seen([...stages.map((s) => s.kind), ...engines.map((e) => e.answer.kind)]),
    "admissionOf() kind",
  );
  assert.ok(
    stages.some((s) => s.own === null),
    "a Stage cap shown as unreadable",
  );
  const answers = seen(
    engines
      .filter((e) => !e.blocked)
      .map((e) =>
        !e.answer.canStart ? "cannot start" : e.answer.stages.every((s) => s.fits) ? "all" : "some",
      ),
  );
  covers(["all", "some", "cannot start"], answers, "a new-Claim answer");
  assert.ok(
    engines.some((e) => !e.blocked && e.running.length > 0),
    "a running Stage",
  );
  assert.ok(
    engines.some((e) => !e.blocked && e.running.length === 0),
    "no running Stage",
  );
});

const ledgerOf = (scenario) =>
  repoOf(scenarios.find((f) => f.scenario === scenario)).panels.budget.engines;

test("the busy and cap-reached days show each engine's run ledger, and its foot adds up", () => {
  for (const scenario of ["busy", "cap-reached"]) {
    for (const e of ledgerOf(scenario).filter((x) => !x.blocked)) {
      assert.ok(e.runs.length > 0, `${scenario} ${e.engine}: finished runs`);
      assert.equal(
        e.runs.reduce((sum, r) => sum + r.total, 0),
        e.spent,
        `${scenario} ${e.engine}: the runs add up to spent`,
      );
      assert.equal(
        Object.values(e.kinds).reduce((sum, n) => sum + n, 0) + e.noSplit,
        e.spent,
        `${scenario} ${e.engine}: the kinds and no split add up to spent`,
      );
    }
  }
  const busy = ledgerOf("busy").flatMap((e) => e.runs);
  assert.ok(
    busy.some((r) => r.note === "no-total"),
    "an unknown total",
  );
  assert.ok(
    busy.some((r) => r.note === "no-agent"),
    "a QA run",
  );
  assert.ok(
    ledgerOf("busy").some((e) => e.running.length > 0),
    "running Stages with what they hold",
  );
});

test("the real demo days show each kind of split: API key, subscription, OpenAI, unreliable, none, edited", () => {
  const run = (scenario, engine, issue) =>
    ledgerOf(scenario)
      .find((e) => e.engine === engine)
      .runs.find((r) => r.issue === issue);
  assert.deepEqual(run("busy", "workflow", 90).split, {
    input: 100_000,
    cacheWrite: 100_000,
    cacheRead: 600_000,
    output: 50_000,
  });
  assert.deepEqual(
    [run("busy", "workflow", 90).credential, run("busy", "workflow", 91).credential],
    ["api-key", "subscription"],
  );
  assert.deepEqual(run("busy", "orchestrate", 95).split, {
    input: 2_800_000,
    cacheWrite: 0,
    cacheRead: 0,
    output: 300_000,
  });
  const unreliable = run("busy", "workflow", 94);
  assert.deepEqual(
    [unreliable.note, unreliable.split, unreliable.total],
    ["unreliable", null, 5_000_000],
  );
  const older = run("cap-reached", "workflow", 141);
  assert.deepEqual([older.note, older.split, older.total], ["no-split", null, 7_900_000]);
  const edited = run("cap-reached", "workflow", 142);
  assert.deepEqual(
    [edited.note, edited.split, edited.model, edited.total],
    ["no-total", null, null, 1_000_000],
  );
  for (const scenario of ["busy", "cap-reached"]) {
    for (const e of ledgerOf(scenario).filter((x) => !x.blocked)) {
      assert.ok(
        e.runs.some((r) => r.split),
        `${scenario} ${e.engine}: a split shows`,
      );
    }
  }
});

test("coverage: Analytics read, not read, and errored with and without an earlier read", () => {
  const analytics = panels.map((p) => p.analytics);
  assert.ok(analytics.includes(undefined), "no Analytics panel (not read)");
  const shown = analytics.filter(Boolean);
  assert.ok(
    shown.some((a) => !a.error && a.engines.length),
    "a good read",
  );
  assert.ok(
    shown.some((a) => a.error && a.stale && a.readAt === null && !a.engines.length),
    "a failed read with no earlier one",
  );
  assert.ok(
    shown.some((a) => a.error && a.stale && a.readAt && a.engines.length),
    "a failed read keeping the last good one",
  );
  const reports = shown.flatMap((a) => a.engines.map((e) => e.report));
  assert.ok(
    reports.some((r) => Object.keys(r.tiers).length > 1),
    "several Risk tiers",
  );
  assert.ok(
    reports.some((r) => r.warnings.length),
    "a report warning",
  );
  covers(
    [WORKFLOW, ORCHESTRATE],
    seen(shown.flatMap((a) => a.engines.map((e) => e.engine))),
    "Analytics of engine",
  );
});

test("coverage: warnings, and the server's states in both modes", () => {
  assert.ok(
    repos.some((r) => r.warnings.length),
    "a warning",
  );
  assert.ok(
    repos.some((r) => !r.warnings.length),
    "no warning",
  );
  const states = [...read.values()].map(({ state, mode }) =>
    [
      mode,
      state.model ? "model" : "no model",
      state.stale ? "stale" : "fresh",
      state.error ? "error" : "",
    ].join(" "),
  );
  covers(
    [
      "once model fresh ",
      "live model stale error",
      "live no model stale error",
      "live no model fresh ",
    ],
    seen(states),
    "page state",
  );
});

test("a title holding markup reaches the page as text", () => {
  const titled = scenarios.filter((f) =>
    repoOf(f)?.panels.running.claims.some((c) => c.title.includes("<b>markup</b>")),
  );
  assert.ok(titled.length, "a title holding <b>markup</b>");
  for (const f of titled) {
    const { html } = renderFactoryScenario(f);
    assert.ok(!html.includes("<b>markup</b>"), f.scenario);
    assert.ok(html.includes("\\u003cb>markup\\u003c/b>"), f.scenario);
  }
});

test("no page holds a token-like string, a form or an external file", () => {
  const TOKEN =
    /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16})|Bearer\s+\S{20,}|AGENT_KIT_DASHBOARD_TOKEN=/;
  for (const f of scenarios) {
    const { html } = renderFactoryScenario(f);
    assert.doesNotMatch(html, TOKEN, f.scenario);
    assert.ok(!/<form|<button|<input|<script src|<link /i.test(html), f.scenario);
  }
});

test("the build is byte-for-byte deterministic", () => {
  const a = mkdtempSync(join(tmpdir(), "factory-demo-"));
  const b = mkdtempSync(join(tmpdir(), "factory-demo-"));
  const first = buildFactoryDemo(a);
  const second = buildFactoryDemo(b);
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.map((e) => e.file),
    scenarios.map((f) => `factory/${f.scenario}.html`),
  );
  for (const entry of first) {
    assert.deepEqual(Object.keys(entry), ["file", "scenario", "title", "description", "shows"]);
    const one = readFileSync(join(a, entry.file));
    assert.ok(one.equals(readFileSync(join(b, entry.file))), entry.file);
  }
  for (const f of scenarios) {
    assert.equal(renderFactoryScenario(f).html, renderFactoryScenario(f).html, f.scenario);
  }
});

// Parsed only, never run: a template-literal escape slip once made the whole client script a
// SyntaxError, so a browser drew nothing while every text match still passed.
test("the page's client script parses", () => {
  for (const f of scenarios) {
    const { html } = renderFactoryScenario(f);
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    assert.doesNotThrow(() => new Function(script), f.scenario);
  }
});

test("a --once page makes one read, so a fixture cannot give it a second Analytics poll", () => {
  const twoPolls = scenarios.find((f) => (f.analytics?.polls.length ?? 0) > 1);
  assert.ok(twoPolls, "a fixture with two Analytics polls");
  assert.notEqual(twoPolls.page?.mode ?? "once", "once", `${twoPolls.scenario} is a live page`);
  const once = { ...twoPolls, page: { ...twoPolls.page, mode: "once" } };
  assert.throws(() => readFactoryScenario(once), /--once page makes one read/);
});

// Typical use beside each per-run cap, through the demo's real read path, under this
// repository's own config (8M Daily cap) and, for the warning, a 40M one.
const OWN_CONFIG = JSON.parse(
  readFileSync(new URL("../.github/factory/config.json", import.meta.url), "utf8"),
);
const typicalOf = (fixture) => {
  const budget = readFactoryScenario(fixture).state.model.repos[fixture.repo].panels.budget;
  return { budget, typical: budget.typical };
};
const typicalFixture = scenarios.find((f) => f.scenario === "typical-use");
const withConfig = (fixture, json) => ({
  ...fixture,
  tracker: { ...fixture.tracker, readFile: { json } },
});

test("typical use: the fixture's day runs under this repository's own caps", () => {
  assert.deepEqual(typicalFixture.tracker.readFile.json.limits, OWN_CONFIG.limits);
  assert.equal(typicalFixture.tracker.readFile.json.budget.daily_tokens, 8_000_000);
});

test("typical use: each Stage and each build size shows cap, median, runs and both shares", () => {
  const { typical } = typicalOf(typicalFixture);
  const row = (label) => typical.rows.find((r) => r.label === label);
  assert.deepEqual(
    typical.rows.map((r) => r.label),
    [
      "plan",
      "build s",
      "build m",
      "build l",
      "review",
      "review-respond",
      "security",
      "resolve",
      "ci-repair",
    ],
  );
  // The median of the 8 plan runs, one of a build m's four counted apart.
  assert.deepEqual(
    [row("plan").cap, row("plan").runs, row("plan").typical, row("plan").typicalShare],
    [1_000_000, 8, 730_000, 0.73],
  );
  assert.equal(row("plan").capShare, 0.125);
  assert.equal(row("build s").typical, 1_150_000);
  assert.equal(row("build m").typical, 2_050_000);
  assert.equal(row("build m").capShare, 0.5);
  assert.equal(row("review").typical, 360_000);
  assert.equal(row("security").typical, 1_500_000);
});

test("typical use: fewer than 3 runs is too few runs, and an unknown total is counted apart", () => {
  const { typical } = typicalOf(typicalFixture);
  const row = (label) => typical.rows.find((r) => r.label === label);
  for (const label of ["build l", "review-respond", "resolve"]) {
    assert.equal(row(label).tooFew, true, label);
    assert.equal(row(label).typical, null, label);
  }
  assert.equal(row("build l").runs, 1);
  // Build m has 4 runs; the one with no total is not in its 3, nor in its median.
  assert.deepEqual(
    [row("build m").runs, row("build m").unknown, row("build m").tooFew],
    [3, 1, false],
  );
});

test("typical use: one warning for the section under an 8M cap, none under 40M, from taskCapShare", () => {
  const { budget, typical } = typicalOf(typicalFixture);
  assert.equal(budget.engines.length, 2);
  assert.deepEqual(typical.warning, { tokens: 8_000_000, share: 1, typical: 4_640_000 });
  // Once for the section: the model gives the warning to no engine.
  assert.ok(budget.engines.every((e) => !("typical" in e) && !("warning" in e)));
  const big = structuredClone(OWN_CONFIG);
  big.budget.daily_tokens = 40_000_000;
  assert.equal(typicalOf(withConfig(typicalFixture, big)).typical.warning, null);
});

test("typical use: a read with no Analytics reader says it is not read, and never a zero", () => {
  const { typical } = typicalOf({ ...typicalFixture, analytics: undefined });
  assert.equal(typical.status, "unread");
  assert.equal("rows" in typical, false);
  // The warning needs only the caps, so it still shows.
  assert.equal(typical.warning.share, 1);
});
