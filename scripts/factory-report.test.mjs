// `agent-kit factory report` (#518): the six metrics, the gate section and the
// Rollout phase check, over tracker fixtures (scripts/fixtures/factory/report/),
// and over the sweep core's own fixtures to show they share one shape. Nothing
// reaches GitHub: the reads run over a fake `gh`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { buildReport, REPORT_SCHEMA } from "../cli/src/factory/report/build.mjs";
import { runFactoryReport, parseSince } from "../cli/src/factory/report/command.mjs";
import { bare, taskFacts } from "../cli/src/factory/report/facts.mjs";
import { gateSection, SHADOW_BAR } from "../cli/src/factory/report/gate-section.mjs";
import { median, percentile } from "../cli/src/factory/report/metrics.mjs";
import { issueOf, readTracker } from "../cli/src/factory/report/reads.mjs";
import { matchPhase, PHASES } from "../cli/src/factory/report/rollout.mjs";
import { renderText } from "../cli/src/factory/report/render.mjs";

const FIXTURES = new URL("./fixtures/factory/report/", import.meta.url).pathname;
const SWEEP = new URL("./fixtures/factory/sweep/", import.meta.url).pathname;
const BOT = "github-actions[bot]";
const load = (name) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
const report = (fixture, extra = {}, read = {}) =>
  buildReport(
    { ...fixture.read, ...read },
    { repo: "o/r", identity: BOT, now: Date.parse(fixture.now), days: fixture.days, ...extra },
  );

test("median and percentile are the usual ones", () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([4, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 10]), 3); // mean of 2 and 3, rounded
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  assert.equal(percentile([7], 0.9), 7);
  assert.equal(percentile([], 0.9), null);
});

test("the six metrics, over the tasks that reached a terminal state in the window", () => {
  const fx = load("metrics-by-tier-and-path");
  const r = report(fx);
  assert.equal(r.schema, REPORT_SCHEMA);
  // #5 closed in September: outside the 30 days.
  assert.equal(r.overall.terminal, 5);
  assert.equal(r.overall.merged, 4);
  assert.equal(r.overall.merge_rate, 0.8);
  // #1 and #4 each have one build and no failed Stage check; #2 built twice, #3 never, #6 had a failed check.
  assert.deepEqual(r.overall.first_pass, { tasks: 2, rate: 0.4 });
  // Merged tasks' lead times, in seconds: 36000, 43200, 86400, 86400.
  assert.deepEqual(r.overall.lead_time_seconds, {
    tasks: 4,
    unknown: 0,
    median: 64800,
    p90: 86400,
  });
  // #2 and #3 each entered needs-decision.
  assert.deepEqual(r.overall.escalation, { tasks: 2, rate: 0.4 });
  assert.deepEqual(r.overall.revert, { merged: 4, reverted: 1, rate: 0.25, window_open: 3 });
  assert.deepEqual(r.overall.tokens, { merged_tasks: 4, median: 1200, total: 3003800 });
});

test("the metrics are shown by Risk tier, a task with no plan in its own bucket", () => {
  const r = report(load("metrics-by-tier-and-path"));
  assert.deepEqual(
    Object.fromEntries(Object.entries(r.tiers).map(([t, m]) => [t, [m.terminal, m.merged]])),
    { low: [3, 3], medium: [1, 0], high: [1, 1], unplanned: [0, 0] },
  );
  assert.equal(r.tiers.medium.merge_rate, 0);
  assert.equal(r.tiers.unplanned.merge_rate, null, "no tasks is no rate, not zero");
  assert.equal(r.tiers.high.revert.rate, 1);
});

test("revert rate and lead time are also shown by merge path", () => {
  const r = report(load("metrics-by-tier-and-path"));
  assert.equal(r.merge_paths.person.merged, 3);
  assert.equal(r.merge_paths.gate.merged, 1);
  assert.equal(r.merge_paths.person.revert.reverted, 0);
  assert.deepEqual(r.merge_paths.gate.revert, { merged: 1, reverted: 1, rate: 1, window_open: 0 });
  assert.equal(r.merge_paths.person.lead_time_seconds.median, 43200);
  assert.equal(r.merge_paths.gate.lead_time_seconds.median, 86400);
});

test("a restart counts as the same task", () => {
  const fx = load("metrics-by-tier-and-path");
  const r = report(fx);
  const two = fx.read.issues.find((i) => i.number === 2);
  const queued = two.events.filter((e) => e.label === "factory:queued");
  assert.equal(queued.length, 2, "the fixture queues #2 twice");
  // One task: counted once in the terminal tasks; its lead time starts at the first queued.
  assert.equal(r.tiers.low.terminal, 3);
  const ctx = {
    isEngine: (l) => bare(l) === bare(BOT),
    writers: new Set(["maintainer"]),
    cap: () => 1,
  };
  const facts = taskFacts(two, ctx);
  assert.equal(facts.queuedAt, Date.parse("2026-11-28T00:00:00Z"));
  assert.equal(facts.builds, 2);
  assert.equal(facts.firstPass, false);
  assert.equal(facts.escalated, true);
});

test("a missing or edited token total counts at the Stage's cap, and the report says how many", () => {
  const r = report(load("metrics-by-tier-and-path"));
  // 12 Stage runs over the merged tasks: #2's edited build release and its review with none.
  assert.deepEqual(r.token_totals, { stage_runs: 12, counted: 10, missing: 1, edited: 1 });
  // #2: plan 400 + build 800 + build (edited: build cap s 2,000,000) + review (missing: cap 1,000,000).
  const fx = load("metrics-by-tier-and-path");
  const only = { ...fx.read, issues: fx.read.issues.filter((i) => i.number === 2) };
  const two = buildReport(only, { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 });
  assert.equal(two.overall.tokens.total, 400 + 800 + 2_000_000 + 1_000_000);
});

