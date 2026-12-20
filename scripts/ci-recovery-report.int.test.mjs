import assert from "node:assert/strict";
import { test } from "node:test";

import { recoveryRecordsReport } from "../cli/src/ci-recovery/report.mjs";
import { renderPage } from "../cli/src/factory/dashboard/page.mjs";
import { dashboardOf } from "../cli/src/factory/dashboard/model.mjs";
import { readDashboard } from "../cli/src/factory/dashboard/read.mjs";
import { buildReport } from "../cli/src/factory/report/build.mjs";
import { repairsOf, recoveryFactsOf } from "../cli/src/factory/report/recovery-facts.mjs";
import { recoveryRowsOf } from "../cli/src/factory/report/recovery-render.mjs";
import { renderJson, renderText } from "../cli/src/factory/report/render.mjs";
import { readOpenTasks } from "../cli/src/factory/report/open-read.mjs";
import { readTracker } from "../cli/src/factory/report/reads.mjs";
import { STATES } from "../cli/src/factory/sweep/states.mjs";
import { renderUnknownPush } from "../cli/src/factory/ci-repair/notes.mjs";
import {
  DAYS,
  ENGINE,
  NOW,
  RECOVERY,
  closedTask,
  openTasks,
  records,
} from "./ci-recovery-report-fixtures.mjs";

const trusted = (login) => login === ENGINE;
const options = { repo: "o/r", identity: ENGINE, recoveryIdentity: RECOVERY, now: NOW, days: DAYS };
const full = () => ({
  issues: [closedTask()],
  openIssues: openTasks(),
  recoveryRecords: recoveryRecordsReport(records().input).report,
});

test("the repair notes of the tracker give each run's outcome, from the engine's unedited notes only", () => {
  const runs = repairsOf(closedTask(), trusted);
  assert.deepEqual(
    runs.map((r) => [r.category, r.outcome]),
    [
      ["test", "pushed"],
      ["lint", "transient"],
      ["build", "nothing-pushed"],
      ["test", "pushed-still-red"],
      ["constructor", "push-unknown"],
    ],
  );
  // A person's note, an edited note and another app's note were never counted (r6, r7, r8).
  assert.equal(runs.length, 5);
});

test("the unknown-push note is told from a failure note by its own words", () => {
  const note = renderUnknownPush({
    claim: "z",
    pull: 3,
    branch: "b",
    from: "a".repeat(40),
    head: "b".repeat(40),
  });
  const issue = {
    number: 1,
    comments: [{ author: ENGINE, body: note, createdAt: "2026-12-01T00:00:00Z", editedAt: null }],
  };
  assert.deepEqual(
    repairsOf(issue, trusted).map((r) => r.outcome),
    ["push-unknown"],
  );
});

test("a category no list names is counted in its own row, and the prototype is never indexed", () => {
  const facts = recoveryFactsOf({
    issues: [closedTask()],
    open: [],
    isTrusted: trusted,
    now: NOW,
  });
  assert.equal(facts.repairs.categories.unrecognised.runs, 1);
  assert.equal(Object.getPrototypeOf(facts.repairs.categories), Object.prototype);
  assert.equal(facts.repairs.categories.test.runs, 2);
});

test("holds come from the engine's unedited inherited-failure notes on open tasks", () => {
  const { holds } = recoveryFactsOf({
    issues: [],
    open: openTasks(),
    isTrusted: trusted,
    now: NOW,
    escalateAfterHours: 24,
  });
  // Of the four open tasks, one hold is fresh and one is past the escalation time; one recovered and one note is a person's.
  assert.deepEqual(
    holds.held.map((h) => h.issue),
    [201, 202],
  );
  assert.equal(holds.waiting, 1);
  assert.equal(holds.overdue, 1);
  assert.deepEqual(holds.tasks, { state: "known", count: 2, denominator: 4, rate: 0.5 });
  const edited = openTasks();
  edited[0].comments[0].editedAt = "2026-12-20T11:00:00Z";
  assert.equal(
    recoveryFactsOf({ issues: [], open: edited, isTrusted: trusted, now: NOW }).holds.active,
    1,
    "an edited note holds nothing",
  );
});

