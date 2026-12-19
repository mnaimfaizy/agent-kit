// The sweep shell's contract suite, over a fake tracker and a fake engine: it
// applies the core's actions in order, reads a Claim back before the move,
// writes nothing while the Kill switch is off, and stops an issue's chain on a
// failed action.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { parseClaim, releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";

const NOW = Date.parse("2026-12-02T10:00:00Z");
const BOT = "github-actions[bot]";

// An in-memory tracker with the adapter's named operations. Every call is logged.
function fakeTracker(issues, { failOn } = {}) {
  const calls = [];
  let nextId = 1000;
  const state = new Map(
    issues.map((i) => [
      i.number,
      { ...i, labels: [...i.labels], comments: [...(i.comments ?? [])] },
    ]),
  );
  const log = (...call) => {
    calls.push(call);
    if (failOn && failOn(call)) throw new Error(`injected failure on ${call[0]}`);
  };
  return {
    calls,
    state,
    statuses: {},
    readHeadStatuses(shas) {
      log("readHeadStatuses");
      return Object.fromEntries(shas.map((sha) => [sha, this.statuses[sha] ?? []]));
    },
    // Each head's checks and statuses by name (#707); a thrown Error stands for an unread head.
    checks: {},
    readFailedChecks(sha) {
      log("readFailedChecks", sha);
      const checks = this.checks[sha];
      if (checks instanceof Error) throw checks;
      return (checks ?? []).filter((c) => c.state === "failure").map((c) => c.name);
    },
    readState() {
      log("readState");
      return { issues: [...state.values()].map((i) => structuredClone(i)), truncated: [] };
    },
    setState(issue, from, to) {
      log("setState", issue, from, to);
      const i = state.get(issue);
      i.labels = i.labels.filter((l) => l !== `factory:${from}`).concat(`factory:${to}`);
    },
    claim(issue, body) {
      log("claim", issue);
      const id = nextId++;
      state.get(issue).comments.push({ id, author: BOT, body });
      return id;
    },
    readClaim(issue) {
      log("readClaim", issue);
      return structuredClone(state.get(issue).comments);
    },
    release(commentId, reason) {
      log("release", commentId, reason);
      for (const i of state.values())
        for (const c of i.comments)
          if (c.id === commentId) c.body = releaseClaimBody(c.body, reason);
    },
    comment(issue, body) {
      log("comment", issue);
      state.get(issue).comments.push({ id: nextId++, author: BOT, body });
    },
    // A pull request's comments, as the issue-comments read gives them (a person's comment too).
    pullComments: new Map(),
    readComments(pull) {
      log("readComments", pull);
      return structuredClone(this.pullComments.get(pull) ?? []);
    },
    closePull(pull, body) {
      log("closePull", pull);
      for (const i of state.values())
        for (const p of i.pulls ?? []) if (p.number === pull) p.state = "CLOSED";
      this.pullComments.set(pull, [...(this.pullComments.get(pull) ?? []), { author: BOT, body }]);
    },
  };
}

function fakeEngine({ failFor, failCancel } = {}) {
  const started = [];
  return {
    name: "workflow",
    identity: BOT,
    started,
    cancelled: [],
    cancelStage(action) {
      if (failCancel) throw new Error("run list refused");
      this.cancelled.push(action);
    },
    startStage(action) {
      if (failFor === action.issue) throw new Error("dispatch refused");
      started.push(action);
    },
  };
}

const sweepOnce = (tracker, engine, extra = {}) =>
  runSweep({
    tracker,
    engine,
    killSwitch: "true",
    clock: () => NOW,
    run: "1001",
    nonce: (issue, attempt) => `n${issue}a${attempt}`,
    ...extra,
  });

const queued = (number, extra = []) => ({
  number,
  labels: ["factory:queued", "ready-for-agent", ...extra],
  comments: [],
});

test("a queued, ready issue is claimed, read back, moved to planning, and its Stage started, in that order", () => {
  const tracker = fakeTracker([queued(7)]);
  const engine = fakeEngine();
  const { results } = sweepOnce(tracker, engine);
  assert.deepEqual(
    tracker.calls.map((c) => c[0]),
    ["readState", "claim", "readClaim", "setState"],
  );
  assert.deepEqual(engine.started, [
    { type: "start-stage", issue: 7, stage: "plan", attempt: 1, claim: "n7a1" },
  ]);
  assert.ok(results.every((r) => r.status === "done"));
  const issue = tracker.state.get(7);
  assert.ok(issue.labels.includes("factory:planning") && !issue.labels.includes("factory:queued"));
  const claim = parseClaim(issue.comments[0].body);
  assert.deepEqual(claim, {
    engine: "workflow",
    claim: "n7a1",
    stage: "plan",
    attempt: 1,
    run: "1001",
    expires: "2026-12-02T10:45:00Z",
  });
});

test("a second sweep over the result does nothing: the live Claim holds the issue", () => {
  const tracker = fakeTracker([queued(7)]);
  const engine = fakeEngine();
  sweepOnce(tracker, engine);
  const writes = tracker.calls.length;
  const again = sweepOnce(tracker, engine);
  assert.deepEqual(again.actions, []);
  assert.equal(engine.started.length, 1);
  assert.deepEqual(
    tracker.calls.slice(writes).map((c) => c[0]),
    ["readState"],
  );
});

test("an older live Claim wins the read-back: ours is released, the issue is not moved, no Stage starts", () => {
  const tracker = fakeTracker([queued(7)]);
  const engine = fakeEngine();
  // The rival lands between our read and our write: it is older than our Claim.
  const readState = tracker.readState.bind(tracker);
  tracker.readState = () => {
    const read = readState();
    tracker.state.get(7).comments.push({
      id: 999,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=rival stage=plan attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
    });
    return read;
  };
  const { results } = sweepOnce(tracker, engine);
  assert.equal(results.find((r) => r.action.type === "claim").status, "failed");
  assert.equal(results.find((r) => r.action.type === "set-state").status, "skipped");
  assert.equal(engine.started.length, 0);
  assert.ok(tracker.state.get(7).labels.includes("factory:queued"));
  const ours = tracker.state.get(7).comments.find((c) => c.id >= 1000);
  assert.equal(parseClaim(ours.body).released, "lost-race");
});