test("the cap comes from the factory config when it has one", () => {
  const fx = load("metrics-by-tier-and-path");
  const only = { ...fx.read, issues: fx.read.issues.filter((i) => i.number === 2) };
  const configText = JSON.stringify({
    limits: {
      review: { turns: 1, minutes: 1, tokens: 77 },
      build: { s: { turns: 1, minutes: 1, tokens: 55 } },
    },
  });
  const r = buildReport(
    { ...only, configText },
    { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
  );
  assert.equal(r.overall.tokens.total, 400 + 800 + 55 + 77);
});

test("a release comment by anyone but the engine counts for nothing", () => {
  const fx = load("metrics-by-tier-and-path");
  const issue = structuredClone(fx.read.issues.find((i) => i.number === 1));
  for (const c of issue.comments) if (c.body.includes("factory:release")) c.author = "mallory";
  const r = buildReport(
    { ...fx.read, issues: [issue] },
    { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
  );
  // Three runs, none with a trusted release: each is charged at its Stage cap.
  assert.equal(r.token_totals.missing, 3);
  assert.equal(r.overall.tokens.total, 1_000_000 + 2_000_000 + 1_000_000);
});

test("a label move by a stranger is no evidence of a queued task", () => {
  const fx = load("metrics-by-tier-and-path");
  const r = report(fx, {}, { writers: [] });
  // Without a writer, #1, #2 and #6 have no evidence-backed queued; only the engine's moves count.
  assert.equal(r.overall.lead_time_seconds.unknown, 4);
  assert.equal(r.overall.lead_time_seconds.median, null);
});

test("nothing counts a pull request that a person merged as the gate's", () => {
  const fx = load("metrics-by-tier-and-path");
  const forged = structuredClone(fx.read.issues.find((i) => i.number === 4));
  for (const c of forged.pulls[0].comments) c.author = "mallory";
  const r = buildReport(
    { ...fx.read, issues: [forged] },
    { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
  );
  assert.equal(r.merge_paths.gate.merged, 0);
  assert.equal(r.merge_paths.person.merged, 1);
});

test("a revert after 7 days, or a revert not merged, is not counted", () => {
  const fx = load("metrics-by-tier-and-path");
  const late = structuredClone(fx.read.issues.find((i) => i.number === 4));
  late.pulls[0].refs[0].mergedAt = "2026-11-28T00:00:00Z";
  assert.equal(
    buildReport(
      { ...fx.read, issues: [late] },
      { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
    ).overall.revert.reverted,
    0,
  );
  const open = structuredClone(fx.read.issues.find((i) => i.number === 4));
  open.pulls[0].refs[0].merged = false;
  assert.equal(
    buildReport(
      { ...fx.read, issues: [open] },
      { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
    ).overall.revert.reverted,
    0,
  );
});

test("--json has a stable shape", () => {
  const r = report(load("metrics-by-tier-and-path"), { gate: true });
  assert.deepEqual(Object.keys(r), [
    "schema",
    "repo",
    "generated_at",
    "window",
    "overall",
    "tiers",
    "merge_paths",
    "token_totals",
    "conflicts",
    "resolutions",
    "specs",
    "rollout",
    "gate",
    "warnings",
  ]);
  assert.deepEqual(Object.keys(r.window), ["since", "until", "days"]);
  assert.deepEqual(Object.keys(r.overall), [
    "terminal",
    "merged",
    "not_merged",
    "merge_rate",
    "first_pass",
    "lead_time_seconds",
    "escalation",
    "revert",
    "tokens",
  ]);
  assert.deepEqual(Object.keys(r.tiers), ["low", "medium", "high", "unplanned"]);
  assert.deepEqual(Object.keys(r.merge_paths), ["person", "gate"]);
  assert.deepEqual(Object.keys(r.rollout), [
    "phase",
    "name",
    "candidates",
    "effective",
    "next",
    "problems",
  ]);
  assert.deepEqual(Object.keys(r.gate), ["bar", "latest_trip", "tiers"]);
  assert.deepEqual(Object.keys(r.gate.tiers), ["low", "medium"]);
  // Without --gate there is no gate key at all.
  assert.equal("gate" in report(load("metrics-by-tier-and-path")), false);
  // The text report always renders from the same object.
  assert.match(renderText(r), /Factory report for o\/r: 5 terminal tasks/);
});

test("the gate section counts tier-only holds per tier and counts from the latest trip", () => {
  const fx = load("gate-trip-and-tier-only-hold");
  const g = report(fx, { gate: true }).gate;
  // #10 was merged by the gate and a regression issue named it: the latest trip.
  assert.equal(g.latest_trip, "2026-11-14T00:00:00Z");
  const low = g.tiers.low;
  // #11 (before the trip), #12 (after it) and #14 (closed by a person) are low decisions; #15 held for CI.
  assert.equal(low.would_merge, 3);
  assert.equal(low.confirmed, 1, "only #12 is confirmed after the trip");
  assert.equal(low.diverged, 1, "#14 was closed, not merged unchanged");
  assert.equal(low.met, false);
  const medium = g.tiers.medium;
  assert.equal(medium.tier_only_holds, 1);
  assert.equal(medium.would_merge, 0);
  assert.equal(
    medium.confirmed,
    1,
    "a tier-only hold a person merged unchanged is a medium record",
  );
});

test("with no trip every confirmed decision counts", () => {
  const fx = load("gate-trip-and-tier-only-hold");
  const noTrip = { ...fx.read, issues: fx.read.issues.filter((i) => i.number !== 10) };
  const g = buildReport(noTrip, {
    repo: "o/r",
    identity: BOT,
    now: Date.parse(fx.now),
    days: 30,
    gate: true,
  }).gate;
  assert.equal(g.latest_trip, null);
  assert.equal(g.tiers.low.confirmed, 2);
});

const NOW = Date.parse("2026-12-03T00:00:00Z");
const DAY = 86_400_000;
const decision = (n, o = {}) => ({
  task: n,
  pull: n,
  gate: { head: `h${n}`, tier: "low", kind: "would-merge", tierOnly: null, createdAt: "x" },
  state: "merged",
  mergedAt: NOW - (30 - n) * DAY,
  head: `h${n}`,
  mergePath: "person",
  revertedAt: null,
  ...o,
});

test("the shadow bar: 20 decisions over 14 days, each merged unchanged, none reverted", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => decision(i + 1));
  assert.equal(SHADOW_BAR.decisions, 20);
  const met = gateSection(twenty, { now: NOW }).tiers.low;
  assert.equal(met.met, true, JSON.stringify(met));
  assert.equal(met.confirmed, 20);
  assert.equal(gateSection(twenty.slice(1), { now: NOW }).tiers.low.met, false, "19 is short");
  const tight = twenty.map((d, i) => ({ ...d, mergedAt: NOW - (13 * DAY * (20 - i)) / 20 }));
  assert.equal(gateSection(tight, { now: NOW }).tiers.low.met, false, "under 14 days");
  const reverted = twenty.map((d, i) => (i === 3 ? { ...d, revertedAt: d.mergedAt + DAY } : d));
  const r = gateSection(reverted, { now: NOW }).tiers.low;
  assert.equal(r.met, false);
  assert.equal(r.reverted, 1);
  const changed = twenty.map((d, i) => (i === 3 ? { ...d, head: "other" } : d));
  assert.equal(gateSection(changed, { now: NOW }).tiers.low.diverged, 1);
});

test("a decision after a trip needs the bar again from the trip", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => decision(i + 1));
  assert.equal(gateSection(twenty, { now: NOW }).tiers.low.met, true);
  const trip = decision(99, {
    gate: { head: "h99", tier: "low", kind: "merged", mergedAt: "h99", createdAt: "x" },
    mergePath: "gate",
    mergedAt: NOW - 20 * DAY,
    revertedAt: NOW - 18 * DAY,
  });
  const g = gateSection([...twenty, trip], { now: NOW });
  assert.equal(g.latest_trip, new Date(NOW - 18 * DAY).toISOString().replace(".000Z", "Z"));
  // Decisions n merged at NOW - (30 - n) days: those from n = 13 on come after the trip.
  assert.equal(g.tiers.low.confirmed, 8);
  assert.equal(g.tiers.low.met, false);
});

test("the Rollout phases are the documented rows", () => {
  assert.deepEqual(
    PHASES.map((p) => [p.phase, p.kill, p.plan, p.mode, p.tiers.join(",")]),
    [
      [0, "false", "low", "shadow", "low"],
      [1, "true", "low", "shadow", "low"],
      [2, "true", "high", "shadow", "low"],
      [3, "true", "high", "on", "low"],
      [4, "true", "high", "on", "low,medium"],
    ],
  );
  const at = (killSwitch, planApproval, mergeMode, autoTiers) =>
    matchPhase({ killSwitch, planApproval, mergeMode, autoTiers });
  assert.equal(at("false", "low", "shadow", ["low"]).phase, 0);
  assert.equal(at("true", "low", "shadow", ["low"]).phase, 1);
  assert.equal(at("true", "high", "shadow", ["low"]).phase, 2);
  assert.equal(at("true", "high", "on", ["low"]).phase, 3);
  assert.equal(at("true", "high", "on", ["medium", "low"]).phase, 4);
  assert.equal(at("true", "high", "off", ["low"]).phase, null, "off matches no phase");
  assert.equal(at("true", "medium", "shadow", ["low"]).phase, null);
  // The Kill switch unread: Phase 0 and 1 are the same config.
  assert.deepEqual(at(null, "low", "shadow", ["low"]).candidates, [0, 1]);
  assert.equal(at(null, "low", "shadow", ["low"]).phase, null);
});

const config = (o) => JSON.stringify(o);
const withConfig = (fixture, configText, killSwitch = "true") =>
  report(fixture, {}, { configText, killSwitch });

test("the report names the phase the effective config matches and whether the next bar is met", () => {
  const fx = load("metrics-by-tier-and-path");
  const phase1 = withConfig(
    fx,
    config({ plan_approval: "low", merge: { mode: "shadow" } }),
  ).rollout;
  assert.equal(phase1.phase, 1);
  assert.equal(phase1.name, "Staged");
  assert.equal(phase1.next.phase, 2);
  // 4 low and medium terminal tasks is under 10: the bar is not met.
  assert.equal(phase1.next.met, false);
  const terminal = phase1.next.checks.find((c) => c.name === "terminal tasks");
  assert.equal(terminal.value, 4);
  assert.equal(terminal.met, false);
  assert.equal(phase1.next.checks.find((c) => c.name === "revert rate").met, true);

  const phase0 = withConfig(
    fx,
    config({ plan_approval: "low", merge: { mode: "shadow" } }),
    "false",
  ).rollout;
  assert.equal(phase0.phase, 0);
  assert.equal(phase0.next.phase, 1);
  assert.equal(phase0.next.met, null);

  const phase2 = withConfig(fx, config({ merge: { mode: "shadow" } })).rollout;
  assert.equal(phase2.phase, 2);
  assert.equal(phase2.next.phase, 3);
  assert.ok(phase2.next.checks.every((c) => c.name.startsWith("low:")));
  assert.equal(phase2.next.met, false);

  const phase3 = withConfig(fx, config({ merge: { mode: "on" } })).rollout;
  assert.equal(phase3.phase, 3);
  assert.ok(phase3.next.checks.every((c) => c.name.startsWith("medium:")));

  const phase4 = withConfig(
    fx,
    config({ merge: { mode: "on", auto_tiers: ["low", "medium"] } }),
  ).rollout;
  assert.equal(phase4.phase, 4);
  assert.equal(phase4.next, null);
});

test("a config the report cannot read matches no phase and says why", () => {
  const fx = load("metrics-by-tier-and-path");
  const bad = withConfig(fx, "{ not json");
  assert.equal(bad.rollout.phase, null);
  assert.match(bad.rollout.problems.join(" "), /not JSON/);
  const unread = report(fx, {}, { configText: null, configProblem: "HTTP 500" });
  assert.equal(unread.rollout.phase, null);
  assert.match(renderText(unread), /Rollout phase: unknown/);
  const typo = withConfig(fx, config({ merge: { mode: "onn" } }));
  assert.equal(typo.rollout.phase, null);
});

test("the 1 to 2 bar is met by ten clean terminal tasks over seven days", () => {
  const fx = load("metrics-by-tier-and-path");
  const base = fx.read.issues.find((i) => i.number === 1);
  const issues = Array.from({ length: 10 }, (_, i) => {
    const t = structuredClone(base);
    t.number = 200 + i;
    t.closedAt = new Date(Date.parse("2026-11-20T00:00:00Z") + i * DAY).toISOString();
    t.events[0].createdAt = "2026-11-10T00:00:00Z";
    t.pulls[0].mergedAt = t.closedAt;
    t.pulls[0].head = String(i).padStart(40, "0");
    for (const c of t.pulls[0].comments)
      c.body = c.body.replaceAll(base.pulls[0].head, t.pulls[0].head);
    return t;
  });
  const r = buildReport(
    { ...fx.read, issues, configText: config({ plan_approval: "low", merge: { mode: "shadow" } }) },
    { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
  );
  assert.equal(r.rollout.phase, 1);
  assert.equal(r.rollout.next.met, true, JSON.stringify(r.rollout.next.checks));
});

test("a sweep fixture's issues are read by the report: the two share one shape", () => {
  const ctx = {
    isEngine: (l) => bare(l) === bare(BOT),
    writers: new Set(),
    cap: () => 10,
  };
  let withBuild = 0;
  for (const name of readdirSync(SWEEP).filter((n) => n.endsWith(".json"))) {
    const fx = JSON.parse(readFileSync(join(SWEEP, name), "utf8"));
    for (const issue of fx.read.issues) {
      const facts = taskFacts({ ...issue, state: "CLOSED", closedAt: "2026-12-02T00:00:00Z" }, ctx);
      assert.equal(typeof facts.tier, "string", name);
      if (facts.builds > 0) withBuild += 1;
    }
  }
  assert.ok(withBuild >= 5, "several sweep fixtures carry a build Claim");
  const fx = JSON.parse(
    readFileSync(join(SWEEP, "building-with-an-open-green-pr-moves-to-reviewing.json"), "utf8"),
  );
  const facts = taskFacts(
    { ...fx.read.issues[0], state: "CLOSED", closedAt: "2026-12-02T00:00:00Z" },
    ctx,
  );
  assert.equal(facts.tier, "low", "the plan comment of a sweep fixture gives the tier");
  assert.equal(facts.builds, 1);
  assert.equal(facts.stageRuns, 2);
});

test("the GraphQL read becomes the report's issue shape", () => {
  const issue = issueOf({
    number: 7,
    state: "CLOSED",
    closedAt: "2026-12-01T00:00:00Z",
    createdAt: "2026-11-01T00:00:00Z",
    labels: { nodes: [{ name: "factory:merged" }] },
    comments: {
      totalCount: 150,
      nodes: [
        { databaseId: 1, author: { login: "a" }, body: "b", createdAt: "t", lastEditedAt: "e" },
      ],
    },
    timelineItems: {
      nodes: [
        {
          __typename: "LabeledEvent",
          createdAt: "t",
          actor: { login: "p" },
          label: { name: "factory:queued" },
        },
        {
          __typename: "CrossReferencedEvent",
          source: {
            __typename: "Issue",
            number: 9,
            createdAt: "t",
            labels: { nodes: [{ name: "regression" }] },
          },
        },
      ],
    },
    closedByPullRequestsReferences: {
      nodes: [
        {
          number: 8,
          state: "MERGED",
          merged: true,
          mergedAt: "m",
          mergedBy: { login: "p" },
          headRefName: "factory/7/attempt-1",
          headRefOid: "0".repeat(40),
          comments: { nodes: [] },
          timelineItems: {
            nodes: [
              {
                __typename: "CrossReferencedEvent",
                source: {
                  __typename: "PullRequest",
                  number: 10,
                  title: "Revert x",
                  body: "",
                  merged: true,
                  mergedAt: "r",
                  createdAt: "c",
                },
              },
            ],
          },
        },
      ],
    },
  });
  assert.equal(issue.commentsTruncated, true);
  assert.deepEqual(issue.events, [
    { type: "labeled", label: "factory:queued", actor: "p", createdAt: "t" },
  ]);
  assert.equal(issue.comments[0].editedAt, "e");
  assert.deepEqual(issue.refs[0], {
    kind: "issue",
    number: 9,
    createdAt: "t",
    labels: ["regression"],
  });
  assert.equal(issue.pulls[0].refs[0].kind, "pull");
  assert.equal(issue.pulls[0].merged, true);
});

test("--since is a number of days", () => {
  assert.equal(parseSince(undefined), 30);
  assert.equal(parseSince("7d"), 7);
  assert.equal(parseSince("90d"), 90);
  for (const bad of ["7", "d", "0d", "1w", "-3d", "7 d", "30dx", ""])
    assert.equal(parseSince(bad), null, bad);
});

// A fake `gh` over the metrics fixture's tracker. It records every call.
function fakeGh(fixture, { fail } = {}) {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    assert.equal(cmd, "gh");
    const joined = args.join(" ");
    const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
    if (fail) return { status: 1, stdout: "", stderr: "HTTP 502" };
    if (args[1] === "graphql") {
      const query = args.find((a) => a.startsWith("query="));
      if (query.includes("search(")) {
        const q = args.find((a) => a.startsWith("q=")).slice(2);
        const label = /label:"([^"]+)"/.exec(q)[1];
        const pool = label === "factory:spec" ? (fixture.read.specs ?? []) : fixture.read.issues;
        const nodes = pool
          .filter((i) => i.labels.includes(label))
          .map((i) => ({
            number: i.number,
            state: i.state,
            closedAt: i.closedAt,
            createdAt: i.createdAt,
            labels: { nodes: i.labels.map((name) => ({ name })) },
            ...(i.parent ? { parent: i.parent } : {}),
            subIssues: { totalCount: i.subIssueCount ?? 0 },
            ...(i.timeline
              ? {
                  labelEvents: {
                    nodes: i.timeline.map((e) => ({
                      __typename: e.kind === "labeled" ? "LabeledEvent" : "UnlabeledEvent",
                      createdAt: e.at,
                      actor: { login: e.actor },
                      label: { name: e.label },
                    })),
                  },
                }
              : {}),
            comments: {
              totalCount: i.comments.length,
              nodes: i.comments.map((c) => ({
                databaseId: c.id,
                author: { login: c.author },
                body: c.body,
                createdAt: c.createdAt,
                lastEditedAt: c.editedAt,
              })),
            },
            timelineItems: {
              nodes: i.events.map((e) => ({
                __typename: "LabeledEvent",
                createdAt: e.createdAt,
                actor: { login: e.actor },
                label: { name: e.label },
              })),
            },
            closedByPullRequestsReferences: {
              nodes: i.pulls.map((p) => ({
                number: p.number,
                state: p.state,
                merged: p.merged,
                mergedAt: p.mergedAt,
                mergedBy: { login: p.mergedBy },
                headRefName: p.branch,
                headRefOid: p.head,
                comments: {
                  nodes: p.comments.map((c) => ({
                    databaseId: c.id,
                    author: { login: c.author },
                    body: c.body,
                    createdAt: c.createdAt,
                    lastEditedAt: c.editedAt,
                  })),
                },
                timelineItems: {
                  nodes: p.refs.map((r) => ({
                    __typename: "CrossReferencedEvent",
                    source: {
                      __typename: "PullRequest",
                      number: r.number,
                      title: r.title,
                      body: r.body,
                      merged: r.merged,
                      mergedAt: r.mergedAt,
                      createdAt: r.createdAt,
                    },
                  })),
                },
              })),
            },
          }));
        return ok(
          JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes } } }),
        );
      }
      const number = Number(args[args.indexOf("-F") + 1].slice("number=".length));
      const pull = fixture.read.issues.flatMap((i) => i.pulls).find((p) => p.number === number);
      return ok(
        JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                commits: {
                  nodes: (pull?.statuses ?? []).map((s) => ({
                    commit: {
                      oid: s.head,
                      status: {
                        contexts: [
                          {
                            context: s.context,
                            state: s.state.toUpperCase(),
                            creator: { login: s.creator },
                          },
                        ],
                      },
                    },
                  })),
                },
              },
            },
          },
        }),
      );
    }
    if (/--jq \.default_branch/.test(joined)) return ok("main\n");
    if (joined.includes("contents/.github/factory/config.json"))
      return { status: 1, stdout: "", stderr: "HTTP 404 Not Found" };
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
    if (joined.includes("collaborators/")) return ok("write\n");
    throw new Error(`an unexpected gh call: ${joined}`);
  };
  return { runner, calls };
}

