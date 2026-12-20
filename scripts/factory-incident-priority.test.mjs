// A confirmed incident's fixing task is considered first for the next free Slot: the record
// and its recovery, the task they name, the sweep's order, and the shell's read of the control issue.
// Every case is a pure function, or a sweep over an inline read and a fake tracker.
import assert from "node:assert/strict";
import { test } from "node:test";

import { incidentKey } from "../cli/src/ci-recovery/incident.mjs";
import {
  INCIDENT_STALE_HOURS,
  fixingTasks,
  parseIncidentRecord,
  parseIncidentRecovery,
  renderIncidentRecord,
  renderIncidentRecovery,
} from "../cli/src/factory/sweep/incident-record.mjs";
import { renderClaimMarker } from "../cli/src/factory/sweep/markers.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const ENGINE = { name: "workflow", identity: BOT };
const NOW = Date.parse("2026-12-02T10:00:00Z");
const HOUR = 3_600_000;
const isEngine = (login) => login === BOT;
const ID = incidentKey("main", "CI / tests", "Node contract tests (22)", "timeout: a --> b");
const ago = (hours) => new Date(NOW - hours * HOUR).toISOString();

let nextId = 1;
const note = (body, { hours = 1, ...extra } = {}) => ({
  id: nextId++,
  author: BOT,
  editor: null,
  body,
  createdAt: ago(hours),
  ...extra,
});
const record = (task, options, incident = ID) =>
  note(renderIncidentRecord({ incident, task }), options);
const recovery = (options, incident = ID) => note(renderIncidentRecovery(incident), options);
const fixing = (...comments) => [...fixingTasks({ comments, isEngine, nowMs: NOW })];

test("a real incident id survives render and parse unchanged", () => {
  const ids = [
    ID,
    `${ID}#2`,
    incidentKey("release/1.x", "CI", "build (ubuntu, 22) % é 漢"),
    "a|b|c|*'()~!._-",
  ];
  for (const incident of ids) {
    const body = renderIncidentRecord({ incident, task: 12 });
    assert.deepEqual(parseIncidentRecord(body), { incident, task: 12 });
    assert.equal(parseIncidentRecovery(body), null);
    const done = renderIncidentRecovery(incident);
    assert.equal(parseIncidentRecovery(done), incident);
    assert.equal(parseIncidentRecord(done), null);
    for (const text of [body, done]) {
      assert.equal(text.split("\n")[0].indexOf("-->"), text.split("\n")[0].length - 3);
    }
  }
});

test("the record refuses an incident or a task it cannot name", () => {
  for (const task of [0, -1, 1.5, "7", undefined]) {
    assert.throws(() => renderIncidentRecord({ incident: ID, task }), /task/);
  }
  for (const incident of ["", undefined, null]) {
    assert.throws(() => renderIncidentRecord({ incident, task: 7 }), /incident/);
    assert.throws(() => renderIncidentRecovery(incident), /incident/);
  }
});

test("a malformed record is not read", () => {
  const good = renderIncidentRecord({ incident: "a|b", task: 7 });
  for (const body of [
    "",
    undefined,
    `quoted:\n${good}`,
    good.replace(" v=1", " v=2"),
    good.replace(" v=1", ""),
    good.replace(" task=7", ""),
    good.replace("task=7", "task=0"),
    good.replace("task=7", "task=7,8"),
    good.replace("a%7Cb", "a|b"),
    good.replace("a%7Cb", "%E0%A4%A"),
  ]) {
    assert.equal(parseIncidentRecord(body), null, String(body));
  }
});

test("a confirmed record names its fixing task, and only the newest record of an incident counts", () => {
  assert.deepEqual(fixing(record(7)), [7]);
  assert.deepEqual(fixing(record(7, { hours: 3 }), record(9)), [9]);
  assert.deepEqual(fixing(record(7), record(9, {}, "other|id")), [7, 9]);
});