test("a QA Claim and a security Claim made in one sweep both stand, and both Stages start", () => {
  const HEAD = "a".repeat(40);
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:checking"],
      comments: [
        {
          id: 1,
          author: BOT,
          body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=done -->",
        },
      ],
      pulls: [
        { number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: HEAD, ci: "SUCCESS" },
      ],
    },
  ]);
  const engine = fakeEngine();
  let n = 0;
  const { results } = sweepOnce(tracker, engine, {
    nonce: (issue, attempt) => `n${issue}a${attempt}-${++n}`,
  });
  assert.ok(
    results.every((r) => r.status === "done"),
    JSON.stringify(results),
  );
  assert.deepEqual(engine.started.map((a) => a.stage).sort(), ["qa", "security"]);
  const claims = tracker.state
    .get(7)
    .comments.filter((c) => c.id >= 1000)
    .map((c) => parseClaim(c.body));
  assert.deepEqual(claims.map((c) => c.stage).sort(), ["qa", "security"]);
  assert.ok(
    claims.every((c) => c.released === undefined),
    "no Claim is released",
  );
  assert.ok(!tracker.calls.some((c) => c[0] === "release"));
});

test("two competing Claims of the same Stage still race: the older wins, the other is lost-race and its Stage is skipped", () => {
  const HEAD = "a".repeat(40);
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:checking"],
      comments: [
        {
          id: 1,
          author: BOT,
          body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=done -->",
        },
      ],
      pulls: [
        { number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: HEAD, ci: "SUCCESS" },
      ],
    },
  ]);
  const engine = fakeEngine();
  let n = 0;
  const readState = tracker.readState.bind(tracker);
  tracker.readState = () => {
    const read = readState();
    tracker.state.get(7).comments.push({
      id: 999,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=rival stage=security attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
    });
    return read;
  };
  const { results } = sweepOnce(tracker, engine, {
    nonce: (issue, attempt) => `n${issue}a${attempt}-${++n}`,
  });
  const claimOf = (stage) =>
    results.find((r) => r.action.type === "claim" && r.action.claim.stage === stage);
  assert.equal(claimOf("qa").status, "done");
  assert.equal(claimOf("security").status, "failed");
  const lost = tracker.state
    .get(7)
    .comments.find((c) => c.id >= 1000 && parseClaim(c.body).stage === "security");
  assert.equal(parseClaim(lost.body).released, "lost-race");
  assert.deepEqual(
    engine.started.map((a) => a.stage),
    ["qa"],
  );
  const skipped = results.find(
    (r) => r.action.type === "start-stage" && r.action.stage === "security",
  );
  assert.equal(skipped.status, "skipped");
});

test("a Claim from someone else's login never wins the read-back", () => {
  const tracker = fakeTracker([queued(7)]);
  const engine = fakeEngine();
  tracker.readClaim = () => [
    // Our comment came back under another author: not the engine's.
    { id: 1000, author: "mallory", body: tracker.state.get(7).comments[0].body },
  ];
  const { results } = sweepOnce(tracker, engine);
  assert.equal(results.find((r) => r.action.type === "claim").status, "failed");
  assert.equal(engine.started.length, 0);
});

test("with the Kill switch off the shell reads nothing and writes nothing", () => {
  for (const killSwitch of [undefined, "", "false", "TRUE", "1"]) {
    const tracker = fakeTracker([queued(7)]);
    const engine = fakeEngine();
    const { actions } = sweepOnce(tracker, engine, { killSwitch });
    assert.deepEqual(tracker.calls, [], String(killSwitch));
    assert.equal(engine.started.length, 0);
    assert.deepEqual(
      actions.map((a) => a.type),
      ["notice"],
    );
  }
});

test("a queued issue without ready-for-agent gets the explaining comment, then needs-decision", () => {
  const tracker = fakeTracker([{ number: 8, labels: ["factory:queued"], comments: [] }]);
  const engine = fakeEngine();
  sweepOnce(tracker, engine);
  assert.deepEqual(
    tracker.calls.map((c) => c[0]),
    ["readState", "comment", "setState"],
  );
  assert.match(tracker.state.get(8).comments[0].body, /without `ready-for-agent`/);
  assert.deepEqual(tracker.state.get(8).labels, ["factory:needs-decision"]);
  assert.equal(engine.started.length, 0);
});

test("a failed dispatch stops that issue's chain only; the next issue is still swept", () => {
  const tracker = fakeTracker([queued(3), queued(4)]);
  const engine = fakeEngine({ failFor: 3 });
  const { results } = sweepOnce(tracker, engine);
  assert.equal(
    results.find((r) => r.action.type === "start-stage" && r.action.issue === 3).status,
    "failed",
  );
  assert.deepEqual(
    engine.started.map((s) => s.issue),
    [4],
  );
});

test("a failed write skips the rest of that issue and the sweep goes on", () => {
  const tracker = fakeTracker([queued(3), queued(4)], {
    failOn: (c) => c[0] === "setState" && c[1] === 3,
  });
  const engine = fakeEngine();
  const { results } = sweepOnce(tracker, engine);
  assert.equal(
    results.find((r) => r.action.type === "start-stage" && r.action.issue === 3).status,
    "skipped",
  );
  assert.deepEqual(
    engine.started.map((s) => s.issue),
    [4],
  );
});