test("the failure note to the repair's push is measured per run, and a missing note is unmeasured", () => {
  const facts = recoveryFactsOf({
    issues: [closedTask()],
    open: [],
    isTrusted: trusted,
    now: NOW,
  });
  // r1: 10 minutes after the failure; r4: 30 minutes after. r5's push is not proved, so no time.
  assert.equal(facts.push_seconds.measured, 2);
  assert.equal(facts.push_seconds.median, 1200);
  assert.equal(facts.push_seconds.unmeasured, 0);
});

test("the text, the JSON and the dashboard are drawn from the same rows of the same events", () => {
  const report = buildReport(full(), options);
  const json = JSON.parse(renderJson(report));
  const text = renderText(report);
  const { rows, categories } = recoveryRowsOf(json.ci_recovery);
  assert.ok(rows.length >= 12);
  for (const r of rows) assert.ok(text.includes(`${r.label}: ${r.text}`), r.label);
  for (const c of categories) assert.ok(text.includes(`${c.name}: ${c.runs} (${c.outcomes})`));

  const model = dashboardOf(
    {
      issues: openTasks(),
      identities: { workflow: ENGINE, orchestrate: null },
      killSwitch: "true",
      control: null,
      recoveryRecords: full().recoveryRecords,
      escalateAfterHours: 24,
      config: {},
    },
    { repo: "o/r", now: NOW },
  );
  const panel = model.repos["o/r"].panels.recovery;
  assert.ok(panel, "the panel is present");
  // The dashboard reads open tasks only, so its holds are the report's; its repair rows are its own.
  const dashHolds = panel.rows.find((r) => r.label === "Active holds");
  assert.equal(dashHolds.text, rows.find((r) => r.label === "Active holds").text);
  assert.deepEqual(
    panel.rows.filter((r) =>
      /^(Incidents|Recovery time|Tokens|Price|Proposals|Monitoring)/.test(r.label),
    ),
    rows.filter((r) =>
      /^(Incidents|Recovery time|Tokens|Price|Proposals|Monitoring)/.test(r.label),
    ),
  );
});