test("a recovered record gives no priority, and a record after the recovery does again", () => {
  assert.deepEqual(fixing(record(7), recovery()), []);
  assert.deepEqual(fixing(record(7), recovery({}, "other|id")), [7]);
  assert.deepEqual(fixing(record(7, { hours: 3 }), recovery({ hours: 2 }), record(7)), [7]);
});

test("a forged record gives no priority, and a forged recovery ends none", () => {
  assert.deepEqual(fixing(record(7, { author: "mallory" })), []);
  assert.deepEqual(fixing(record(7, { editor: "mallory" })), []);
  assert.deepEqual(fixing(record(7, { editor: BOT })), [7]);
  assert.deepEqual(fixing(record(7), recovery({ author: "mallory" })), [7]);
  assert.deepEqual(fixing(record(7), recovery({ editor: "mallory" })), [7]);
});

test("a record older than 24 hours is stale until it is renewed", () => {
  assert.equal(INCIDENT_STALE_HOURS, 24);
  assert.deepEqual(fixing(record(7, { hours: 24 })), [7]);
  assert.deepEqual(fixing(record(7, { hours: 24.01 })), []);
  assert.deepEqual(fixing(record(7, { createdAt: "never" })), []);
  assert.deepEqual(fixing(record(7, { hours: 30 }), record(7, { hours: 6 })), [7]);
});

test("no comments name no task", () => {
  assert.deepEqual(fixing(), []);
  assert.deepEqual([...fixingTasks({ comments: undefined, isEngine, nowMs: NOW })], []);
});

const claimNote = (id, stage, claim, released) => ({
  id,
  author: BOT,
  createdAt: ago(1),
  body: `${renderClaimMarker({
    engine: "workflow",
    claim,
    stage,
    attempt: 1,
    run: "9",
    expires: "2026-12-02T11:00:00Z",
  }).replace(" -->", released ? ` released=${released} -->` : " -->")}`,
});
const planNote = (id, claim, paths) => ({
  id,
  author: BOT,
  createdAt: ago(1),
  body: `<!-- agent-kit-plan v=1 plan=1 claim=${claim} -->**Plan 1**\n\`\`\`agent-kit-plan\n${JSON.stringify(
    {
      plan_version: 1,
      risk: "low",
      risk_reason: "Docs only.",
      allowed_paths: paths,
      size: "s",
      qa: "none",
      test_plan: [{ criterion: "It exists", check: "manual", how: "Open it." }],
    },
  )}\n\`\`\`\n\n## Agent plan\n\nDo it.`,
});
const task = (number, state, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  state: "OPEN",
  labels: [`factory:${state}`, "ready-for-agent"],
  comments: [],
  ...extra,
});
const queued = (number, extra) => task(number, "queued", extra);
const planned = (number, paths, extra) =>
  task(number, "planned", {
    comments: [claimNote(1, "plan", `c${number}`, "done"), planNote(2, `c${number}`, paths)],
    ...extra,
  });
const running = (number, paths = [`held/${number}/**`]) =>
  task(number, "building", {
    comments: [
      claimNote(1, "plan", `c${number}`, "done"),
      planNote(2, `c${number}`, paths),
      claimNote(3, "build", `b${number}`),
    ],
  });
/** A planning task whose plan is in: the sweep moves it to `planned`, which frees its Slot. */
const frees = (number) =>
  task(number, "planning", {
    comments: [
      claimNote(1, "plan", `c${number}`),
      planNote(2, `c${number}`, [`free/${number}/**`]),
    ],
  });

const run = (issues, { comments, config = {}, read = {} } = {}) =>
  sweep({
    read: { issues, ...(comments ? { incidents: { comments } } : {}), ...read },
    config,
    killSwitch: "true",
    now: NOW,
    ctx: { engine: ENGINE, run: "1", nonce: (issue, attempt) => `n${issue}a${attempt}` },
  });