test("a dry run reads and plans, and writes nothing", () => {
  const tracker = fakeTracker([queued(7)]);
  const engine = fakeEngine();
  const { results } = sweepOnce(tracker, engine, { dryRun: true });
  assert.deepEqual(
    tracker.calls.map((c) => c[0]),
    ["readState"],
  );
  assert.equal(engine.started.length, 0);
  assert.deepEqual([...new Set(results.map((r) => r.status))], ["planned"]);
});

const PLAN_HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "It exists", check: "manual", how: "Open it." }],
};

test("a valid plan moves the task to planned and edits its Claim to released=done", () => {
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:planning"],
      comments: [
        {
          id: 1,
          author: BOT,
          body: "<!-- factory:claim v=1 engine=workflow claim=c7 stage=plan attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
        },
        {
          id: 2,
          author: BOT,
          body: renderPlanComment({
            n: 1,
            claim: "c7",
            header: PLAN_HEADER,
            prose: "## Agent plan\n\nDo it.",
          }),
        },
      ],
    },
  ]);
  const { results } = runSweep({
    tracker,
    engine: fakeEngine(),
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
  });
  assert.ok(
    results.every((r) => r.status === "done"),
    JSON.stringify(results),
  );
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "setState" || c[0] === "release"),
    [
      ["setState", 7, "planning", "planned"],
      ["release", 1, "done"],
    ],
  );
  assert.deepEqual(tracker.state.get(7).labels, ["factory:planned"]);
  assert.equal(parseClaim(tracker.state.get(7).comments[0].body).released, "done");
});

test("a failed plan Claim counts as one Attempt, then the task is claimed again as Attempt two", () => {
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:planning"],
      comments: [
        {
          id: 1,
          author: BOT,
          body: "<!-- factory:claim v=1 engine=workflow claim=c7 stage=plan attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
        },
        { id: 2, author: BOT, body: "<!-- factory:plan-failed claim=c7 -->\nNo plan." },
      ],
    },
  ]);
  const sweepOnce = (engine) =>
    runSweep({
      tracker,
      engine,
      killSwitch: "true",
      clock: () => NOW,
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
    });
  sweepOnce(fakeEngine());
  assert.deepEqual(tracker.state.get(7).labels, ["factory:queued"]);
  assert.equal(parseClaim(tracker.state.get(7).comments[0].body).released, "failed");
  tracker.state.get(7).labels.push("ready-for-agent");
  const engine = fakeEngine();
  sweepOnce(engine);
  assert.equal(engine.started.length, 1);
  assert.equal(engine.started[0].attempt, 2);
});

test("a planned task is built: claimed, moved to building, factory-build started, then moved to reviewing on a verified head", () => {
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:planned"],
      comments: [
        {
          id: 2,
          author: BOT,
          body: renderPlanComment({
            n: 1,
            claim: "c7",
            header: PLAN_HEADER,
            prose: "## Agent plan\n\nDo it.",
          }),
        },
      ],
    },
  ]);
  const engine = fakeEngine();
  const sweepNow = () =>
    runSweep({
      tracker,
      engine,
      killSwitch: "true",
      clock: () => NOW,
      run: "1001",
      nonce: (i, a) => `n${i}a${a}`,
    });
  const first = sweepNow();
  assert.ok(first.results.every((r) => r.status === "done"));
  assert.deepEqual(
    tracker.calls.map((c) => c[0]),
    ["readState", "claim", "readClaim", "setState"],
  );
  assert.deepEqual(engine.started, [
    { type: "start-stage", issue: 7, stage: "build", attempt: 1, claim: "n7a1" },
  ]);
  assert.deepEqual(tracker.state.get(7).labels, ["factory:building"]);
  assert.equal(parseClaim(tracker.state.get(7).comments.at(-1).body).stage, "build");

  // The Stage pushes and opens its pull request; CI is still running.
  tracker.state.get(7).pulls = [
    {
      number: 9,
      state: "OPEN",
      branch: "factory/7/attempt-1",
      head: "a".repeat(40),
      ci: "PENDING",
    },
  ];
  sweepNow();
  assert.deepEqual(tracker.state.get(7).labels, ["factory:building"]);

  tracker.state.get(7).pulls[0].ci = "SUCCESS";
  sweepNow();
  assert.deepEqual(tracker.state.get(7).labels, ["factory:reviewing"]);
  assert.equal(parseClaim(tracker.state.get(7).comments.at(-1).body).released, "done");
  assert.equal(engine.started.length, 1, "no second Stage starts");
});

