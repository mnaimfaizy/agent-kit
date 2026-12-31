// The Daily cap (#516, ADR 0042): the pure arithmetic of cli/src/factory/budget/,
// the shell's two reads and the notice write, the tracker's release read, and
// where each engine gets the owner's override. The sweep core's own cases (the
// reservation, skip-ahead, the midnight reset, missing totals, the override and
// the notices) are fixtures: scripts/fixtures/factory/sweep/budget-*.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  budgetFits,
  budgetFromConfig,
  budgetPercent,
  budgetStageCap,
  effectiveCap,
  noticeDue,
  parseBudgetNotice,
  renderBudgetNotice,
  todaysReleases,
  tokensSpent,
} from "../cli/src/factory/budget/budget.mjs";
import { runStageRelease } from "../cli/src/factory/claims/command.mjs";
import { UNREADABLE } from "../cli/src/factory/decision/plan.mjs";
import { renderDecisionRequest } from "../cli/src/factory/decision/request.mjs";
import { stageSpendsTokens } from "../cli/src/factory/limits/limits.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { budgetOf, sweep } from "../cli/src/factory/sweep/sweep-core.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";

const BOT = "github-actions[bot]";
const isEngine = (login) => String(login).replace(/\[bot\]$/, "") === "github-actions";
const NOW = Date.parse("2026-12-02T10:00:00Z");
const release = (claim, stage, tokens, extra = {}) => ({
  author: BOT,
  body: `<!-- factory:release v=1 claim=${claim} stage=${stage} attempt=1 outcome=done tokens=${tokens} -->`,
  createdAt: "2026-12-02T08:00:00Z",
  ...extra,
});

test("the effective cap is the owner's variable, else budget.daily_tokens, else none", () => {
  const config = { daily_tokens: 5_000_000, notify: ["alice"] };
  assert.deepEqual(effectiveCap({ budget: config }), {
    cap: 5_000_000,
    source: "budget.daily_tokens",
    notify: ["alice"],
  });
  assert.deepEqual(effectiveCap({ budget: config, override: "1500000" }), {
    cap: 1_500_000,
    source: "AGENT_KIT_FACTORY_DAILY_TOKENS",
    notify: ["alice"],
  });
  assert.deepEqual(effectiveCap({ budget: config, override: "" }).cap, 5_000_000);
  assert.deepEqual(effectiveCap({ budget: { notify: [] } }), { none: true });
  assert.deepEqual(effectiveCap({ override: "2000000" }).cap, 2_000_000);
  for (const bad of ["lots", "0", "-5", "1.5", "1e6", "9".repeat(20)]) {
    assert.ok(effectiveCap({ budget: config, override: bad }).error, `${bad} stops new Claims`);
  }
  assert.ok(
    effectiveCap({ budget: { notify: [], problem: "x" }, override: "1000" }).error,
    "a config that cannot be read is not rescued by the override: its limits make the reservation",
  );
});

test("budget and limits are read from the factory config, and a wrong value stops new Claims", () => {
  assert.deepEqual(budgetFromConfig(null), { value: { notify: [] } });
  assert.deepEqual(budgetFromConfig("{}"), { value: { notify: [] } });
  const full = budgetFromConfig(
    JSON.stringify({
      budget: { daily_tokens: 5000000, notify: ["@alice", "bob"] },
      limits: { plan: { turns: 1, minutes: 1, tokens: 7 } },
    }),
  );
  assert.deepEqual(full.value, {
    notify: ["alice", "bob"],
    limits: { plan: { turns: 1, minutes: 1, tokens: 7 } },
    daily_tokens: 5000000,
  });
  for (const budget of [
    { daily_tokens: 0 },
    { daily_tokens: "5000000" },
    { daily_tokens: 1.5 },
    { notify: "alice" },
    { notify: ["not a login!"] },
    [],
  ]) {
    assert.ok(budgetFromConfig(JSON.stringify({ budget })).problem, JSON.stringify(budget));
  }
  assert.ok(budgetFromConfig(JSON.stringify({ limits: [] })).problem);
  // A read that failed stops new Claims; a file that is not a JSON object names no cap
  // (and no Stage runs on it: stage-limits refuses it).
  assert.ok(budgetFromConfig(UNREADABLE).problem);
  assert.deepEqual(budgetFromConfig("not json"), { value: { notify: [] } });
  assert.deepEqual(budgetFromConfig("[]"), { value: { notify: [] } });
});

test("a Stage's cap is limits.<stage>.tokens, the starting value where the config names none", () => {
  assert.equal(budgetStageCap({ stage: "plan" }), 1_000_000);
  assert.equal(budgetStageCap({ stage: "build", size: "m" }), 4_000_000);
  assert.equal(budgetStageCap({ stage: "build" }), 8_000_000, "no size: the largest");
  const limits = { plan: { turns: 1, minutes: 1, tokens: 42 }, build: { s: { tokens: 5 } } };
  assert.equal(budgetStageCap({ limits, stage: "plan" }), 42);
  assert.equal(budgetStageCap({ limits, stage: "build", size: "s" }), 5);
  assert.equal(budgetStageCap({ limits, stage: "build", size: "m" }), null);
  assert.equal(budgetStageCap({ limits: { plan: { tokens: -1 } }, stage: "plan" }), null);
});