const started = (actions) => actions.filter((a) => a.type === "claim").map((a) => a.issue);
const codes = (actions, issue) =>
  actions.filter((a) => a.type === "notice" && a.issue === issue).map((a) => a.code);
const one = { max_running: 1 };

test("the fixing task takes the free Slot before older and lower-numbered tasks", () => {
  const issues = [planned(3, ["a/**"]), queued(5), queued(9)];
  assert.deepEqual(started(run(issues, { config: one })), [3], "before: the order by number");
  assert.deepEqual(started(run(issues, { config: one, comments: [record(9)] })), [9]);
  const building = [queued(3), planned(9, ["a/**"])];
  assert.deepEqual(started(run(building, { config: one })), [3]);
  assert.deepEqual(started(run(building, { config: one, comments: [record(9)] })), [9]);
});

test("every other task keeps its order behind the fixing task", () => {
  const at = (hours) => ({
    timeline: [{ kind: "labeled", label: "factory:queued", at: ago(hours), actor: "alice" }],
  });
  const issues = [queued(3, at(1)), queued(5, at(3)), queued(7, at(2)), queued(9, at(0))];
  const options = { config: { max_running: 4 }, read: { writers: ["alice"] } };
  assert.deepEqual(started(run(issues, options)), [5, 7, 3, 9]);
  assert.deepEqual(started(run(issues, { ...options, comments: [record(9)] })), [9, 5, 7, 3]);
});

test("with every Slot taken the fixing task starts nothing and interrupts nothing", () => {
  const issues = [running(1), queued(9)];
  const actions = run(issues, { config: one, comments: [record(9)] });
  assert.deepEqual(started(actions), []);
  assert.ok(!actions.some((a) => ["cancel-stage", "release", "set-state"].includes(a.type)));
});

test("a Slot freed later in the sweep goes to the fixing task, once, and not to a later task", () => {
  const issues = [frees(2), queued(5), queued(9)];
  assert.deepEqual(started(run(issues, { config: one })), [5], "before: the next task takes it");
  const actions = run(issues, { config: one, comments: [record(9)] });
  assert.deepEqual(started(actions), [9]);
  assert.equal(actions.filter((a) => a.type === "start-stage").length, 1);
});

test("a task that moves on to another running state frees no Slot, for the fixing task or past it", () => {
  const verified = (number) => ({
    ...running(number),
    pulls: [
      {
        number: number * 10,
        state: "OPEN",
        fork: false,
        branch: `factory/${number}/attempt-1`,
        head: "a".repeat(40),
        ci: "SUCCESS",
      },
    ],
  });
  for (const issues of [
    [queued(6), verified(7)],
    [verified(7), queued(9)],
    [queued(6), verified(7), queued(8)],
  ]) {
    const fix = issues.find((i) => i.labels.includes("factory:queued")).number;
    const actions = run(issues, { config: one, comments: [record(fix)] });
    assert.ok(actions.some((a) => a.type === "set-state" && a.to === "reviewing"));
    assert.deepEqual(started(actions), [], `fixing task #${fix}`);
  }
});

test("a split that removes a task's state frees its Slot for the fixing task", () => {
  const split = frees(2);
  split.comments[1].body = split.comments[1].body.replace(
    '"qa":"none"',
    '"qa":"none","split":[{"title":"A","summary":"Do A.","allowed_paths":["free/2/a"],"blocked_by":[]},{"title":"B","summary":"Do B.","allowed_paths":["free/2/b"],"blocked_by":[]}]',
  );
  const actions = run([split, queued(5), queued(9)], { config: one, comments: [record(9)] });
  assert.ok(actions.some((a) => a.type === "split"));
  assert.deepEqual(started(actions), [9]);
});