test("a reviewing task is reviewed: the Stage starts once, only the engine's Stage check moves it, and a failure is answered by a Response round", () => {
  const HEAD = "a".repeat(40);
  const claimOf = (stage, attempt, nonce, released = "") =>
    `<!-- factory:claim v=1 engine=workflow claim=${nonce} stage=${stage} attempt=${attempt} run=9 expires=2026-12-02T12:00:00Z${released ? ` released=${released}` : ""} -->`;
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:reviewing"],
      comments: [{ id: 1, author: BOT, body: claimOf("build", 1, "b7", "done") }],
      pulls: [
        { number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: HEAD, ci: "SUCCESS" },
      ],
    },
  ]);
  const engine = fakeEngine();
  const sweepNow = () =>
    runSweep({
      tracker,
      engine,
      killSwitch: "true",
      clock: () => NOW,
      run: "1001",
      nonce: (i, a) => `n${i}a${a}`,
    });

  sweepNow();
  assert.deepEqual(engine.started, [
    { type: "start-stage", issue: 7, stage: "review", attempt: 1, claim: "n7a1" },
  ]);
  assert.deepEqual(tracker.state.get(7).labels, ["factory:reviewing"]);

  // Someone else's success does not move it, and the Stage is not started again.
  tracker.statuses[HEAD] = [{ context: "factory/review", state: "success", creator: "mallory" }];
  sweepNow();
  assert.deepEqual(tracker.state.get(7).labels, ["factory:reviewing"]);
  assert.equal(engine.started.length, 1);

  // The engine's failure: the review Claim fails, the task moves to review-responding and the
  // review-respond Stage starts. No findings note: the round works from the open threads.
  tracker.statuses[HEAD] = [
    { context: "factory/review", state: "failure", creator: BOT, description: "changes requested" },
    ...tracker.statuses[HEAD],
  ];
  const failed = sweepNow();
  assert.ok(
    failed.results.every((r) => r.status === "done"),
    JSON.stringify(failed.results),
  );
  assert.deepEqual(tracker.state.get(7).labels, ["factory:review-responding"]);
  assert.deepEqual(engine.started.at(-1), {
    type: "start-stage",
    issue: 7,
    stage: "review-respond",
    attempt: 1,
    claim: "n7a1",
  });
  const bodies = tracker.state.get(7).comments.map((c) => c.body);
  assert.ok(!bodies.some((b) => b.includes("factory:review-findings")));
  assert.equal(parseClaim(bodies.find((b) => b.includes("claim=n7a1"))).released, "failed");

  // A pass, on a task back in reviewing, moves it to checking.
  tracker.state.get(7).labels = ["factory:reviewing"];
  tracker.state
    .get(7)
    .comments.push({ id: 90, author: BOT, body: claimOf("build", 2, "n7a2", "done") });
  tracker.state.get(7).pulls = [
    {
      number: 10,
      state: "OPEN",
      branch: "factory/7/attempt-2",
      head: "b".repeat(40),
      ci: "SUCCESS",
    },
  ];
  tracker.statuses["b".repeat(40)] = [
    { context: "factory/review", state: "success", creator: BOT, description: "passed" },
  ];
  sweepNow();
  assert.deepEqual(tracker.state.get(7).labels, ["factory:checking"]);
});

test("a build that ended wider than its plan moves the task to needs-decision and releases its Claim", () => {
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:building"],
      comments: [
        {
          id: 1,
          author: BOT,
          body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=9 expires=2026-12-02T12:00:00Z -->",
        },
        {
          id: 2,
          author: BOT,
          body: "<!-- factory:decision-request kind=wider-paths claim=b7 -->\n### Decision Request: widen?",
        },
      ],
    },
  ]);
  const { results } = runSweep({
    tracker,
    engine: fakeEngine(),
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
  });
  assert.ok(results.every((r) => r.status === "done"));
  assert.deepEqual(tracker.state.get(7).labels, ["factory:needs-decision"]);
  assert.equal(parseClaim(tracker.state.get(7).comments[0].body).released, "question");
});

const expiredPlanning = () => ({
  number: 5,
  labels: ["factory:planning"],
  comments: [
    {
      id: 1,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=old5 stage=plan attempt=1 run=900 expires=2026-12-02T09:59:59Z -->",
    },
  ],
});

test("an expired Claim's run is cancelled by its nonce before the Claim is released and the task moved back", () => {
  const tracker = fakeTracker([expiredPlanning()]);
  const engine = fakeEngine();
  const { results } = sweepOnce(tracker, engine);
  assert.deepEqual(engine.cancelled, [
    { type: "cancel-stage", issue: 5, stage: "plan", claim: "old5" },
  ]);
  assert.ok(results.every((r) => r.status === "done"));
  assert.deepEqual(
    tracker.calls.map((c) => c[0]),
    ["readState", "release", "setState"],
  );
  assert.ok(tracker.state.get(5).labels.includes("factory:queued"));
  assert.equal(parseClaim(tracker.state.get(5).comments[0].body).released, "expired");
});

test("a cancel that fails is reported but never holds the Claim: it is still released and the task moved", () => {
  const tracker = fakeTracker([expiredPlanning()]);
  const engine = fakeEngine({ failCancel: true });
  const { results } = sweepOnce(tracker, engine);
  assert.deepEqual(
    results.map((r) => `${r.action.type}:${r.status}`),
    ["cancel-stage:failed", "release:done", "set-state:done"],
  );
  assert.ok(tracker.state.get(5).labels.includes("factory:queued"));
});

test("a Stage refused before the Launcher is paused once: the comment, the label, the release, and a second sweep does nothing (#687)", () => {
  const HEAD = "a".repeat(40);
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:reviewing"],
      comments: [
        {
          id: 1,
          author: BOT,
          body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=done -->",
        },
        {
          id: 2,
          author: BOT,
          createdAt: "2026-12-02T09:30:00Z",
          body: "<!-- factory:claim v=1 engine=workflow claim=r7 stage=review attempt=1 run=900 expires=2026-12-02T11:00:00Z -->",
        },
      ],
      pulls: [
        { number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: HEAD, ci: "SUCCESS" },
      ],
    },
  ]);
  tracker.statuses[HEAD] = [
    {
      context: "factory/review",
      state: "error",
      creator: BOT,
      description: "needs secret openai_api_key",
      createdAt: "2026-12-02T09:45:00Z",
    },
  ];
  tracker.revertLabels = (issue, { add = [], remove = [] }) => {
    tracker.calls.push(["revertLabels", issue, add, remove]);
    const i = tracker.state.get(issue);
    i.labels = i.labels.filter((l) => !remove.includes(l)).concat(add);
  };
  const engine = fakeEngine();
  const { results } = sweepOnce(tracker, engine);
  assert.ok(
    results.every((r) => r.status === "done"),
    JSON.stringify(results),
  );
  assert.deepEqual(
    tracker.calls.map((c) => c[0]).filter((c) => c !== "readState" && c !== "readHeadStatuses"),
    ["comment", "revertLabels", "release"],
  );
  assert.deepEqual(
    tracker.calls.find((c) => c[0] === "revertLabels"),
    ["revertLabels", 7, ["factory:paused"], []],
  );
  const issue = tracker.state.get(7);
  assert.ok(issue.labels.includes("factory:paused") && issue.labels.includes("factory:reviewing"));
  assert.equal(parseClaim(issue.comments[1].body).released, "paused");
  assert.equal(engine.started.length, 0);
  const again = sweepOnce(tracker, engine);
  assert.deepEqual(again.actions, []);
  assert.equal(issue.comments.filter((c) => /reason=refused-review-r7/.test(c.body)).length, 1);
});