const WRITE_VERBS = /^(POST|PUT|PATCH|DELETE)$/i;

test("the report makes no write call", () => {
  const fx = load("metrics-by-tier-and-path");
  const { runner, calls } = fakeGh(fx);
  const out = [];
  const code = runFactoryReport({
    runner,
    env: {},
    repo: "o/r",
    gate: true,
    clock: () => Date.parse(fx.now),
    out: (l) => out.push(l),
    err: (l) => assert.fail(l),
  });
  assert.equal(code, 0);
  assert.ok(calls.length > 10, "it read the tracker");
  for (const call of calls) {
    assert.equal(call[0], "gh");
    assert.equal(call[1], "api", call.join(" "));
    assert.ok(
      !call.includes("-X") && !call.includes("--method") && !call.includes("--input"),
      call.join(" "),
    );
    assert.ok(!call.some((a) => WRITE_VERBS.test(a)), call.join(" "));
    // A `-f` or `-F` field is a GraphQL variable; on any other path it would make the call a POST.
    if (call.includes("-f") || call.includes("-F"))
      assert.equal(call[2], "graphql", call.join(" "));
    // And no GraphQL mutation.
    for (const a of call) assert.ok(!/\bmutation\b/.test(a), call.join(" "));
  }
  assert.match(out.join("\n"), /Rollout phase: the effective config matches no phase/);
});