test("only the engine's release comments of today count, and an edited or unknown total is unknown", () => {
  const tally = (comments) =>
    todaysReleases({ comments, isEngine, nowMs: NOW }).get("build:a")?.tokens;
  assert.equal(tally([release("a", "build", 10)]), 10);
  assert.equal(tally([{ ...release("a", "build", 10), author: "mallory" }]), undefined);
  assert.equal(
    tally([release("a", "build", 10, { createdAt: "2026-12-01T23:59:59Z" })]),
    undefined,
    "yesterday's",
  );
  assert.equal(
    tally([release("a", "build", 10, { createdAt: "2026-12-03T00:00:00Z" })]),
    undefined,
    "tomorrow's",
  );
  assert.equal(tally([release("a", "build", "unknown")]), "unknown");
  assert.equal(tally([release("a", "build", 0, { updatedAt: "2026-12-02T09:00:00Z" })]), "unknown");
  assert.equal(tally([release("a", "build", 0, { editor: "mallory" })]), "unknown");
  assert.equal(
    tally([release("a", "build", 0, { updatedAt: "2026-12-02T08:00:00Z" })]),
    0,
    "an unedited comment",
  );
  assert.equal(tally([release("a", "build", 5), release("a", "build", 9)]), 9, "the worse total");
  assert.equal(tally([release("a", "build", 5), release("a", "build", "unknown")]), "unknown");
  assert.equal(tally([{ ...release("a", "build", 5), body: "tokens=5" }]), undefined);
});

test("spent is the totals, plus the full cap of an unknown total and of a run with no release", () => {
  const capFor = (stage) => ({ plan: 1000, build: 8000 })[stage] ?? null;
  const releases = new Map([
    ["plan:a", { stage: "plan", tokens: 300 }],
    ["build:b", { stage: "build", tokens: "unknown", issue: 3 }],
  ]);
  const got = tokensSpent({ releases, missing: [{ stage: "plan" }], capFor });
  assert.equal(got.spent, 300 + 8000 + 1000);
  assert.deepEqual(
    got.finished.map((r) => [r.stage, r.tokens, r.charged, r.claim]),
    [
      ["plan", 300, 300, undefined],
      ["build", "unknown", 8000, undefined],
      ["plan", "unknown", 1000, null],
    ],
    "one row per run, the unreleased one last, each charged as spent counts it",
  );
  assert.ok(tokensSpent({ releases, missing: [{ stage: "qa" }], capFor }).error);
});

test("a Stage fits only when spent, reserved and its own cap add up to the cap or less", () => {
  assert.equal(budgetFits({ cap: 10, spent: 4, reserved: 3, own: 3 }), true);
  assert.equal(budgetFits({ cap: 10, spent: 4, reserved: 3, own: 4 }), false);
  assert.equal(budgetPercent({ cap: 5_000_000, spent: 3_999_999 }), 79);
  assert.equal(budgetPercent({ cap: 5_000_000, spent: 4_000_000 }), 80);
});

test("a notice is due once per threshold per UTC day, the highest crossed", () => {
  const due = (spent, comments = []) =>
    noticeDue({ cap: 100, spent, nowMs: NOW, comments, isEngine });
  const posted = (threshold, extra = {}) => ({
    author: BOT,
    body: renderBudgetNotice({
      nowMs: NOW,
      threshold,
      cap: 100,
      spent: threshold,
      source: "budget.daily_tokens",
      notify: [],
    }),
    ...extra,
  });
  assert.equal(due(79), null);
  assert.equal(due(80), 80);
  assert.equal(due(100), 100, "a jump past 80% posts the 100% notice alone");
  assert.equal(due(120), 100);
  assert.equal(due(85, [posted(80)]), null);
  assert.equal(due(100, [posted(80)]), 100);
  assert.equal(due(100, [posted(100)]), null);
  assert.equal(due(100, [posted(100), posted(80)]), null);
  assert.equal(due(85, [posted(100)]), null, "the 80% notice is not posted after the 100% one");
  assert.equal(due(85, [posted(80, { author: "mallory" })]), 80);
  assert.equal(due(85, [posted(80, { editor: "mallory" })]), 80);
  assert.equal(due(85, [posted(80, { editor: BOT })]), null);
  const yesterday = {
    author: BOT,
    body: "<!-- factory:budget-notice v=1 day=2026-12-01 threshold=80 -->",
  };
  assert.equal(due(85, [yesterday]), 80);
});

test("a notice mentions budget.notify and names the cap and its source", () => {
  const body = renderBudgetNotice({
    nowMs: NOW,
    threshold: 80,
    cap: 5_000_000,
    spent: 4_100_000,
    source: "AGENT_KIT_FACTORY_DAILY_TOKENS",
    notify: ["alice", "bob"],
  });
  assert.deepEqual(parseBudgetNotice(body), { day: "2026-12-02", threshold: 80 });
  assert.match(body, /@alice @bob/);
  assert.match(body, /5000000 tokens/);
  assert.match(body, /`AGENT_KIT_FACTORY_DAILY_TOKENS`/);
  const config = renderBudgetNotice({
    nowMs: NOW,
    threshold: 100,
    cap: 5_000_000,
    spent: 5_000_000,
    source: "budget.daily_tokens",
    notify: [],
  });
  assert.match(config, /`budget\.daily_tokens` in the factory config/);
  assert.match(config, /no new Claim/);
  assert.match(config, /merges go on/);
  assert.equal(
    parseBudgetNotice("<!-- factory:budget-notice v=2 day=2026-12-02 threshold=80 -->"),
    null,
  );
});

// ---- the shell ----