// Attempt 2's pull request is verified; attempt 1's is still open (a rebuild after a failed review).
const rebuiltIssue = () => ({
  number: 7,
  labels: ["factory:building"],
  comments: [
    {
      id: 3,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=failed -->",
    },
    {
      id: 4,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=b8 stage=build attempt=2 run=901 expires=2026-12-02T12:15:00Z -->",
    },
  ],
  pulls: [
    {
      number: 8,
      state: "OPEN",
      branch: "factory/7/attempt-1",
      head: "a".repeat(40),
      ci: "SUCCESS",
      fork: false,
    },
    {
      number: 9,
      state: "OPEN",
      branch: "factory/7/attempt-2",
      head: "b".repeat(40),
      ci: "SUCCESS",
      fork: false,
    },
  ],
});

test("a verified rebuild closes the earlier Attempt's pull request once, with one comment, and a second sweep plans no close (#685)", () => {
  const tracker = fakeTracker([rebuiltIssue()]);
  const engine = fakeEngine();
  const first = sweepOnce(tracker, engine);
  assert.deepEqual(
    first.results.map((r) => `${r.action.type}:${r.status}`),
    ["set-state:done", "release:done", "close-superseded:done"],
  );
  assert.deepEqual(tracker.state.get(7).labels, ["factory:reviewing"]);
  const [note] = tracker.pullComments.get(8);
  assert.match(note.body, /replaced by pull request #9 \(Attempt 2\)/);
  assert.match(note.body, /branch is kept/);
  assert.equal(tracker.state.get(7).pulls[0].state, "CLOSED");
  assert.equal(tracker.state.get(7).pulls[1].state, "OPEN", "the replacement stays open");
  assert.equal(tracker.calls.filter((c) => c[0] === "closePull").length, 1);
  const second = sweepOnce(tracker, engine);
  assert.ok(!second.actions.some((a) => a.type === "close-superseded"));
  assert.equal(tracker.calls.filter((c) => c[0] === "closePull").length, 1);
});

test("a close that fails does not stop the move or the release, and the next sweep retries it (#685)", () => {
  let failing = true;
  const tracker = fakeTracker([rebuiltIssue()], {
    failOn: (call) => failing && call[0] === "closePull",
  });
  const engine = fakeEngine();
  const first = sweepOnce(tracker, engine);
  assert.deepEqual(
    first.results.map((r) => `${r.action.type}:${r.status}`),
    ["set-state:done", "release:done", "close-superseded:failed"],
  );
  assert.deepEqual(tracker.state.get(7).labels, ["factory:reviewing"]);
  assert.equal(parseClaim(tracker.state.get(7).comments.at(-1).body).released, "done");
  assert.equal(tracker.state.get(7).pulls[0].state, "OPEN");
  failing = false;
  const retry = sweepOnce(tracker, engine);
  assert.ok(retry.results.some((r) => r.action.type === "close-superseded" && r.status === "done"));
  assert.equal(tracker.state.get(7).pulls[0].state, "CLOSED");
});

test("a pull request a person reopened after the close is not closed again for the same replacement (#685)", () => {
  const tracker = fakeTracker([rebuiltIssue()]);
  const engine = fakeEngine();
  sweepOnce(tracker, engine);
  tracker.state.get(7).pulls[0].state = "OPEN"; // a person reopens it
  tracker.pullComments.get(8).push({ author: "someone", body: "reopening, still needed" });
  const second = sweepOnce(tracker, engine);
  assert.ok(!second.actions.some((a) => a.type === "close-superseded"));
  assert.equal(tracker.state.get(7).pulls[0].state, "OPEN");
});

test("a pull request whose comments cannot be read is left alone this sweep (#685)", () => {
  const tracker = fakeTracker([rebuiltIssue()], {
    failOn: (call) => call[0] === "readComments",
  });
  const first = sweepOnce(tracker, fakeEngine());
  assert.deepEqual(tracker.state.get(7).labels, ["factory:reviewing"]);
  assert.ok(!first.actions.some((a) => a.type === "close-superseded"));
});

test("the Orchestrate engine closes through the same shell: the action names no engine (#685)", () => {
  const issue = rebuiltIssue();
  for (const c of issue.comments) c.body = c.body.replace("engine=workflow", "engine=orchestrate");
  const tracker = fakeTracker([issue]);
  const engine = { ...fakeEngine(), name: "orchestrate" };
  const { actions } = sweepOnce(tracker, engine);
  const close = actions.find((a) => a.type === "close-superseded");
  assert.deepEqual(
    { pull: close.pull, by: close.by, attempt: close.attempt },
    { pull: 8, by: 9, attempt: 2 },
  );
});

test("comments are read only where a close can be planned: not in another state, not on a pending head (#685)", () => {
  const reads = (issue) => {
    const tracker = fakeTracker([issue]);
    sweepOnce(tracker, fakeEngine());
    return tracker.calls.filter((c) => c[0] === "readComments").length;
  };
  assert.equal(reads(rebuiltIssue()), 1, "a verified head in building reads the old pull request");
  const pending = rebuiltIssue();
  pending.pulls[1].ci = "PENDING";
  assert.equal(reads(pending), 0, "a head that is not verified reads nothing");
  const waiting = rebuiltIssue();
  waiting.labels = ["factory:planned"];
  assert.equal(reads(waiting), 0, "another state reads nothing");
  const single = rebuiltIssue();
  single.pulls.shift();
  assert.equal(reads(single), 0, "one Attempt's pull request reads nothing");
  const fork = rebuiltIssue();
  fork.pulls[1].fork = true;
  assert.equal(reads(fork), 0, "a fork's replacement reads nothing");
});

// Attempt 1's build pull request is red; issue 8's pull request, in review, is green.
const redBuild = () => [
  {
    number: 7,
    labels: ["factory:building"],
    comments: [
      {
        id: 3,
        author: BOT,
        body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T12:15:00Z -->",
      },
    ],
    pulls: [
      {
        number: 9,
        state: "OPEN",
        branch: "factory/7/attempt-1",
        head: "a".repeat(40),
        ci: "FAILURE",
        fork: false,
        url: "https://github.com/o/r/pull/9",
      },
    ],
  },
  {
    number: 8,
    labels: ["factory:building"],
    comments: [],
    pulls: [
      {
        number: 10,
        state: "OPEN",
        branch: "factory/8/attempt-1",
        head: "b".repeat(40),
        ci: "SUCCESS",
        fork: false,
      },
    ],
  },
];

test("red CI on a build head: the failed checks are read for that head only, and the note names them once (#707)", () => {
  const tracker = fakeTracker(redBuild());
  tracker.checks["a".repeat(40)] = [
    { name: "test", kind: "check-run", state: "failure" },
    { name: "ci/external", kind: "status", state: "failure" },
    { name: "build", kind: "check-run", state: "success" },
  ];
  const engine = fakeEngine();
  const first = sweepOnce(tracker, engine);
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "readFailedChecks"),
    [["readFailedChecks", "a".repeat(40)]],
  );
  assert.deepEqual(
    first.results.filter((r) => r.action.issue === 7).map((r) => `${r.action.type}:${r.status}`),
    ["comment:done", "release:done", "set-state:done"],
  );
  const note = tracker.state.get(7).comments.find((c) => c.body.includes("factory:ci-failed"));
  assert.match(note.body, /^<!-- factory:ci-failed v=1 head=a{40} -->\n/);
  assert.match(note.body, /The failed checks: `test`, `ci\/external`\./);
  assert.ok(!note.body.includes("`build`"), "a passing check is left out");
  assert.match(note.body, /Its checks: https:\/\/github\.com\/o\/r\/pull\/9\/checks$/);
  assert.deepEqual(tracker.state.get(7).labels, ["factory:planned"]);
  sweepOnce(tracker, engine);
  assert.equal(
    tracker.state.get(7).comments.filter((c) => c.body.includes("factory:ci-failed")).length,
    1,
  );
});