test("--json prints the report alone, as JSON", () => {
  const fx = load("metrics-by-tier-and-path");
  const { runner } = fakeGh(fx);
  const out = [];
  const code = runFactoryReport({
    runner,
    env: {},
    repo: "o/r",
    json: true,
    clock: () => Date.parse(fx.now),
    out: (l) => out.push(l),
    err: (l) => assert.fail(l),
  });
  assert.equal(code, 0);
  assert.equal(out.length, 1);
  const parsed = JSON.parse(out[0]);
  assert.equal(parsed.schema, REPORT_SCHEMA);
  assert.equal(parsed.overall.terminal, 5);
  assert.equal(parsed.rollout.phase, null, "no config file is merge.mode off, which no phase is");
  assert.equal(parsed.rollout.effective.kill_switch, "true");
  assert.equal("gate" in parsed, false);
  // Written to the fake tracker as the engine's read of the same fixture, it matches the direct build.
  assert.deepEqual(parsed.overall, report(fx).overall);
});

test("a failed read stops the report with exit 1 and prints no numbers", () => {
  const fx = load("metrics-by-tier-and-path");
  const { runner } = fakeGh(fx, { fail: true });
  const out = [];
  const err = [];
  const code = runFactoryReport({
    runner,
    env: {},
    repo: "o/r",
    clock: () => Date.parse(fx.now),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  assert.equal(code, 1);
  assert.deepEqual(out, []);
  assert.match(err.join("\n"), /HTTP 502/);
});

test("a bad --since or repository is a usage error", () => {
  const io = { runner: () => assert.fail("no read"), env: {}, out: () => {}, err: () => {} };
  assert.equal(runFactoryReport({ ...io, repo: "o/r", since: "soon" }), 2);
  assert.equal(runFactoryReport({ ...io, repo: "nope" }), 2);
});

test("a run refused before the Launcher counts at 0, not at the Stage's cap; only a run with no release is charged the cap (#689)", () => {
  const fx = load("a-refused-run-counts-at-zero-not-at-the-cap");
  const r = report(fx);
  // 4 Stage runs: build 1000, two refused (0 each, counted), one with no release (missing).
  assert.deepEqual(r.token_totals, { stage_runs: 4, counted: 3, missing: 1, edited: 0 });
  const charged = r.overall.tokens.total - 1000;
  assert.ok(charged > 0, "the run with no release is charged a Stage cap");
  // Without that run the total is exactly the build: the refused runs add nothing.
  const issue = fx.read.issues[0];
  const clean = report({
    ...fx,
    read: {
      ...fx.read,
      issues: [{ ...issue, comments: issue.comments.filter((c) => !/claim=r2/.test(c.body)) }],
    },
  });
  assert.equal(clean.overall.tokens.total, 1000);
  assert.deepEqual(clean.token_totals, { stage_runs: 3, counted: 3, missing: 0, edited: 0 });
});

test("an Orchestrate-engine task's Stage runs count: one build is first pass, its release's tokens are counted (#704)", () => {
  const fx = load("metrics-by-tier-and-path");
  const LOGIN = "factory-operator";
  const issue = structuredClone(fx.read.issues.find((i) => i.number === 1));
  for (const c of [...issue.comments, ...issue.pulls.flatMap((p) => p.comments)]) {
    if (c.author === BOT) c.author = LOGIN;
    c.body = c.body.replace("engine=workflow", "engine=orchestrate");
  }
  assert.ok(issue.comments.some((c) => c.body.includes("engine=orchestrate")));
  const r = buildReport(
    { ...fx.read, issues: [issue] },
    { repo: "o/r", identity: LOGIN, now: Date.parse(fx.now), days: 30 },
  );
  assert.deepEqual(r.overall.first_pass, { tasks: 1, rate: 1 });
  assert.deepEqual(r.token_totals, { stage_runs: 3, counted: 3, missing: 0, edited: 0 });
  assert.deepEqual(r.overall.tokens, { merged_tasks: 1, median: 1700, total: 1700 });
  // Without the engine token's login as the identity, none of it is trusted.
  const untrusted = buildReport(
    { ...fx.read, issues: [issue] },
    { repo: "o/r", identity: BOT, now: Date.parse(fx.now), days: 30 },
  );
  assert.equal(untrusted.token_totals.stage_runs, 0);
});

/** The metrics fixture with conflict notes added: `[issue, head letter, extra comment fields]`. */
const withConflicts = (notes) => {
  const fx = structuredClone(load("metrics-by-tier-and-path"));
  notes.forEach(([number, head, extra = {}], i) => {
    fx.read.issues
      .find((issue) => issue.number === number)
      .comments.push({
        id: 9000 + i,
        author: BOT,
        body: `<!-- factory:note v=1 reason=conflict head=${head.repeat(40)} base=${"f".repeat(40)} -->\ntext`,
        createdAt: "2026-11-20T00:00:00Z",
        editedAt: null,
        ...extra,
      });
  });
  return fx;
};

test("conflicts are counted from the tracker's notes, once per head, overall and per Risk tier (#827)", () => {
  const r = report(
    withConflicts([
      [1, "a"],
      [1, "b"],
      // The same head noted twice (two sweeps at once) is one conflict.
      [1, "b"],
      [4, "c"],
      // Closed outside the window: not counted.
      [5, "d"],
    ]),
  );
  assert.deepEqual(r.conflicts, {
    total: 3,
    tasks: 2,
    tiers: {
      low: { total: 2, tasks: 1 },
      medium: { total: 0, tasks: 0 },
      high: { total: 1, tasks: 1 },
      unplanned: { total: 0, tasks: 0 },
    },
  });
  assert.match(renderText(r), /^Conflicts: 3, on 2 of 5 terminal tasks \(low 2, high 1\)\.$/m);
});

test("a conflict note that someone else wrote or edited is not counted (#827)", () => {
  const r = report(
    withConflicts([
      [1, "a", { author: "mallory" }],
      [2, "b", { editedAt: "2026-11-21T00:00:00Z" }],
    ]),
  );
  assert.equal(r.conflicts.total, 0);
  assert.match(renderText(r), /^Conflicts: 0, on 0 of 5 terminal tasks\.$/m);
});

test("successful resolutions are counted per Risk tier, from the engine's resolve Claims (#829)", () => {
  const fx = load("metrics-by-tier-and-path");
  const claim = (id, nonce, stage, released, author = BOT) => ({
    id,
    author,
    body: `<!-- factory:claim v=1 engine=workflow claim=${nonce} stage=${stage} attempt=1 run=1 expires=2026-11-01T00:00:00Z${released ? ` released=${released}` : ""} -->`,
    createdAt: "2026-11-01T00:00:00Z",
  });
  const add = {
    // low: two successful, one failed (an Attempt) and one that asked a person.
    1: [
      claim(9001, "v1", "resolve", "done"),
      claim(9002, "v2", "resolve", "done"),
      claim(9003, "v3", "resolve", "failed"),
      claim(9004, "v4", "resolve", "question"),
    ],
    // high: one successful, and one someone else typed.
    4: [claim(9005, "v5", "resolve", "done"), claim(9006, "v6", "resolve", "done", "mallory")],
    // A review that is done is no resolution.
    2: [claim(9007, "r1", "review", "done")],
  };
  const issues = fx.read.issues.map((i) => ({
    ...i,
    comments: [...(i.comments ?? []), ...(add[i.number] ?? [])],
  }));
  const r = report(fx, {}, { issues });
  const byTier = Object.fromEntries(
    Object.entries(r.resolutions.tiers).map(([t, n]) => [t, [n.total, n.tasks]]),
  );
  const tierOf = (number) =>
    taskFacts(
      issues.find((i) => i.number === number),
      { isEngine: (l) => bare(l) === bare(BOT), writers: new Set(), cap: () => 0 },
    ).tier;
  const want = { low: [0, 0], medium: [0, 0], high: [0, 0], unplanned: [0, 0] };
  want[tierOf(1)] = [want[tierOf(1)][0] + 2, want[tierOf(1)][1] + 1];
  want[tierOf(4)] = [want[tierOf(4)][0] + 1, want[tierOf(4)][1] + 1];
  assert.deepEqual(byTier, want);
  assert.equal(r.resolutions.total, 3);
  assert.equal(r.resolutions.tasks, 2);
  assert.match(renderText(r), /^Resolutions: 3, on 2 of 5 terminal tasks \(.+\)\.$/m);
});

test("with no resolution the report says zero", () => {
  const r = report(load("metrics-by-tier-and-path"));
  assert.equal(r.resolutions.total, 0);
  assert.match(renderText(r), /^Resolutions: 0, on 0 of 5 terminal tasks\.$/m);
});

test("a Response round's Claim with no release is charged the limits.review_respond cap", () => {
  const fx = load("metrics-by-tier-and-path");
  const claim = {
    id: 9101,
    author: BOT,
    body: "<!-- factory:claim v=1 engine=workflow claim=rr1 stage=review-respond attempt=1 run=1 expires=2026-11-01T00:00:00Z released=done -->",
    createdAt: "2026-11-01T00:00:00Z",
  };
  const issues = fx.read.issues.map((i, n) =>
    n === 0 ? { ...i, comments: [...(i.comments ?? []), claim] } : i,
  );
  const base = report(fx, {}, { issues: fx.read.issues });
  const withRound = report(fx, {}, { issues });
  assert.equal(withRound.token_totals.missing, base.token_totals.missing + 1);
  assert.equal(withRound.overall.tokens.total - base.overall.tokens.total, 2_000_000);
});

test("specs entered, Spec plans run and specs closed are counted from the specs' evidence in the window (#839)", () => {
  const r = report(load("specs-entered-planned-and-closed"));
  // Entered: four by their list and one by its first Spec plan run; the fourth was entered in September.
  // Spec plans run: the third's two claims and a spec's own, kept through a re-add of its label, a lost race having run nothing. Closed: one by the Factory, one by a person.
  assert.deepEqual(r.specs, { entered: 5, spec_plans: 3, closed: 3, closed_by_factory: 2 });
  assert.match(
    renderText(r),
    /^Specs: 5 entered, 3 Spec plans run, 3 closed \(2 by the Factory\)\.$/m,
  );
});

test("a spec list a person edited or a stranger wrote is no entry, and a closed issue with no entry is no spec (#839)", () => {
  const fx = load("specs-entered-planned-and-closed");
  const only = (numbers) => ({
    ...fx.read,
    specs: fx.read.specs.filter((s) => numbers.includes(s.number)),
  });
  assert.deepEqual(report(fx, {}, only([14, 15, 16])).specs, {
    entered: 0,
    spec_plans: 0,
    closed: 0,
    closed_by_factory: 0,
  });
  // Closed with a label and nothing the engine wrote: not a spec the Factory took on.
  const bare = { ...fx.read.specs[3], comments: [] };
  assert.equal(report(fx, {}, { specs: [bare] }).specs.closed, 0);
});

test("a task labelled as a spec mid-life and a held nested sub-issue are no specs, whatever Claims they hold (#839)", () => {
  const fx = load("specs-entered-planned-and-closed");
  const only = (numbers) => ({
    ...fx.read,
    specs: fx.read.specs.filter((s) => numbers.includes(s.number)),
  });
  assert.deepEqual(report(fx, {}, only([18, 19])).specs, {
    entered: 0,
    spec_plans: 0,
    closed: 0,
    closed_by_factory: 0,
  });
});

test("a plan Claim or list written before the mark was a task's: it is neither a Spec plan nor an entry (#839)", () => {
  const fx = load("specs-entered-planned-and-closed");
  const only = (numbers) => ({
    ...fx.read,
    specs: fx.read.specs.filter((s) => numbers.includes(s.number)),
  });
  // A former task entered in November, its list the only entry; and a task split by its plan, marked afterwards.
  assert.deepEqual(report(fx, {}, only([20])).specs, {
    entered: 1,
    spec_plans: 0,
    closed: 0,
    closed_by_factory: 0,
  });
  assert.deepEqual(report(fx, {}, only([21])).specs, {
    entered: 0,
    spec_plans: 0,
    closed: 0,
    closed_by_factory: 0,
  });
});

test("a spec that was never a task keeps its own evidence when its label is removed and added again (#839)", () => {
  const fx = load("specs-entered-planned-and-closed");
  const only = { ...fx.read, specs: fx.read.specs.filter((s) => s.number === 22) };
  assert.deepEqual(report(fx, {}, only).specs, {
    entered: 1,
    spec_plans: 1,
    closed: 1,
    closed_by_factory: 1,
  });
});

test("a spec's own evidence is counted whatever the label did, and a task's never (#839)", () => {
  const fx = load("specs-label-cycles");
  for (const spec of fx.read.specs) {
    const got = report(fx, {}, { ...fx.read, specs: [spec] }).specs;
    const want = fx.expect[spec.number];
    assert.deepEqual(
      { entered: got.entered, spec_plans: got.spec_plans },
      want,
      `#${spec.number}: ${fx.notes[spec.number]}`,
    );
  }
});

test("the read gives a spec its parent, sub-issue count and label moves, apart from the cross-references (#839)", () => {
  const issue = issueOf({
    number: 7,
    state: "OPEN",
    labels: { nodes: [{ name: "factory:spec" }] },
    parent: { number: 3 },
    subIssues: { totalCount: 0 },
    timelineItems: { nodes: [] },
    labelEvents: {
      nodes: [
        {
          __typename: "LabeledEvent",
          createdAt: "t1",
          actor: { login: "p" },
          label: { name: "factory:spec" },
        },
        {
          __typename: "UnlabeledEvent",
          createdAt: "t2",
          actor: { login: "q" },
          label: { name: "factory:spec" },
        },
      ],
    },
  });
  assert.deepEqual(issue.parent, { number: 3 });
  assert.equal(issue.subIssueCount, 0);
  assert.deepEqual(issue.timeline, [
    { kind: "labeled", label: "factory:spec", actor: "p", at: "t1" },
    { kind: "unlabeled", label: "factory:spec", actor: "q", at: "t2" },
  ]);
  assert.equal(issueOf({ number: 8, timelineItems: { nodes: [] } }).timeline, undefined);
});

test("a task's read is the one it was, and a spec's label events are their own field that cross-references cannot push out (#839)", () => {
  const queries = [];
  const gh = (args) => {
    const query = args.find((a) => a.startsWith("query="));
    if (query) queries.push([args.find((a) => a.startsWith("q=")), query]);
    return { status: 0, stdout: JSON.stringify({ data: { search: { nodes: [] } } }), stderr: "" };
  };
  readTracker({
    gh,
    repo: "o/r",
    since: Date.parse("2026-11-01"),
    env: {},
    identity: "bot",
    log() {},
  });
  const task = queries.find(([q]) => q.includes("factory:merged"))[1];
  const spec = queries.find(([q]) => q.includes('label:"factory:spec"'))[1];
  assert.doesNotMatch(task, /UNLABELED_EVENT|labelEvents|subIssues|parent \{/);
  assert.match(
    task,
    /timelineItems\(first: 100, itemTypes: \[LABELED_EVENT, CROSS_REFERENCED_EVENT\]\)/,
  );
  assert.match(
    spec,
    /labelEvents: timelineItems\(last: 100, itemTypes: \[LABELED_EVENT, UNLABELED_EVENT\]\)/,
  );
});

test("a report read with no specs says zero for each count (#839)", () => {
  const r = report(load("metrics-by-tier-and-path"));
  assert.deepEqual(r.specs, { entered: 0, spec_plans: 0, closed: 0, closed_by_factory: 0 });
});

test("the specs come from the label search, apart from the terminal tasks (#839)", () => {
  const fx = load("specs-entered-planned-and-closed");
  const { runner } = fakeGh(fx);
  const out = [];
  const code = runFactoryReport({
    runner,
    env: {},
    repo: "o/r",
    json: true,
    clock: () => Date.parse(fx.now),
    out: (l) => out.push(l),
    err: (l) => assert.fail(l),
  });
  assert.equal(code, 0);
  const json = JSON.parse(out[0]);
  assert.equal(json.overall.terminal, 0, "a spec parent is no terminal task");
  assert.deepEqual(json.specs, { entered: 5, spec_plans: 3, closed: 3, closed_by_factory: 2 });
});