function fakeTracker({ issues = [], releases, control = null, failRelease = false } = {}) {
  const calls = [];
  const comments = [];
  return {
    calls,
    comments,
    readState() {
      calls.push("readState");
      return { issues: structuredClone(issues), truncated: [] };
    },
    readReleases(since) {
      calls.push(`readReleases ${since}`);
      if (failRelease) throw new Error("gh api failed");
      return releases ?? [];
    },
    readControl() {
      calls.push("readControl");
      return control;
    },
    postComment(issue, body) {
      calls.push(`postComment ${issue}`);
      comments.push({ issue, body });
      return { id: 1 };
    },
    claim() {
      calls.push("claim");
      return 1000;
    },
    readClaim() {
      return [];
    },
    setState() {},
    release() {},
    comment() {},
  };
}
const engine = { name: "workflow", identity: BOT, startStage() {}, cancelStage() {} };
const sweepWith = (tracker, config, extra = {}) => {
  const log = [];
  const result = runSweep({
    tracker,
    engine,
    config,
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: (i, a) => `n${i}a${a}`,
    log: (l) => log.push(l),
    ...extra,
  });
  return { ...result, log };
};
const queued = { number: 7, labels: ["factory:queued", "ready-for-agent"], comments: [] };

test("with a cap named the shell reads the day's releases from 00:00 UTC and the control issue, and posts the notice", () => {
  const tracker = fakeTracker({
    issues: [],
    releases: [{ ...release("a", "build", 4_100_000), issue: 3 }],
    control: { number: 2, comments: [] },
  });
  const { results } = sweepWith(tracker, {
    budget: { daily_tokens: 5_000_000, notify: ["alice"] },
  });
  assert.deepEqual(tracker.calls, [
    "readState",
    "readReleases 2026-12-02T00:00:00Z",
    "readControl",
    "postComment 2",
  ]);
  assert.equal(results.at(-1).action.type, "budget-notice");
  assert.match(tracker.comments[0].body, /@alice/);
});

test("with no cap named no release is read", () => {
  const tracker = fakeTracker({ issues: [queued] });
  sweepWith(tracker, { budget: { notify: [] } });
  assert.deepEqual(
    tracker.calls.filter((c) => c.startsWith("read")),
    ["readState", "readControl"],
    "the control issue is read for the incident records alone",
  );
});

test("a spend that cannot be read starts nothing and says why", () => {
  const tracker = fakeTracker({ issues: [queued], failRelease: true });
  const { results, log } = sweepWith(tracker, { budget: { daily_tokens: 5_000_000, notify: [] } });
  assert.ok(!tracker.calls.includes("claim"));
  assert.ok(results.every((r) => r.action.type === "notice"));
  assert.ok(log.some((l) => /tokens spent today could not be read/.test(l)));
});

test("a failed notice write fails that action and nothing else", () => {
  const tracker = fakeTracker({
    issues: [queued],
    releases: [{ ...release("a", "build", 4_000_000), issue: 3 }],
    control: { number: 2, comments: [] },
  });
  tracker.postComment = () => {
    throw new Error("comment refused");
  };
  const { results } = sweepWith(tracker, { budget: { daily_tokens: 5_000_000, notify: [] } });
  assert.equal(results.find((r) => r.action.type === "budget-notice").status, "failed");
  assert.ok(tracker.calls.includes("claim"), "the plan still fits and starts");
});

test("with the Kill switch off nothing is read for the cap either", () => {
  const tracker = fakeTracker({ issues: [queued] });
  sweepWith(tracker, { budget: { daily_tokens: 5, notify: [] } }, { killSwitch: "false" });
  assert.deepEqual(tracker.calls, []);
});

// ---- the tracker ----

test("the tracker reads every release comment since a UTC time, closed issues included, and keeps releases and Claims only", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    return {
      status: 0,
      stdout: JSON.stringify([
        [
          {
            id: 1,
            issue_url: "https://api.github.com/repos/o/r/issues/42",
            user: { login: BOT },
            body: "<!-- factory:release v=1 claim=a stage=plan attempt=1 outcome=done tokens=5 -->",
            created_at: "2026-12-02T08:00:00Z",
            updated_at: "2026-12-02T08:00:00Z",
          },
          {
            id: 2,
            issue_url: "x/1",
            user: { login: "bob" },
            body: "hello",
            created_at: "t",
            updated_at: "t",
          },
        ],
      ]),
      stderr: "",
    };
  };
  const tracker = createGithubTracker({ gh, repo: "o/r" });
  const found = tracker.readReleases("2026-12-02T00:00:00Z");
  assert.deepEqual(calls[0], [
    "api",
    "repos/o/r/issues/comments?since=2026-12-02T00:00:00Z&per_page=100",
    "--paginate",
    "--slurp",
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].issue, 42);
  assert.equal(found[0].updatedAt, "2026-12-02T08:00:00Z");
  assert.throws(() => tracker.readReleases("yesterday"), /not a UTC time/);
  assert.throws(
    () =>
      createGithubTracker({
        gh: () => ({ status: 1, stdout: "", stderr: "boom" }),
        repo: "o/r",
      }).readReleases("2026-12-02T00:00:00Z"),
    /failed/,
  );
});

test("the tracker keeps the engine's Claim comments with the releases, for a Claim on an issue the sweep did not read", () => {
  const claim =
    "<!-- factory:claim v=1 engine=workflow claim=a stage=plan attempt=1 run=9 expires=2026-12-02T09:00:00Z -->";
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    return {
      status: 0,
      stdout: JSON.stringify([
        [
          {
            id: 1,
            issue_url: "https://api.github.com/repos/o/r/issues/4",
            user: { login: BOT },
            body: claim,
            created_at: "2026-12-02T08:00:00Z",
            updated_at: "2026-12-02T08:00:00Z",
          },
        ],
      ]),
      stderr: "",
    };
  };
  const found = createGithubTracker({ gh, repo: "o/r" }).readReleases("2026-12-02T00:00:00Z");
  assert.equal(
    calls.filter((c) => c[1] === "graphql").length,
    0,
    "no edited Claim, no editor read",
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].issue, 4);
  assert.equal(found[0].body, claim);
  assert.equal(found[0].editor, null);
});