test("a task that already holds a Slot is admitted to the Daily cap before the fixing task", () => {
  const limit = (tokens) => ({ turns: 10, minutes: 30, tokens });
  const reviewing = task(7, "reviewing", {
    comments: [
      claimNote(1, "plan", "c7", "done"),
      planNote(2, "c7", ["a/**"]),
      claimNote(3, "build", "b7", "done"),
    ].map((c) => ({ ...c, createdAt: ago(30) })),
    pulls: [
      {
        number: 70,
        state: "OPEN",
        fork: false,
        branch: "factory/7/attempt-1",
        head: "a".repeat(40),
        mergeable: true,
        ci: "SUCCESS",
      },
    ],
  });
  const config = {
    max_running: 2,
    budget: { daily_tokens: 500, limits: { plan: limit(400), review: limit(400) } },
  };
  const read = { spend: { comments: [] }, statuses: {} };
  const actions = run([reviewing, queued(8)], { config, read, comments: [record(8)] });
  assert.deepEqual(started(actions), [7]);
  assert.ok(codes(actions, 8).includes("daily-cap-wait"));
});

test("a fixing task already ahead of the others keeps its turn", () => {
  const limit = (tokens) => ({ turns: 10, minutes: 30, tokens });
  const reviewing = task(7, "reviewing", {
    comments: [
      claimNote(1, "plan", "c7", "done"),
      planNote(2, "c7", ["a/**"]),
      claimNote(3, "build", "b7", "done"),
    ].map((c) => ({ ...c, createdAt: ago(30) })),
    pulls: [
      {
        number: 70,
        state: "OPEN",
        fork: false,
        branch: "factory/7/attempt-1",
        head: "a".repeat(40),
        mergeable: true,
        ci: "SUCCESS",
      },
    ],
  });
  const config = {
    max_running: 2,
    budget: { daily_tokens: 500, limits: { plan: limit(400), review: limit(400) } },
  };
  const read = { spend: { comments: [] }, statuses: {} };
  const issues = [queued(6), reviewing];
  assert.deepEqual(started(run(issues, { config, read })), [6]);
  assert.deepEqual(started(run(issues, { config, read, comments: [record(6)] })), [6]);
});

test("a Spec plan does not take the Slot a fixing task was refused", () => {
  const verified = {
    ...running(7),
    pulls: [
      {
        number: 70,
        state: "OPEN",
        fork: false,
        branch: "factory/7/attempt-1",
        head: "a".repeat(40),
        ci: "SUCCESS",
      },
    ],
  };
  const spec = { ...queued(90), labels: ["factory:spec"], subIssueCount: 0 };
  const issues = [queued(6), verified, spec];
  assert.deepEqual(started(run([spec], { config: one })), [90], "the Spec plan starts alone");
  assert.deepEqual(started(run(issues, { config: one, comments: [record(6)] })), []);
});

test("two fixing tasks take freed Slots in the order the sweep walks them", () => {
  const issues = [frees(2), frees(3), queued(4), queued(8), queued(9)];
  const comments = [record(9), record(8, {}, "other|id")];
  assert.deepEqual(started(run(issues, { config: { max_running: 2 }, comments })), [8, 9]);
  const single = [frees(2), running(3), queued(4), queued(8), queued(9)];
  assert.deepEqual(started(run(single, { config: { max_running: 2 }, comments })), [8]);
});

test("what the fixing task does without a Slot is done once when none frees", () => {
  const expired = {
    ...claimNote(1, "plan", "old"),
    body: claimNote(1, "plan", "old").body.replace("T11:00", "T09:00"),
  };
  const issues = [running(1), queued(9, { comments: [expired] })];
  const releases = (actions) => actions.filter((a) => a.type === "release").length;
  assert.equal(releases(run(issues, { config: one })), 1);
  assert.equal(releases(run(issues, { config: one, comments: [record(9)] })), 1);
});