test("zero, unknown and estimated are told apart in the text, the JSON and the page", () => {
  const withoutRecords = buildReport({ issues: [closedTask()], openIssues: openTasks() }, options);
  assert.equal(withoutRecords.ci_recovery.records.state, "unknown");
  assert.match(
    renderText(withoutRecords),
    /Recovery records: unknown \(no CI recovery records were provided\)/,
  );

  const known = buildReport(full(), options);
  const text = renderText(known);
  assert.match(text, /Corrected in one round: unknown \(/);
  assert.match(text, /Price, estimated: about \$1\.50 \(/);
  assert.match(text, /Tokens, measured: 920000 over 2 of 3 runs/);
  assert.match(text, /Runs refused by a budget: 1 of 2 \(50%\)/);

  const model = dashboardOf(
    {
      issues: openTasks(),
      identities: { workflow: ENGINE, orchestrate: null },
      killSwitch: "true",
      control: null,
      recoveryRecords: full().recoveryRecords,
      escalateAfterHours: 24,
      config: {},
    },
    { repo: "o/r", now: NOW },
  );
  const html = renderPage({ state: model, mode: "static", repo: "o/r" });
  assert.match(html, /CI recovery/);
  assert.match(html, /ak-unknown/);
  assert.match(html, /"state":"estimated"/);
});

test("denominators are shown, and a denominator of zero gives no rate", () => {
  const none = buildReport(
    {
      issues: [],
      openIssues: [],
      recoveryRecords: recoveryRecordsReport({
        now: NOW,
        days: DAYS,
        incidents: { version: 1, incidents: {} },
      }).report,
    },
    options,
  );
  const text = renderText(none);
  assert.match(text, /Active holds: 0 of 0 \(no rate\) open tasks/);
  assert.match(text, /Repairs pushed, of all runs: 0 of 0 \(no rate\)/);
  assert.match(text, /Still red after a push: 0 of 0 \(no rate\)/);
  assert.doesNotMatch(text, /NaN|Infinity|\bsav(e|ing)/i);
});

test("a monitoring failure is shown in the report and invokes nothing", () => {
  const damaged = { ...records().input, history: "{broken" };
  const report = buildReport(
    { issues: [], openIssues: [], recoveryRecords: recoveryRecordsReport(damaged).report },
    options,
  );
  const text = renderText(report);
  assert.match(
    text,
    /Monitoring: unknown \(monitoring health needs the incident ledger and delivery history: unreadable\)/,
  );
  assert.match(text, /Incidents: 3 in the window/, "the rest of the report is still shown");
  const ok = renderText(buildReport(full(), options));
  assert.match(ok, /Monitoring: warn;.*1 notification failures/);
});

test("only the engine's notes count: an unrelated identity gets a recovery identity or nothing", () => {
  const forged = closedTask();
  for (const c of forged.comments) c.author = "somebody";
  const report = buildReport({ issues: [forged], openIssues: [] }, options);
  assert.equal(report.ci_recovery, undefined, "forged notes make no section at all");

  const asRecovery = closedTask();
  for (const c of asRecovery.comments) c.author = RECOVERY;
  const trustedByIdentity = buildReport({ issues: [asRecovery], openIssues: [] }, options);
  // r6 and r8 now come from a trusted login too; r7 stays out, as it was edited.
  assert.equal(trustedByIdentity.ci_recovery.tracker.repairs.runs, 7);
  const without = buildReport(
    { issues: [asRecovery], openIssues: [] },
    { ...options, recoveryIdentity: undefined },
  );
  assert.equal(without.ci_recovery, undefined);
});

test("with no recovery note and no record, the report and the page read as they did", () => {
  const plain = { ...closedTask(), comments: [] };
  const report = buildReport({ issues: [plain], openIssues: openTasks().slice(3) }, options);
  assert.equal("ci_recovery" in report, false);
  assert.doesNotMatch(renderText(report), /CI recovery/);
  const model = dashboardOf(
    {
      issues: [],
      identities: { workflow: ENGINE, orchestrate: null },
      killSwitch: "true",
      control: null,
      config: {},
    },
    { repo: "o/r", now: NOW },
  );
  assert.equal("recovery" in model.repos["o/r"].panels, false);
});

test("the section's key is added at the end, so the existing keys keep their order", () => {
  const before = Object.keys(buildReport({ issues: [], openIssues: [] }, options));
  const after = Object.keys(buildReport(full(), options));
  assert.deepEqual(
    after.filter((k) => k !== "ci_recovery"),
    before,
  );
  assert.deepEqual(after.slice(-2), ["ci_recovery", "warnings"]);
});

test("the first classification of a repair run stands over a later note for the same run", () => {
  const issue = closedTask();
  const first = issue.comments.find((c) => /repair=r1 /.test(c.body));
  issue.comments.push({
    ...first,
    id: 999,
    body: first.body.replace("category=test", "category=lint"),
  });
  assert.equal(repairsOf(issue, trusted)[0].category, "test");
});

test("holds are late by the config's own escalation time, and by none when the config is unread", () => {
  const read = { issues: [], openIssues: openTasks() };
  const held = (configText, configProblem) =>
    buildReport({ ...read, configText, configProblem }, options).ci_recovery.tracker.holds;
  const dflt = held(null);
  assert.deepEqual([dflt.waiting, dflt.overdue, dflt.escalate_after_hours], [1, 1, 24]);
  const slow = held('{"inherited_holds":{"escalate_after_hours":48}}');
  assert.deepEqual([slow.waiting, slow.overdue, slow.escalate_after_hours], [2, 0, 48]);
  const fast = held('{"inherited_holds":{"escalate_after_hours":1}}');
  assert.deepEqual([fast.waiting, fast.overdue], [0, 2]);
  // A value the sweep refuses is a value the sweep does not use.
  assert.equal(held('{"inherited_holds":{"escalate_after_hours":0}}').escalate_after_hours, 24);
  const unread = held(null, "HTTP 500");
  assert.equal(unread.overdue, null);
  assert.equal(unread.active, 2, "the holds themselves are still shown");
  const text = renderText(buildReport({ ...read, configProblem: "HTTP 500" }, options));
  assert.match(text, /whether any is past the escalation time is unknown/);
  assert.match(
    renderText(buildReport(read, options)),
    /1 waiting, 1 past the escalation time of 24h/,
  );
});

test("a note edited by someone untrusted is void, one the engine edited itself is not (the open read names the editor)", () => {
  const byPerson = openTasks();
  byPerson[0].comments[0].editor = "somebody";
  const bySelf = openTasks();
  bySelf[0].comments[0].editor = ENGINE;
  const count = (open) =>
    recoveryFactsOf({ issues: [], open, isTrusted: trusted, now: NOW, escalateAfterHours: 24 })
      .holds.active;
  assert.equal(count(byPerson), 1);
  assert.equal(count(bySelf), 2);
});

const openNode = (issue) => ({
  number: issue.number,
  state: "OPEN",
  labels: { nodes: issue.labels.map((name) => ({ name })) },
  comments: {
    totalCount: issue.comments.length,
    nodes: issue.comments.map((c) => ({
      databaseId: c.id,
      author: { login: c.author },
      body: c.body,
      createdAt: c.createdAt,
    })),
  },
});

function fakeGh({ openFails = false, truncated = false } = {}) {
  const calls = [];
  const ok = (data) => ({ status: 0, stdout: JSON.stringify(data), stderr: "" });
  const gh = (args) => {
    calls.push(args.join(" "));
    const query = args.find((a) => a.startsWith("query="));
    if (query?.includes("search("))
      return ok({ data: { search: { nodes: [], pageInfo: { hasNextPage: false } } } });
    if (query) {
      if (openFails) return { status: 1, stdout: "", stderr: "HTTP 502" };
      const repository = Object.fromEntries(
        STATES.map((_, i) => [
          `s${i}`,
          {
            nodes: i === 0 ? openTasks().slice(0, 2).map(openNode) : [],
            pageInfo: { hasNextPage: truncated && i === 0 },
          },
        ]),
      );
      return ok({ data: { repository } });
    }
    return { status: 1, stdout: "", stderr: "404 Not Found" };
  };
  return { gh, calls };
}

const readOpen = (fake) => ({
  ...readOpenTasks({ gh: fake.gh, repo: "o/r" }),
  ...readTracker({
    gh: fake.gh,
    repo: "o/r",
    since: NOW - 30 * 86_400_000,
    env: {},
    identity: ENGINE,
    log() {},
  }),
});

test("factory report reads the open tasks, and only reads", () => {
  const fake = fakeGh();
  const read = readOpen(fake);
  assert.deepEqual(
    read.openIssues.map((i) => i.number),
    [201, 202],
  );
  const holds = buildReport(read, { ...options, now: NOW }).ci_recovery.tracker.holds;
  assert.equal(holds.active, 2);
  assert.ok(fake.calls.every((c) => !/-X (POST|PUT|PATCH|DELETE)|--method/.test(c)));
});

test("an open read that fails or is cut short leaves holds unknown with its reason, and the report as it was", () => {
  for (const [fake, reason] of [
    [fakeGh({ openFails: true }), /open tasks could not be read \(.*502/],
    [fakeGh({ truncated: true }), /more than 100 open issues/],
  ]) {
    const read = readOpen(fake);
    assert.equal(read.openIssues, null);
    assert.ok(!read.warnings.some((w) => /open/.test(w)), "the failure is no warning");
    const report = buildReport({ ...read, issues: [closedTask()] }, options);
    assert.equal(report.ci_recovery.tracker.holds.state, "unknown");
    assert.match(report.ci_recovery.tracker.holds.reason, reason);
    // With no recovery note anywhere, a failed open read adds nothing to the report.
    const plain = buildReport({ ...read, issues: [{ ...closedTask(), comments: [] }] }, options);
    assert.equal("ci_recovery" in plain, false);
  }
});

test("the dashboard trusts the recovery identity's notes only when it is named", () => {
  const issues = openTasks().map((t) => ({
    ...t,
    comments: t.comments.map((c) => ({ ...c, author: RECOVERY })),
  }));
  const panelOf = (recoveryIdentity) =>
    dashboardOf(
      {
        issues,
        identities: { workflow: ENGINE, orchestrate: null },
        killSwitch: "true",
        control: null,
        escalateAfterHours: 24,
        config: {},
        ...(recoveryIdentity ? { recoveryIdentity } : {}),
      },
      { repo: "o/r", now: NOW },
    ).repos["o/r"].panels.recovery;
  assert.equal(panelOf(undefined), undefined, "nobody trusted, so nothing to show");
  // Every task's notes now come from the named login, so the held ones all count.
  assert.equal(panelOf(RECOVERY).tracker.holds.active, 3);
});

test("readTracker, which the sweep bundle carries, makes no open-task read", () => {
  const fake = fakeGh();
  const read = readTracker({
    gh: fake.gh,
    repo: "o/r",
    since: NOW - 30 * 86_400_000,
    env: {},
    identity: ENGINE,
    log() {},
  });
  assert.equal("openIssues" in read, false);
  assert.equal("openIssuesProblem" in read, false);
});

const asLogin = (tasks, login) =>
  tasks.map((t) => ({ ...t, comments: t.comments.map((c) => ({ ...c, author: login })) }));

test("the report and the dashboard trust the configured engine alike, and never the viewer's own login", () => {
  const configured = "factory-bot";
  const issues = asLogin(openTasks(), configured);
  const panelOf = (recoveryEngine) =>
    dashboardOf(
      {
        issues,
        identities: { workflow: ENGINE, orchestrate: "the-viewer" },
        ...(recoveryEngine ? { recoveryEngine } : {}),
        killSwitch: "true",
        control: null,
        escalateAfterHours: 24,
        config: {},
      },
      { repo: "o/r", now: NOW },
    ).repos["o/r"].panels.recovery;
  const report = buildReport(
    { issues: [], openIssues: issues },
    { ...options, identity: configured, recoveryIdentity: undefined },
  );
  assert.equal(panelOf(configured).tracker.holds.active, report.ci_recovery.tracker.holds.active);
  assert.equal(panelOf(configured).tracker.holds.active, 3);
  assert.equal(panelOf(undefined), undefined, "the viewer's login is not the engine");
  const viewerNotes = asLogin(openTasks(), "the-viewer");
  const viewer = dashboardOf(
    {
      issues: viewerNotes,
      identities: { workflow: ENGINE, orchestrate: "the-viewer" },
      killSwitch: "true",
      control: null,
      escalateAfterHours: 24,
      config: {},
    },
    { repo: "o/r", now: NOW },
  ).repos["o/r"].panels.recovery;
  assert.equal(viewer, undefined, "notes by the viewer's own login count for nothing");
});

test("repair figures are unknown, not counts over closed tasks, when the open tasks were not read", () => {
  const read = {
    issues: [closedTask()],
    openIssues: null,
    openIssuesProblem: "the open read failed",
  };
  const { tracker } = buildReport(read, options).ci_recovery;
  assert.equal(tracker.repairs.state, "unknown");
  assert.equal(tracker.push_seconds.state, "unknown");
  assert.match(tracker.repairs.reason, /open read failed/);
  assert.equal(tracker.holds.state, "unknown", "the holds need the open tasks too");
  assert.match(tracker.holds.reason, /open read failed/);
  const text = renderText(buildReport(read, options));
  assert.match(text, /Repair runs: unknown \(the open read failed\)/);
  assert.doesNotMatch(text, /Repairs pushed, of all runs/);

  const model = dashboardOf(
    {
      issues: [],
      openProblem: "more than 100 open issues in x: the rest were not read",
      identities: { workflow: ENGINE, orchestrate: null },
      recoveryRecords: full().recoveryRecords,
      killSwitch: "true",
      control: null,
      escalateAfterHours: 24,
      config: {},
    },
    { repo: "o/r", now: NOW },
  );
  const rows = model.repos["o/r"].panels.recovery.rows;
  assert.match(rows.find((r) => r.label === "Repair runs").text, /^unknown \(more than 100/);
  assert.equal(rows.find((r) => r.label === "Repair runs").state, "unknown");
});

test("the dashboard's own read names the engine whose notes count, and ignores the viewer's login", () => {
  const configured = "factory-bot";
  const tracker = (author) => ({
    readState: () => ({ issues: asLogin(openTasks(), author) }),
    readHeadStatuses: () => ({}),
    defaultBranch: () => "main",
    readFile: () => null,
    readControl: () => null,
  });
  const gh = (args) =>
    args.join(" ").startsWith("api user")
      ? { status: 0, stdout: "the-viewer\n", stderr: "" }
      : { status: 1, stdout: "", stderr: "HTTP 404" };
  const read = (env, author) =>
    readDashboard({ gh, repo: "o/r", env, clock: () => NOW, tracker: tracker(author) });

  const set = read({ AGENT_KIT_FACTORY_IDENTITY: configured }, configured);
  assert.equal(set.recoveryEngine, configured);
  const panel = dashboardOf(set, { repo: "o/r", now: NOW }).repos["o/r"].panels.recovery;
  assert.equal(panel.tracker.holds.active, 3, "the configured engine's hold notes are counted");

  const unset = read({}, "the-viewer");
  assert.equal(unset.identities.orchestrate, "the-viewer", "orchestrate falls back to the viewer");
  assert.equal(unset.recoveryEngine, ENGINE);
  assert.equal(
    dashboardOf(unset, { repo: "o/r", now: NOW }).repos["o/r"].panels.recovery,
    undefined,
  );
});