test("an edited lost-race Claim on an issue the sweep did not read counts its full cap through the real read", () => {
  const claim = (extra) =>
    `<!-- factory:claim v=1 engine=workflow claim=p4 stage=plan attempt=1 run=900 expires=2026-12-02T08:30:00Z${extra} -->`;
  const read = (editor) => {
    const calls = [];
    const gh = (args) => {
      calls.push(args);
      if (args[1] === "graphql") {
        return {
          status: 0,
          stdout: JSON.stringify({
            data: { nodes: [{ id: "IC_4", editor: editor ? { login: editor } : null }] },
          }),
          stderr: "",
        };
      }
      return {
        status: 0,
        stdout: JSON.stringify([
          [
            {
              id: 11,
              node_id: "IC_4",
              issue_url: "https://api.github.com/repos/o/r/issues/4",
              user: { login: BOT },
              body: claim(" released=lost-race"),
              created_at: "2026-12-02T08:00:00Z",
              updated_at: "2026-12-02T08:40:00Z",
            },
          ],
        ]),
        stderr: "",
      };
    };
    return {
      calls,
      found: createGithubTracker({ gh, repo: "o/r" }).readReleases("2026-12-02T00:00:00Z"),
    };
  };
  const spentWith = (comments) => {
    const actions = sweep({
      read: { issues: [queued], spend: { comments }, control: { number: 1, comments: [] } },
      config: { budget: { daily_tokens: 1_500_000, notify: [] } },
      killSwitch: "true",
      now: NOW,
      ctx: { engine, run: "1", nonce: (i, a) => `n${i}a${a}` },
    });
    return actions.some((a) => a.type === "claim");
  };
  // Someone else edited it: void, so it loses its `released` mark and counts its 1000000 cap.
  const edited = read("mallory");
  assert.equal(edited.found[0].editor, "mallory");
  assert.equal(spentWith(edited.found), false, "the plan (1000000) does not fit 1500000 - 1000000");
  // The engine's own edit (the release it wrote) is trusted: it ran nothing.
  const own = read(BOT);
  assert.equal(spentWith(own.found), true);
  // The editor read is one GraphQL call, made because an edited Claim exists.
  assert.equal(own.calls.filter((c) => c[1] === "graphql").length, 1);
});

test("an edited Claim of any kind has its editor read, and a day with no edited Claim reads none", () => {
  const body =
    "<!-- factory:claim v=1 engine=workflow claim=b4 stage=qa attempt=1 run=900 expires=2026-12-02T08:30:00Z released=expired -->";
  const run = (updatedAt) => {
    const calls = [];
    const gh = (args) => {
      calls.push(args);
      if (args[1] === "graphql") {
        return {
          status: 0,
          stdout: JSON.stringify({
            data: { nodes: [{ id: "IC_4", editor: { login: "mallory" } }] },
          }),
          stderr: "",
        };
      }
      return {
        status: 0,
        stdout: JSON.stringify([
          [
            {
              id: 11,
              node_id: "IC_4",
              issue_url: "https://api.github.com/repos/o/r/issues/4",
              user: { login: BOT },
              body,
              created_at: "2026-12-02T08:00:00Z",
              updated_at: updatedAt,
            },
          ],
        ]),
        stderr: "",
      };
    };
    return {
      calls,
      found: createGithubTracker({ gh, repo: "o/r" }).readReleases("2026-12-02T00:00:00Z"),
    };
  };
  const edited = run("2026-12-02T08:40:00Z");
  assert.equal(edited.found[0].editor, "mallory");
  assert.equal(edited.calls.filter((c) => c[1] === "graphql").length, 1);
  const untouched = run("2026-12-02T08:00:00Z");
  assert.equal(untouched.found[0].editor, null);
  assert.equal(untouched.calls.filter((c) => c[1] === "graphql").length, 0);
});

test("only the engine's edited Claims have their editor read, so an outsider's comment cannot stop the read", () => {
  const body =
    "<!-- factory:claim v=1 engine=workflow claim=x4 stage=plan attempt=1 run=900 expires=2026-12-02T08:30:00Z -->";
  const outsider = {
    id: 21,
    node_id: "IC_21",
    issue_url: "https://api.github.com/repos/o/r/issues/4",
    user: { login: "stranger" },
    body,
    created_at: "2026-12-02T08:00:00Z",
    updated_at: "2026-12-02T08:40:00Z",
  };
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    // A deleted outsider comment would make a GraphQL read of it fail.
    if (args[1] === "graphql") return { status: 1, stdout: "", stderr: "not found" };
    return { status: 0, stdout: JSON.stringify([[outsider]]), stderr: "" };
  };
  const found = createGithubTracker({ gh, repo: "o/r" }).readReleases("2026-12-02T00:00:00Z", {
    isEngine,
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].editor, null);
  assert.equal(calls.filter((c) => c[1] === "graphql").length, 0);
  // The shell hands the engine's identity to the read.
  let seen;
  const tracker = fakeTracker({ issues: [queued] });
  const readReleases = tracker.readReleases;
  tracker.readReleases = (since, options) => {
    seen = options;
    return readReleases(since);
  };
  sweepWith(tracker, { budget: { daily_tokens: 5_000_000, notify: [] } });
  assert.equal(seen.isEngine(BOT), true);
  assert.equal(seen.isEngine("stranger"), false);
});