test("a fixing task that cannot start for another reason holds no Slot back", () => {
  const blocked = { blockedBy: [{ number: 1, state: "OPEN" }] };
  const paused = { labels: ["factory:queued", "ready-for-agent", "factory:paused"] };
  const spent = {
    comments: [1, 2, 3].map((id) => claimNote(id, "plan", `x${id}`, "failed")),
  };
  const cases = {
    "a native blocker": queued(9, blocked),
    "a pause": queued(9, paused),
    "the Attempt limit": queued(9, spent),
    "path overlap": planned(9, ["held/1/**"]),
  };
  for (const [why, fix] of Object.entries(cases)) {
    for (const first of [[], [frees(2)]]) {
      const issues = [running(1), ...first, queued(5), fix];
      const config = { max_running: 2 };
      assert.deepEqual(started(run(issues, { config, comments: [record(9)] })), [5], why);
    }
  }
});

test("the Daily cap still decides, and a fixing task it keeps waiting holds no Slot", () => {
  const limit = (tokens) => ({ turns: 10, minutes: 30, tokens });
  const config = {
    max_running: 1,
    budget: {
      daily_tokens: 1300,
      limits: { plan: limit(400), build: { s: limit(900), m: limit(900), l: limit(900) } },
    },
  };
  const issues = [queued(5), planned(9, ["a/**"])];
  const read = { spend: { comments: [] } };
  assert.deepEqual(started(run(issues, { config, read, comments: [record(9)] })), [9]);
  const tight = { ...config, budget: { ...config.budget, daily_tokens: 900 } };
  const actions = run(issues, { config: tight, read, comments: [record(9)] });
  assert.deepEqual(started(actions), [5]);
  assert.ok(codes(actions, 9).includes("daily-cap-wait"));
});

test("a conflicted fixing task at the gate takes a freed Slot for its resolution", () => {
  const head = "a".repeat(40);
  const conflicted = task(9, "ready-to-merge", {
    comments: [
      claimNote(1, "plan", "c9", "done"),
      planNote(2, "c9", ["a/**"]),
      claimNote(3, "build", "b9", "done"),
    ],
    pulls: [
      {
        number: 90,
        state: "OPEN",
        fork: false,
        branch: "factory/9/attempt-1",
        head,
        mergeable: false,
        ci: "SUCCESS",
      },
    ],
  });
  const issues = [frees(2), queued(5), conflicted];
  const read = {
    statuses: {
      [head]: ["review", "qa", "security"].map((stage) => ({
        context: `factory/${stage}`,
        state: "success",
        description: stage === "review" ? "review passed" : "passed",
        creator: BOT,
      })),
    },
    gate: {
      byIssue: {
        9: {
          pull: {
            number: 90,
            state: "OPEN",
            head,
            base: "main",
            mergeable: false,
            files: ["a/x.md"],
            lines: 5,
          },
          rulesText: JSON.stringify({ rules: [] }),
          required: ["ci"],
          headChecks: [{ name: "ci", state: "success" }],
          baseGreen: true,
          behind: true,
          conflict: true,
        },
      },
    },
  };
  const plain = run(issues, { config: one, read });
  const first = run(issues, { config: one, read, comments: [record(9)] });
  assert.deepEqual(started(plain), [5]);
  assert.ok(first.some((a) => a.type === "claim" && a.claim.stage === "resolve"));
  assert.deepEqual(started(first), [9]);
});

test("a record that gives no priority changes no decision", () => {
  const issues = [frees(2), queued(5), queued(9)];
  const plain = run(issues, { config: one });
  const sets = {
    none: [],
    recovered: [record(9), recovery()],
    unconfirmed: [note("The incident may be fixed by #9.")],
    forged: [record(9, { author: "mallory" })],
    edited: [record(9, { editor: "mallory" })],
    stale: [record(9, { hours: 25 })],
    malformed: [note(renderIncidentRecord({ incident: ID, task: 9 }).replace("task=9", "task=x"))],
    "missing task": [record(404)],
  };
  for (const [why, comments] of Object.entries(sets)) {
    assert.deepEqual(run(issues, { config: one, comments }), plain, why);
  }
  const closed = [frees(2), queued(5), queued(9, { state: "CLOSED" })];
  assert.deepEqual(
    run(closed, { config: one, comments: [record(9)] }),
    run(closed, { config: one }),
    "closed task",
  );
  assert.deepEqual(run(issues, { config: one, read: { incidents: { error: "x" } } }), plain);
});