test("failed checks that cannot be read never hold up the move: the note says so and links the checks (#707)", () => {
  const tracker = fakeTracker(redBuild());
  tracker.checks["a".repeat(40)] = new Error("a".repeat(40) + " has more than 100 checks");
  const lines = [];
  const result = sweepOnce(tracker, fakeEngine(), { log: (l) => lines.push(l) });
  assert.deepEqual(
    result.results.filter((r) => r.action.issue === 7).map((r) => `${r.action.type}:${r.status}`),
    ["comment:done", "release:done", "set-state:done"],
  );
  const note = tracker.state.get(7).comments.find((c) => c.body.includes("factory:ci-failed"));
  assert.match(note.body, /The failed checks could not be read\./);
  assert.match(note.body, /pull\/9\/checks$/);
  assert.deepEqual(tracker.state.get(7).labels, ["factory:planned"]);
  assert.ok(
    lines.some((l) => /#7: the failed checks of pull request #9 could not be read/.test(l)),
  );
});

test("a red pull request of an earlier Attempt, left open while the rebuild runs, is not read every sweep (#707)", () => {
  const [issue] = redBuild();
  issue.comments = [
    {
      id: 3,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T12:15:00Z released=failed -->",
    },
    {
      id: 4,
      author: BOT,
      body: "<!-- factory:claim v=1 engine=workflow claim=b8 stage=build attempt=2 run=901 expires=2026-12-02T12:15:00Z -->",
    },
  ];
  const tracker = fakeTracker([issue]);
  sweepOnce(tracker, fakeEngine());
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "readFailedChecks"),
    [],
  );
  assert.deepEqual(tracker.state.get(7).labels, ["factory:building"], "attempt 2 still builds");
});

const CONFLICT_HEAD = "a".repeat(40);
const BASE_TIP = "b".repeat(40);
const conflictedTask = () => [
  {
    number: 7,
    labels: ["factory:checking"],
    comments: [
      {
        id: 1,
        author: BOT,
        body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=done -->",
      },
    ],
    pulls: [
      {
        number: 9,
        state: "OPEN",
        branch: "factory/7/attempt-1",
        head: CONFLICT_HEAD,
        ci: "SUCCESS",
        mergeable: false,
        baseTip: BASE_TIP,
      },
    ],
  },
];
const sweepLogged = (tracker, engine, lines) =>
  runSweep({
    tracker,
    engine,
    config: {},
    killSwitch: "true",
    clock: () => NOW,
    run: "1001",
    nonce: (issue, attempt) => `n${issue}a${attempt}`,
    log: (line) => lines.push(line),
  });

test("a conflicted head is noted once, with one conflict Run Event, and only the resolve Stage starts however often it is swept (#827, #832)", () => {
  const tracker = fakeTracker(conflictedTask());
  const engine = fakeEngine();
  const lines = [];
  sweepLogged(tracker, engine, lines);
  sweepLogged(tracker, engine, lines);
  const notes = tracker.state.get(7).comments.filter((c) => c.body.includes("reason=conflict"));
  assert.equal(notes.length, 1);
  assert.ok(
    notes[0].body.startsWith(
      `<!-- factory:note v=1 reason=conflict head=${CONFLICT_HEAD} base=${BASE_TIP} -->`,
    ),
  );
  assert.deepEqual(
    engine.started.map((s) => s.stage),
    ["resolve"],
  );
  assert.deepEqual(
    lines.filter((l) => l.startsWith("run-event: ")),
    [
      `run-event: {"at":"2026-12-02T10:00:00Z","kind":"conflict","actor":"factory","task":7,"pr":9,"head":"${CONFLICT_HEAD}","base":"${BASE_TIP}"}`,
    ],
  );
});