// ---- QA counts 0 ----

test("only QA spends no tokens, and a QA release writes tokens=0, so this fails when QA starts spending", () => {
  assert.equal(stageSpendsTokens("qa"), false);
  for (const stage of ["plan", "build", "review", "security"]) {
    assert.equal(stageSpendsTokens(stage), true, stage);
  }
  const posted = [];
  const tracker = {
    readComments: () => [],
    postComment: (issue, body) => posted.push(body),
  };
  const code = runStageRelease({
    gh: () => {
      throw new Error("no gh");
    },
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      "--issue",
      "7",
      "--claim",
      "n7a1",
      "--attempt",
      "1",
      "--stage",
      "qa",
      "--outcome",
      "done",
    ],
    readFile: () => null,
    out: () => {},
    err: () => {},
    tracker,
  });
  assert.equal(code, 0);
  assert.match(posted[0], /stage=qa .* tokens=0 -->/);
});

// ---- the override: both engines run the same module ----

function runWith({ env, ghVariable }) {
  const tracker = fakeTracker({
    issues: [queued],
    releases: [{ ...release("a", "build", 1_000_000), issue: 3 }],
  });
  tracker.defaultBranch = () => "main";
  tracker.readFile = () => JSON.stringify({ budget: { daily_tokens: 5_000_000, notify: [] } });
  const ghCalls = [];
  const gh = (args) => {
    // The reporting policy of the default branch, which this repository has none of.
    if (args.at(-1).includes("/contents/.github/agent-kit?"))
      return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
    ghCalls.push(args.join(" "));
    return ghVariable(args);
  };
  const lines = [];
  runFromEnvironment({
    gh,
    env: { GITHUB_REPOSITORY: "o/r", AGENT_KIT_FACTORY_ENABLED: "true", ...env },
    clock: () => NOW,
    nonce: () => "n7",
    tracker,
    engine,
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  return { tracker, ghCalls, lines };
}

test("the owner's variable comes from the environment when the dispatcher passes it in", () => {
  const { tracker, ghCalls } = runWith({
    env: { AGENT_KIT_FACTORY_DAILY_TOKENS: "1500000" },
    ghVariable: () => assert.fail("no variable read when the environment has it"),
  });
  assert.deepEqual(ghCalls, []);
  assert.ok(!tracker.calls.includes("claim"), "1000000 spent + 1000000 > 1500000");
});

test("an empty value in the environment is no override", () => {
  const { tracker } = runWith({
    env: { AGENT_KIT_FACTORY_DAILY_TOKENS: "" },
    ghVariable: () => assert.fail("no read"),
  });
  assert.ok(tracker.calls.includes("claim"));
});

test("with no value in the environment the repository variable is read, as a local engine does", () => {
  const { tracker, ghCalls } = runWith({
    env: {},
    ghVariable: () => ({
      status: 0,
      stdout: JSON.stringify({ name: "X", value: "1500000" }),
      stderr: "",
    }),
  });
  assert.deepEqual(ghCalls, ["api repos/o/r/actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS"]);
  assert.ok(!tracker.calls.includes("claim"));
});

test("a variable that is not there is no override; one that cannot be read stops new Claims", () => {
  const missing = runWith({
    env: {},
    ghVariable: () => ({ status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }),
  });
  assert.ok(missing.tracker.calls.includes("claim"));
  const broken = runWith({
    env: {},
    ghVariable: () => ({ status: 1, stdout: "", stderr: "HTTP 502" }),
  });
  assert.ok(!broken.tracker.calls.includes("claim"));
});

test("a refused run's release is an ordinary 0: it spends 0, an unknown one its cap, a Claim with no release its cap (#689)", () => {
  const capFor = (stage) => ({ plan: 1000, review: 600, build: 8000 })[stage] ?? null;
  const at = (...rows) => new Map(rows.map((r, i) => [`${r.stage}:${i}`, r]));
  const refused = { stage: "review", tokens: 0, issue: 3 };
  assert.equal(tokensSpent({ releases: at(refused), missing: [], capFor }).spent, 0);
  assert.equal(
    tokensSpent({ releases: at({ ...refused, tokens: "unknown" }), missing: [], capFor }).spent,
    600,
  );
  assert.equal(
    tokensSpent({ releases: at(), missing: [{ stage: "review", issue: 3 }], capFor }).spent,
    600,
  );
  // A refused release read through the spend read is 0 for the engine's comment only.
  const body = (claim) =>
    `<!-- factory:release v=1 claim=${claim} stage=review attempt=1 outcome=failed tokens=0 -->\nFactory release: review stage, attempt 1, outcome failed, 0 tokens.\nRefused: advisories-token`;
  const tally = (comments) =>
    todaysReleases({ comments, isEngine, nowMs: NOW }).get("review:a")?.tokens;
  assert.equal(tally([release("a", "review", 0, { body: body("a") })]), 0);
  assert.equal(
    tally([{ ...release("a", "review", 0, { body: body("a") }), author: "mallory" }]),
    undefined,
    "a refused release from another identity is no evidence",
  );
});

// budgetOf() (#716): the Daily cap's reservation, pure, shared by the sweep and the dashboard.
const FIXTURES = new URL("./fixtures/factory/sweep/", import.meta.url);
const ENGINE = { name: "workflow", identity: "github-actions[bot]" };
const fixtureOf = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), "utf8"));
const budgetOfFixture = (name, engine = ENGINE) => {
  const fixture = fixtureOf(name);
  return budgetOf({ read: fixture.read, config: fixture.config, engine, now: fixture.now });
};