test("a fixing task that waits for no Slot keeps its turn, so the gate's one merge is not reordered", () => {
  for (const issues of [
    [queued(3), running(9)],
    [queued(3), task(9, "ready-to-merge")],
    [queued(3), task(9, "needs-decision")],
  ]) {
    assert.deepEqual(run(issues, { comments: [record(9)] }), run(issues));
  }
});

function fakeTracker({ issues = [], comments = [], fail = 0 } = {}) {
  const calls = [];
  let left = fail;
  return {
    calls,
    readState: () => ({ issues: structuredClone(issues), truncated: [] }),
    readReleases: () => [],
    readWriters: () => [],
    readControl() {
      calls.push("readControl");
      if (left-- > 0) throw new Error("HTTP 502");
      return { number: 2, comments: structuredClone(comments) };
    },
    postComment: () => ({ id: 1 }),
    claim: () => 1000,
    readClaim: () => [],
    setState() {},
    release() {},
    comment() {},
  };
}
const shell = (tracker, config, extra = {}) => {
  const log = [];
  const { actions } = runSweep({
    tracker,
    engine: { ...ENGINE, startStage() {}, cancelStage() {} },
    config,
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: (issue, attempt) => `n${issue}a${attempt}`,
    dryRun: true,
    log: (line) => log.push(line),
    readTripEvidence: () => ({ issues: [] }),
    ...extra,
  });
  return { actions, log };
};

test("the record is read with no Daily cap and merge.mode off, once", () => {
  const tracker = fakeTracker({ issues: [queued(5), queued(9)], comments: [record(9)] });
  assert.deepEqual(started(shell(tracker, one).actions), [9]);
  assert.deepEqual(tracker.calls, ["readControl"]);
});

test("the cap, the merge gate and the record share one read of the control issue", () => {
  const tracker = fakeTracker({ issues: [queued(5), queued(9)], comments: [record(9)] });
  const config = { ...one, budget: { daily_tokens: 50_000_000 }, merge: { mode: "on" } };
  assert.deepEqual(started(shell(tracker, config).actions), [9]);
  assert.deepEqual(tracker.calls, ["readControl"]);
});

test("a failed read gives no priority, is logged and changes no other decision", () => {
  const issues = [queued(5), queued(9)];
  const before = shell(fakeTracker({ issues }), one);
  const after = shell(fakeTracker({ issues, comments: [record(9)], fail: 9 }), one);
  assert.deepEqual(after.actions, before.actions);
  assert.ok(
    after.log.some((l) => /control issue could not be read \(HTTP 502\).*priority/.test(l)),
  );
});

test("a read that fails for the merge gate is tried again for the cap, as before", () => {
  const tracker = fakeTracker({ issues: [queued(5), queued(9)], comments: [record(9)], fail: 1 });
  const config = { ...one, budget: { daily_tokens: 50_000_000 }, merge: { mode: "on" } };
  const { actions, log } = shell(tracker, config);
  assert.equal(tracker.calls.length, 2);
  assert.ok(log.some((l) => /merge gate could not read its trip/.test(l)));
  assert.ok(!log.some((l) => /no Daily cap notice/.test(l)));
  assert.deepEqual(started(actions), [9]);
});

test("with the Kill switch off the control issue is not read", () => {
  const tracker = fakeTracker({ issues: [queued(9)], comments: [record(9)] });
  shell(tracker, one, { killSwitch: "false" });
  assert.deepEqual(tracker.calls, []);
});