test("a conflict note that could not be posted writes no Run Event and is tried again (#827)", () => {
  let fail = true;
  const tracker = fakeTracker(conflictedTask(), {
    failOn: (call) => fail && call[0] === "comment",
  });
  const lines = [];
  sweepLogged(tracker, fakeEngine(), lines);
  assert.deepEqual(
    lines.filter((l) => l.startsWith("run-event: ")),
    [],
  );
  fail = false;
  sweepLogged(tracker, fakeEngine(), lines);
  assert.equal(lines.filter((l) => l.startsWith("run-event: ")).length, 1);
});

test("a Caller missing for the review-respond Stage is noted once, and the task is rebuilt and never dispatched to it again", () => {
  const HEAD = "a".repeat(40);
  const NEXT = "b".repeat(40);
  const claimOf = (stage, attempt, nonce, released = "") =>
    `<!-- factory:claim v=1 engine=workflow claim=${nonce} stage=${stage} attempt=${attempt} run=9 expires=2026-12-02T12:00:00Z${released ? ` released=${released}` : ""} -->`;
  const failure = {
    context: "factory/review",
    state: "failure",
    creator: BOT,
    description: "changes requested",
  };
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:reviewing"],
      comments: [{ id: 1, author: BOT, body: claimOf("build", 1, "b7", "done") }],
      pulls: [
        { number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: HEAD, ci: "SUCCESS" },
      ],
    },
  ]);
  tracker.statuses[HEAD] = [failure];
  const engine = fakeEngine();
  const missing = Object.assign(
    new Error("dispatching factory-review-respond.yml failed: HTTP 404"),
    {
      name: "CallerMissingError",
      file: "factory-review-respond.yml",
    },
  );
  const startStage = engine.startStage.bind(engine);
  engine.startStage = (action) => {
    if (action.stage === "review-respond") throw missing;
    startStage(action);
  };
  const sweepNow = () =>
    runSweep({
      tracker,
      engine,
      killSwitch: "true",
      clock: () => NOW,
      run: "1001",
      nonce: (i, a) => `n${i}a${a}`,
    });
  const notices = () =>
    tracker.state
      .get(7)
      .comments.filter((c) => c.body.includes("factory:review-respond-caller-missing"));

  // The dispatch finds no Caller: the notice is left, the task waits in review-responding.
  sweepNow();
  assert.deepEqual(tracker.state.get(7).labels, ["factory:review-responding"]);
  assert.equal(notices().length, 1);
  assert.equal(engine.started.length, 0);

  // The next sweep rebuilds: the round's Claim is stopped, a build Attempt starts.
  sweepNow();
  assert.deepEqual(tracker.state.get(7).labels, ["factory:building"]);
  assert.deepEqual(engine.started.at(-1), {
    type: "start-stage",
    issue: 7,
    stage: "build",
    attempt: 2,
    claim: "n7a2",
  });
  const round = tracker.state.get(7).comments.find((c) => c.body.includes("stage=review-respond"));
  assert.equal(parseClaim(round.body).released, "stopped");

  // The rebuilt pull request fails its review too: it is rebuilt again, with no dispatch and no second notice.
  tracker.state.get(7).labels = ["factory:reviewing"];
  tracker.state.get(7).comments = tracker.state
    .get(7)
    .comments.map((c) =>
      c.body.includes("claim=n7a2 ") ? { ...c, body: releaseClaimBody(c.body, "done") } : c,
    );
  tracker.state.get(7).pulls = [
    { number: 10, state: "OPEN", branch: "factory/7/attempt-2", head: NEXT, ci: "SUCCESS" },
  ];
  tracker.statuses[NEXT] = [failure];
  sweepNow();
  assert.equal(notices().length, 1);
  assert.ok(!engine.started.some((s) => s.stage === "review-respond"));
});

// A task in review whose head carries the engine's failed review, with the Review report on the pull request.
const HELD_HEAD = "a".repeat(40);
const heldReport = (extra = "", head = HELD_HEAD) =>
  `**Agent-kit review report**\n<!-- agent-kit-review v=1 result=fail head=${head} blocking=2 -->\n${extra}\n\n## Held declined threads\n`;
const heldIssue = (label = "factory:reviewing") => ({
  number: 7,
  labels: [label],
  comments: [
    {
      id: 3,
      author: BOT,
      createdAt: "2026-12-02T08:00:00Z",
      body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:30:00Z released=done -->",
    },
    {
      id: 4,
      author: BOT,
      createdAt: "2026-12-02T09:00:00Z",
      body: "<!-- factory:claim v=1 engine=workflow claim=r7 stage=review attempt=1 run=900 expires=2026-12-02T11:00:00Z -->",
    },
  ],
  pulls: [
    {
      number: 9,
      state: "OPEN",
      branch: "factory/7/attempt-1",
      head: HELD_HEAD,
      ci: "SUCCESS",
      fork: false,
    },
  ],
});
const failedReview = (creator = BOT) => [
  {
    context: "factory/review",
    state: "failure",
    description: "changes requested: 2 open findings above nit",
    creator,
    createdAt: "2026-12-02T09:55:00Z",
  },
];
const sweepHeld = ({ comments, creator, label, fail = false }) => {
  const tracker = fakeTracker([heldIssue(label)], {
    failOn: fail ? (call) => call[0] === "readComments" : undefined,
  });
  tracker.statuses[HELD_HEAD] = failedReview(creator);
  tracker.pullComments.set(9, comments);
  const engine = fakeEngine();
  const { actions } = sweepOnce(tracker, engine);
  return { tracker, engine, actions };
};
const HELD_MARK = "<!-- factory:review-held v=1 count=2 -->";