test("a build whose size was raised by option number is reserved at the raised cap", () => {
  const fixture = fixtureOf("budget-a-build-is-reserved-at-the-size-a-persons-answer-raised");
  const request = {
    id: 4,
    author: "github-actions[bot]",
    body: renderDecisionRequest({
      attempt: 1,
      plan: 1,
      kinds: ["questions"],
      title: "Size",
      intro: "Bigger?",
      questions: [
        { question: "Raise it?", options: ["size: l", "no"], recommendation: "1", evidence: "e" },
      ],
    }),
  };
  const comments = fixture.read.issues[0].comments;
  const reply = comments.pop();
  comments.push(request, { ...reply, body: "A1: 1" });
  const actions = sweep({
    read: fixture.read,
    config: fixture.config,
    killSwitch: fixture.killSwitch,
    now: fixture.now,
    ctx: { engine: ENGINE, run: "1", nonce: (i, a) => `n${i}a${a}` },
  });
  assert.deepEqual(actions, fixture.expect);
});

test("a build whose size answer holds a control character is reserved at the raised cap", () => {
  const fixture = fixtureOf("budget-a-build-is-reserved-at-the-size-a-persons-answer-raised");
  const request = {
    id: 4,
    author: "github-actions[bot]",
    body: renderDecisionRequest({
      attempt: 1,
      plan: 1,
      kinds: ["questions"],
      title: "Size",
      intro: "Bigger?",
      questions: [
        { question: "Raise it?", options: ["size: l", "no"], recommendation: "1", evidence: "e" },
      ],
    }),
  };
  const comments = fixture.read.issues[0].comments;
  const reply = comments.pop();
  comments.push(request, { ...reply, body: "A1: size:\x07l" });
  const actions = sweep({
    read: fixture.read,
    config: fixture.config,
    killSwitch: fixture.killSwitch,
    now: fixture.now,
    ctx: { engine: ENGINE, run: "1", nonce: (i, a) => `n${i}a${a}` },
  });
  assert.deepEqual(actions, fixture.expect);
});

test("budgetOf() is null when no cap is named", () => {
  const fixture = fixtureOf("budget-running-stages-are-reserved-at-their-full-cap");
  assert.equal(
    budgetOf({ read: fixture.read, config: {}, engine: ENGINE, now: fixture.now }),
    null,
  );
  assert.equal(
    budgetOf({ read: fixture.read, config: undefined, engine: ENGINE, now: fixture.now }),
    null,
  );
});

test("budgetOf() is blocked, and reserves nothing, when the cap cannot be read", () => {
  const state = budgetOfFixture("budget-an-invalid-budget-in-the-config-stops-new-claims");
  assert.equal(
    state.blocked,
    "the Daily cap is not readable: budget.daily_tokens must be a whole number of 1 or more",
  );
  assert.equal(state.spent, 0);
  assert.equal(state.reservedTotal, 0);
});

test("budgetOf() is blocked when the spend read failed", () => {
  const state = budgetOfFixture("budget-tokens-spent-that-cannot-be-read-stop-new-claims");
  assert.equal(state.blocked, "tokens spent today could not be read (gh api failed)");
  assert.equal(state.cap, 5_000_000);
  assert.equal(state.source, "budget.daily_tokens");
});

test("budgetOf() reserves a live Claim's Stage cap and counts a release as spent", () => {
  const state = budgetOfFixture("budget-running-stages-are-reserved-at-their-full-cap");
  assert.equal(state.blocked, null);
  assert.deepEqual(state.notify, ["alice", "bob"]);
  assert.equal(state.spent, 2_000_000, "the release on #9 is spent");
  assert.equal(state.reservedTotal, 2_000_000, "#5's build at size s is reserved");
  assert.deepEqual([...state.reservedBy], [[5, 2_000_000]]);
  assert.deepEqual([...state.heldBy.get(5)], [["build", 2_000_000]]);
  assert.equal(state.capFor("plan", 7), 1_000_000);
});

test("budgetOf() reserves one cap for a Stage whose check is pending", () => {
  const state = budgetOfFixture(
    "budget-a-live-security-claim-with-its-check-pending-reserves-one-cap",
  );
  assert.equal(state.reservedTotal, 2_000_000);
  assert.deepEqual([...state.heldBy.get(6)], [["security", 2_000_000]]);
  const qa = budgetOfFixture("budget-a-qa-and-security-stage-awaiting-checks-are-reserved");
  assert.ok(qa.reservedTotal > 0, "a pending check holds its Stage's cap");
});

test("budgetOf() counts a voided Claim at the largest Stage cap", () => {
  const state = budgetOfFixture(
    "budget-an-edited-claim-on-an-open-issue-counts-the-largest-cap-whatever-its-stage-says",
  );
  assert.equal(state.spent, 8_000_000);
  assert.equal(state.reservedTotal, 0);
});

test("budgetOf() is pure: it reads nothing it was not given, changes nothing, and repeats", () => {
  const fixture = fixtureOf("budget-running-stages-are-reserved-at-their-full-cap");
  const input = { read: fixture.read, config: fixture.config, engine: ENGINE, now: fixture.now };
  const before = JSON.stringify(input);
  const first = budgetOf(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(budgetOf(input).reservedTotal, first.reservedTotal);
  // The sweep reserves on its own copy: a caller's numbers stay the pre-claim ones.
  sweep({
    read: fixture.read,
    config: fixture.config,
    killSwitch: "true",
    now: fixture.now,
    ctx: { engine: ENGINE, run: "1", nonce: (i, a) => `n${i}a${a}` },
  });
  assert.equal(first.reservedTotal, 2_000_000);
  assert.deepEqual([...first.reservedBy], [[5, 2_000_000]]);
});

test("budgetOf() gives the spent and reserved numbers the sweep's Daily cap wait names", () => {
  for (const name of [
    "budget-a-stage-that-does-not-fit-waits-and-the-task-stays-queued",
    "budget-a-qa-and-security-stage-that-does-not-fit-waits",
    "budget-an-edited-claim-on-an-open-issue-counts-the-largest-cap-whatever-its-stage-says",
  ]) {
    const fixture = fixtureOf(name);
    const state = budgetOf({
      read: fixture.read,
      config: fixture.config,
      engine: ENGINE,
      now: fixture.now,
    });
    const actions = sweep({
      read: fixture.read,
      config: fixture.config,
      killSwitch: "true",
      now: fixture.now,
      ctx: { engine: ENGINE, run: "1", nonce: (i, a) => `n${i}a${a}` },
    });
    const waits = actions.filter((a) => a.code === "daily-cap-wait");
    assert.ok(waits.length > 0, name);
    // The first wait of the sweep is the one decided on the pre-claim numbers.
    const [, spent, reserved] = waits[0].message.match(/(\d+) spent \+ (\d+) reserved/) ?? [];
    assert.ok(spent !== undefined, `${name}: ${waits[0].message}`);
    assert.equal(state.spent, Number(spent), name);
    assert.equal(
      state.reservedTotal - (state.reservedBy.get(waits[0].issue) ?? 0),
      Number(reserved),
      name,
    );
  }
});

test("budgetOf() walks the issues in the sweep's order: queued tasks oldest-queued first", () => {
  const live = (n) => ({
    number: n,
    labels: ["factory:queued"],
    timeline: [
      {
        kind: "labeled",
        label: "factory:queued",
        at: n === 3 ? "2026-12-01T00:00:00Z" : "2026-12-02T00:00:00Z",
      },
    ],
    comments: [
      {
        id: n,
        author: BOT,
        body: `<!-- factory:claim v=1 engine=workflow claim=p${n} stage=plan attempt=1 run=9 expires=2026-12-02T12:00:00Z -->`,
        createdAt: "2026-12-02T09:00:00Z",
      },
    ],
  });
  const state = budgetOf({
    read: { issues: [live(2), live(3)], spend: { comments: [] } },
    config: { budget: { daily_tokens: 9_000_000, notify: [] } },
    engine: ENGINE,
    now: "2026-12-02T10:00:00Z",
  });
  assert.deepEqual([...state.reservedBy.keys()], [3, 2], "#3 was queued first");
});

// #731: a refused Stage's release reads as a refusal, and still spends nothing.
test("the release a refused Stage leaves spends nothing, not the Stage's cap", () => {
  const posted = [];
  const tracker = {
    readComments: () => [],
    postComment: (issue, body) => posted.push(body),
  };
  const code = runStageRelease({
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7", "--claim", "s7a1", "--attempt", "1", "--stage", "security"].concat([
      "--exit-code",
      "1",
      "--launcher-code",
      "none",
      "--refused",
      "advisories-token",
    ]),
    out: () => {},
    err: () => {},
    tracker,
  });
  assert.equal(code, 0);
  assert.match(posted[0], /refused before it started/);
  const releases = todaysReleases({
    comments: [{ author: BOT, body: posted[0], createdAt: "2026-12-02T08:00:00Z" }],
    isEngine,
    nowMs: NOW,
  });
  assert.equal(tokensSpent({ releases, missing: [], capFor: () => 1_000_000 }).spent, 0);
});

// a Token split is evidence only from the engine's own unedited release.
test("the usage line of a release is read from the engine's unedited comment alone", () => {
  const usageBody = (tokens, line = "input=3 cache_write=7 cache_read=11 output=5") =>
    `<!-- factory:release v=1 claim=a stage=build attempt=1 outcome=done tokens=${tokens} -->\n<!-- factory:usage v=1 ${line} model=m-1 credential=subscription -->\nFactory release: build stage, attempt 1, outcome done, ${tokens} tokens.`;
  const read = (comment) =>
    todaysReleases({ comments: [comment], isEngine, nowMs: NOW }).get("build:a");
  const made = read(release("a", "build", 26, { body: usageBody(26) }));
  assert.deepEqual(made.usage, {
    split: { input: 3, cacheWrite: 7, cacheRead: 11, output: 5 },
    model: "m-1",
    credential: "subscription",
    reliable: true,
  });
  assert.equal(made.tokens, 26);
  assert.equal(
    read(release("a", "build", 27, { body: usageBody(27) })).usage.reliable,
    false,
    "kinds that do not add up are unreliable, and the total stays",
  );
  assert.equal(read(release("a", "build", 27, { body: usageBody(27) })).tokens, 27);
  for (const edit of [{ updatedAt: "2026-12-02T09:00:00Z" }, { editor: "mallory" }]) {
    const edited = read(release("a", "build", 26, { body: usageBody(26), ...edit }));
    assert.equal(edited.usage, null, "an edited release");
    assert.equal(edited.tokens, "unknown");
  }
  assert.equal(
    todaysReleases({
      comments: [release("a", "build", 26, { body: usageBody(26), author: "mallory" })],
      isEngine,
      nowMs: NOW,
    }).size,
    0,
    "written by anyone else",
  );
  assert.equal(read(release("a", "build", 26)).usage, null, "an older Caller's release has none");
  const both = todaysReleases({
    comments: [
      release("a", "build", 26, { body: usageBody(26) }),
      release("a", "build", 26, { body: usageBody(26), editor: "mallory" }),
    ],
    isEngine,
    nowMs: NOW,
  }).get("build:a");
  assert.equal(both.tokens, "unknown");
  assert.equal(both.usage, null, "a split never outlives its total");
});