test("a failed review whose report holds only declined threads asks a person: no round starts", () => {
  const { tracker, engine, actions } = sweepHeld({
    comments: [{ author: BOT, body: heldReport(HELD_MARK) }],
  });
  assert.equal(engine.started.length, 0);
  assert.ok(actions.some((a) => a.type === "post-decision-request"));
  assert.ok(tracker.state.get(7).labels.includes("factory:needs-decision"));
});

test("a report that does not carry the held marker, or is not the engine's, or is for another head, holds nothing", () => {
  const rounds = (comments) => sweepHeld({ comments }).engine.started.map((s) => s.stage);
  assert.deepEqual(rounds([{ author: BOT, body: heldReport() }]), ["review-respond"]);
  assert.deepEqual(rounds([{ author: "someone", body: heldReport(HELD_MARK) }]), [
    "review-respond",
  ]);
  assert.deepEqual(rounds([{ author: BOT, body: heldReport(HELD_MARK, "b".repeat(40)) }]), [
    "review-respond",
  ]);
  assert.deepEqual(rounds([{ author: BOT, body: `quoted:\n${heldReport(HELD_MARK)}` }]), [
    "review-respond",
  ]);
});

test("the newest report of the head is the one read", () => {
  const rounds = (comments) => sweepHeld({ comments }).engine.started.map((s) => s.stage);
  assert.deepEqual(
    rounds([
      { author: BOT, body: heldReport(HELD_MARK) },
      { author: BOT, body: heldReport() },
    ]),
    ["review-respond"],
  );
});

test("a failed review check by someone else, and a report that cannot be read, are answered like any failed review", () => {
  const comments = [{ author: BOT, body: heldReport(HELD_MARK) }];
  assert.deepEqual(
    sweepHeld({ comments, creator: "someone" }).tracker.calls.filter(
      (c) => c[0] === "readComments",
    ),
    [],
  );
  const unread = sweepHeld({ comments, fail: true });
  assert.deepEqual(
    unread.engine.started.map((s) => s.stage),
    ["review-respond"],
  );
});

test("a task outside review and checks reads no report", () => {
  const tracker = fakeTracker([heldIssue("factory:building")]);
  tracker.statuses[HELD_HEAD] = failedReview();
  sweepOnce(tracker, fakeEngine());
  assert.equal(tracker.calls.filter((c) => c[0] === "readComments").length, 0);
});

const commandFixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/factory/sweep/${name}.json`, import.meta.url), "utf8"),
  ).read.issues[0];

test("a task that waits for a decision has its commenters' write access read, and `/agent approve` moves it to planned", () => {
  const { writers, ...issue } = commandFixture(
    "needs-decision-approve-command-goes-straight-to-planned",
  );
  const tracker = fakeTracker([issue]);
  tracker.readWriters = (logins) => {
    tracker.calls.push(["readWriters", logins]);
    return logins.filter((l) => l === "maintainer");
  };
  const { results } = sweepOnce(tracker, fakeEngine());
  assert.ok(results.every((r) => r.status === "done"));
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "readWriters"),
    [["readWriters", ["maintainer"]]],
  );
  const labels = tracker.state.get(7).labels;
  assert.ok(labels.includes("factory:planned") && !labels.includes("factory:needs-decision"));
});

test("a reader's `/agent approve` leaves the task waiting", () => {
  const { writers, ...issue } = commandFixture(
    "needs-decision-approve-command-goes-straight-to-planned",
  );
  issue.comments = issue.comments.map((c) =>
    c.author === "maintainer" ? { ...c, author: "reader" } : c,
  );
  const tracker = fakeTracker([issue]);
  tracker.readWriters = () => [];
  sweepOnce(tracker, fakeEngine());
  assert.ok(tracker.state.get(7).labels.includes("factory:needs-decision"));
});

test("a Caller that went missing between the capability check and the dispatch ends the repair Claim as a free error, and the task is rebuilt", () => {
  const HEAD = "a".repeat(40);
  const claimOf = (stage, nonce, released = "") =>
    `<!-- factory:claim v=1 engine=workflow claim=${nonce} stage=${stage} attempt=1 run=9 expires=2026-12-02T12:00:00Z${released ? ` released=${released}` : ""} -->`;
  const tracker = fakeTracker([
    {
      number: 7,
      labels: ["factory:building"],
      comments: [{ id: 1, author: BOT, body: claimOf("build", "b7") }],
      pulls: [
        { number: 9, state: "OPEN", branch: "factory/7/attempt-1", head: HEAD, ci: "FAILURE" },
      ],
    },
  ]);
  const engine = fakeEngine();
  engine.startStage = () => {
    throw Object.assign(new Error("HTTP 404"), {
      name: "CallerMissingError",
      file: "factory-ci-repair.yml",
    });
  };
  const sweepNow = (capabilities) =>
    runSweep({
      tracker,
      engine,
      killSwitch: "true",
      config: { ci_repair: { enabled: true } },
      capabilities,
      clock: () => NOW,
      run: "1001",
      nonce: (i, a) => `n${i}a${a}`,
    });
  sweepNow({ ciRepair: true });
  const repair = tracker.state.get(7).comments.find((c) => c.body.includes("stage=ci-repair"));
  assert.equal(
    parseClaim(repair.body).released,
    "error",
    "nothing ran: a free infrastructure error",
  );
  assert.deepEqual(tracker.state.get(7).labels, ["factory:repairing-ci"]);

  // The next sweep reads the settled repair: back to planned, the failure not charged as a correction.
  sweepNow({ ciRepair: false });
  assert.deepEqual(tracker.state.get(7).labels, ["factory:planned"]);
  assert.equal(
    tracker.state.get(7).comments.filter((c) => c.body.includes("stage=ci-repair")).length,
    1,
    "no second repair Claim",
  );
});