test("a release keeps when it ended and what it ended as, from the comment whose total won", () => {
  const first = release("a", "build", 10, { createdAt: "2026-12-02T06:00:00Z" });
  const later = release("a", "build", 20, {
    createdAt: "2026-12-02T08:00:00Z",
    body: release("a", "build", 20).body.replace("outcome=done", "outcome=failed"),
  });
  const one = todaysReleases({ comments: [first], isEngine, nowMs: NOW }).get("build:a");
  assert.deepEqual([one.endedAt, one.outcome], ["2026-12-02T06:00:00Z", "done"]);
  const both = todaysReleases({ comments: [first, later], isEngine, nowMs: NOW }).get("build:a");
  assert.deepEqual(
    [both.tokens, both.endedAt, both.outcome],
    [20, "2026-12-02T08:00:00Z", "failed"],
  );
});

test("budgetOf() lists the day's finished runs, each charged as spent counts it", () => {
  const read = {
    issues: [],
    spend: {
      comments: [
        { ...release("a", "plan", 100), issue: 1 },
        { ...release("b", "build", "unknown"), issue: 2 },
        { ...release("c", "qa", 0), issue: 3 },
        { ...release("d", "review", 7, { editor: "mallory" }), issue: 4 },
      ],
    },
  };
  const budget = budgetOf({
    read,
    config: { budget: { notify: [], daily_tokens: 50_000_000 } },
    engine: { name: "workflow", identity: BOT },
    now: NOW,
  });
  const by = Object.fromEntries(budget.finished.map((r) => [r.issue, r]));
  assert.deepEqual([by[1].charged, by[1].tokens], [100, 100]);
  assert.deepEqual([by[2].charged, by[2].tokens], [8_000_000, "unknown"]);
  assert.equal(by[3].charged, 0, "a QA run spends nothing");
  assert.deepEqual([by[4].tokens, by[4].usage], ["unknown", null]);
  assert.equal(
    budget.finished.reduce((sum, r) => sum + r.charged, 0),
    budget.spent,
    "the runs add up to spent",
  );
});

test("the recovery budget decides a fit with the Daily cap's own rule", () => {
  const source = readFileSync(
    new URL("../cli/src/ci-recovery/budget.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /import \{ budgetFits \} from "\.\.\/factory\/budget\/budget\.mjs"/);
  assert.equal(budgetFits({ cap: 10, spent: 4, reserved: 3, own: 3 }), true);
  assert.equal(budgetFits({ cap: 10, spent: 4, reserved: 3, own: 4 }), false);
});

// A security hold changes no charge: a held run's unknown or missing total counts its full cap once,
// on the day its release or Claim was written, and not again the next day while the hold stands.
const heldRun = ({ released = true, hold = true } = {}) => {
  const H = "a".repeat(40);
  const at = "2026-12-02T08:00:00Z";
  const claim = {
    id: 2,
    issue: 7,
    author: BOT,
    createdAt: at,
    body: `<!-- factory:claim v=1 engine=workflow claim=s1 stage=security attempt=1 run=900 expires=2026-12-02T09:00:00Z released=held -->\n<!-- factory:claim-head v=1 head=${H} -->\nFactory claim.`,
  };
  const comments = [
    claim,
    ...(released ? [{ ...release("s1", "security", "unknown"), id: 3, issue: 7 }] : []),
    ...(hold
      ? [
          {
            id: 4,
            issue: 7,
            author: BOT,
            editor: BOT,
            createdAt: "2026-12-02T08:30:00Z",
            body: `<!-- factory:hold v=1 kind=usage claim=s1 head=${H} readds=1 -->\nHeld.`,
          },
        ]
      : []),
  ];
  return {
    issues: [
      {
        number: 7,
        title: "Issue 7",
        labels: hold ? ["factory:checking", "factory:paused"] : ["factory:checking"],
        comments,
        pulls: [{ number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: H }],
      },
    ],
    statuses: {},
    spend: { comments: comments.filter((c) => c.id !== 4) },
  };
};

test("a held security run is charged its full cap once, on its day, and not again the next day", () => {
  const config = { budget: { daily_tokens: 100000000, notify: [] } };
  const spentOn = (read, now) => budgetOf({ read, config, engine: ENGINE, now });
  for (const released of [true, false]) {
    const day = spentOn(heldRun({ released }), "2026-12-02T10:00:00Z");
    const unheld = spentOn(heldRun({ released, hold: false }), "2026-12-02T10:00:00Z");
    assert.ok(day.spent > 0, `charged on its day (release ${released})`);
    assert.equal(day.spent, unheld.spent, "the hold, its record and its re-add change nothing");
    const next = spentOn(heldRun({ released }), "2026-12-03T10:00:00Z");
    assert.equal(next.spent, 0, `not charged again the next day (release ${released})`);
    assert.equal(next.reservedBy.size, 0, "nothing is reserved for a held run");
  }
});
