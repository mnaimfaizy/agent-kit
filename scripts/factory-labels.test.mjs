// Label ownership by evidence (ADR 0038, docs/factory/labels.md): the pure
// functions under cli/src/factory/labels/, the sweep core's invariants over the
// `label-*` fixtures, and the shell and tracker parts, over fakes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { humanMoveKind } from "../cli/src/factory/labels/moves.mjs";
import {
  findRevert,
  parseRevert,
  plain,
  renderRestart,
  renderRevert,
  restartsOf,
} from "../cli/src/factory/labels/revert.mjs";
import {
  markedWithNoState,
  modifierMove,
  moverLogins,
  stateMoves,
} from "../cli/src/factory/labels/timeline.mjs";
import { isSpecPlan } from "../cli/src/factory/sweep/spec.mjs";
import { applyVoid, editedByOther } from "../cli/src/factory/labels/voided.mjs";
import { evidenceOf } from "../cli/src/factory/labels/evidence.mjs";
import {
  FACTORY_LABELS,
  HELD_STATES,
  RUNNING_STATES,
  SPEC_LABEL,
  STAGE_OF_STATE,
  STATES,
  stateLabel,
  stateOfLabel,
} from "../cli/src/factory/sweep/states.mjs";
import { renderVoidedClaim, parseClaim } from "../cli/src/factory/sweep/markers.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";
import { parseReadResponse, buildReadQuery } from "../cli/src/factory/tracker/github.mjs";

const BOT = "github-actions[bot]";
const isEngine = (login) => String(login).replace(/\[bot\]$/, "") === "github-actions";
const DIR = new URL("./fixtures/factory/sweep/", import.meta.url);
const labelFixtures = readdirSync(DIR)
  .filter((f) => f.startsWith("label-") && f.endsWith(".json"))
  .sort();

test("factory:spec is a modifier beside the states, never a Factory state", () => {
  assert.ok(FACTORY_LABELS.includes(SPEC_LABEL));
  assert.equal(SPEC_LABEL, "factory:spec");
  assert.equal(stateOfLabel(SPEC_LABEL), null);
  assert.equal(STATES.includes("spec"), false);
});

test("whoever last added or removed factory:spec has their permission read", () => {
  const timeline = [
    { kind: "labeled", label: "factory:spec", actor: "alice", at: "2026-12-02T09:00:00Z" },
    { kind: "unlabeled", label: "factory:spec", actor: "bob", at: "2026-12-02T09:30:00Z" },
  ];
  assert.equal(modifierMove(timeline, "factory:spec").actor, "bob");
  assert.deepEqual(moverLogins({ labels: [], timeline }), ["bob"]);
});

test("the read asks for the issues marked as a spec, and for each issue's parent", () => {
  const query = buildReadQuery();
  assert.match(query, /spec: issues\(first: 100, states: OPEN, labels: \["factory:spec"\]\)/);
  assert.match(query, /parent \{ number \}/);
  const repository = Object.fromEntries(
    STATES.map((_, i) => [`s${i}`, { pageInfo: { hasNextPage: false }, nodes: [] }]),
  );
  repository.spec = {
    pageInfo: { hasNextPage: true },
    nodes: [{ number: 5, labels: { nodes: [{ name: "factory:spec" }] }, parent: { number: 2 } }],
  };
  const read = parseReadResponse({ data: { repository } });
  assert.deepEqual(
    read.issues.map((i) => [i.number, i.labels, i.parent]),
    [[5, ["factory:spec"], 2]],
  );
  assert.deepEqual(read.truncated, ["factory:spec"]);
});

test("the seven Human moves, and what is no move", () => {
  assert.equal(humanMoveKind({ from: null, to: "queued" }), "enter");
  assert.equal(humanMoveKind({ from: "needs-decision", to: "queued" }), "answer");
  for (const from of [
    "planning",
    "planned",
    "building",
    "reviewing",
    "checking",
    "ready-to-merge",
    "queued",
  ]) {
    assert.equal(humanMoveKind({ from, to: "queued" }), "restart", from);
    assert.equal(humanMoveKind({ from, to: "needs-decision" }), "needs-decision", from);
  }
  assert.equal(humanMoveKind({ from: "merged", to: "queued" }), null, "merged is terminal");
  assert.equal(humanMoveKind({ from: "merged", to: "needs-decision" }), null);
  assert.equal(humanMoveKind({ from: "building", to: "queued", terminal: true }), null);
  assert.equal(
    humanMoveKind({ from: null, to: "needs-decision" }),
    null,
    "needs-decision comes from a state",
  );
  for (const to of [
    "planning",
    "planned",
    "building",
    "reviewing",
    "review-responding",
    "checking",
    "ready-to-merge",
    "merged",
  ]) {
    assert.equal(humanMoveKind({ from: "queued", to }), null, `no forward jump to ${to}`);
  }
});

test("the timeline gives each label's latest mover and where it came from", () => {
  const timeline = [
    {
      kind: "labeled",
      label: "factory:building",
      actor: "github-actions",
      at: "2026-12-02T08:00:00Z",
    },
    { kind: "labeled", label: "factory:queued", actor: "alice", at: "2026-12-02T09:00:00Z" },
    { kind: "unlabeled", label: "factory:building", actor: "alice", at: "2026-12-02T09:00:01Z" },
    { kind: "labeled", label: "bug", actor: "carol", at: "2026-12-02T09:05:00Z" },
  ];
  const moves = stateMoves(timeline);
  assert.deepEqual(moves.get("factory:queued"), {
    actor: "alice",
    at: "2026-12-02T09:00:00Z",
    from: "factory:building",
  });
  assert.equal(moves.get("factory:building").from, null);
  assert.equal(moves.has("bug"), false, "only state labels are moves");
});

test("a person who removes the old label before adding the new one still moved from the old", () => {
  const moves = stateMoves([
    {
      kind: "labeled",
      label: "factory:building",
      actor: "github-actions",
      at: "2026-12-02T08:00:00Z",
    },
    { kind: "unlabeled", label: "factory:building", actor: "alice", at: "2026-12-02T09:00:00Z" },
    { kind: "labeled", label: "factory:queued", actor: "alice", at: "2026-12-02T09:00:20Z" },
  ]);
  assert.equal(moves.get("factory:queued").from, "factory:building");
});

test("the paused move and the people whose permission a sweep reads", () => {
  const timeline = [
    {
      kind: "labeled",
      label: "factory:planned",
      actor: "github-actions",
      at: "2026-12-02T08:00:00Z",
    },
    { kind: "labeled", label: "factory:paused", actor: "alice", at: "2026-12-02T09:00:00Z" },
    { kind: "unlabeled", label: "factory:paused", actor: "bob", at: "2026-12-02T09:30:00Z" },
  ];
  assert.deepEqual(modifierMove(timeline, "factory:paused"), timeline[2]);
  assert.deepEqual(moverLogins({ labels: ["factory:planned"], timeline }).sort(), [
    "bob",
    "github-actions",
  ]);
  assert.deepEqual(moverLogins({ labels: ["factory:planned"] }), []);
});

test("the revert comment names the label, the count and the latest actor, and reads back", () => {
  const body = renderRevert({
    label: "factory:merged",
    count: 2,
    actor: "bob",
    at: "2026-12-02T09:00:00Z",
    target: "factory:building",
  });
  assert.deepEqual(parseRevert(body), {
    label: "factory:merged",
    count: 2,
    actor: "bob",
    at: "2026-12-02T09:00:00Z",
  });
  assert.match(body, /A person with write access may/);
  assert.match(body, /bob/);
  assert.doesNotMatch(body, /@/, "no mention that could ping");
  assert.equal(plain("evil actor --> <x>"), "evil_actor_-->_<x>".replace(/[<>]/g, "_"));
});

test("only the engine's own revert and restart comments are found", () => {
  const body = renderRevert({
    label: "factory:merged",
    count: 1,
    actor: "x",
    at: "2026-12-02T09:00:00Z",
  });
  const comments = [
    { id: 1, author: "mallory", body },
    {
      id: 2,
      author: BOT,
      body: renderRestart({ at: "2026-12-02T09:00:00Z", kind: "restart", actor: "alice" }),
    },
  ];
  assert.equal(findRevert(comments, isEngine, "factory:merged"), null);
  assert.deepEqual(restartsOf(comments, isEngine), [
    { commentId: 2, at: "2026-12-02T09:00:00Z", kind: "restart" },
  ]);
});

test("evidence last edited by someone else is void, by the engine it is not", () => {
  const claim =
    "<!-- factory:claim v=1 engine=workflow claim=c1 stage=plan attempt=1 run=9 expires=2026-12-02T12:00:00Z -->";
  const plan = "<!-- agent-kit-plan plan=1 claim=c1 -->**Plan 1**\n```agent-kit-plan\n{}\n```";
  const issue = {
    comments: [
      { id: 1, author: BOT, body: claim, editor: "mallory" },
      { id: 2, author: BOT, body: plan, editor: "mallory" },
      {
        id: 3,
        author: BOT,
        body: "<!-- factory:decision-request attempt=1 -->",
        editor: "mallory",
      },
      { id: 4, author: BOT, body: claim, editor: "github-actions" },
      { id: 5, author: "alice", body: "A1: yes", editor: "mallory" },
      { id: 6, author: "alice", body: "A1: yes", editor: "alice" },
      { id: 7, author: "alice", body: "thanks", editor: "mallory" },
    ],
  };
  assert.equal(editedByOther(issue.comments[3]), false);
  assert.equal(editedByOther(issue.comments[0]), true);
  const out = applyVoid(issue, isEngine);
  assert.deepEqual(
    out.comments.map((c) => [c.id, c.voided === true]),
    [
      [1, true],
      [2, true],
      [4, false],
      [6, false],
      [7, false],
    ],
  );
  assert.doesNotMatch(out.comments[1].body, /```agent-kit-plan/, "a voided plan has no header");
  assert.equal(
    applyVoid({ comments: [{ id: 1, author: BOT, body: claim }] }, isEngine).comments.length,
    1,
  );
});

test("a voided Claim is rewritten as released, and reads as released", () => {
  const body = renderVoidedClaim(
    {
      engine: "workflow",
      claim: "c1",
      stage: "plan",
      attempt: 1,
      run: "9",
      expires: "2026-12-02T12:00:00Z",
    },
    "expired",
  );
  assert.equal(parseClaim(body).released, "expired");
});

// The invariants the issue names, over every label fixture.
for (const file of labelFixtures) {
  const fixture = JSON.parse(readFileSync(new URL(file, DIR), "utf8"));
  const wrongMove = fixture.expect.some(
    (a) => a.type === "revert-label" && a.reason === "wrong-move",
  );
  if (!wrongMove) continue;
  test(`a revert is never an Attempt and never a new needs-decision: ${file.replace(/\.json$/, "")}`, () => {
    for (const action of fixture.expect) {
      assert.notEqual(action.type, "post-decision-request");
      assert.notEqual(action.type, "claim", "a reverted issue is not claimed in the same sweep");
      assert.notEqual(action.type, "start-stage");
      if (action.type === "release") assert.notEqual(action.reason, "failed");
      if (action.type === "set-state") assert.notEqual(action.to, "needs-decision");
    }
    // The comment is the one comment a revert makes.
    assert.ok(
      fixture.expect.filter((a) => a.type === "comment" || a.type === "edit-comment").length <= 1,
    );
  });
}

test("every fixture's wrong move is reverted with exactly one comment or edit, or one already counted", () => {
  const counted = new Set(["label-a-retried-revert-does-not-count-twice.json"]);
  for (const file of labelFixtures) {
    const f = JSON.parse(readFileSync(new URL(file, DIR), "utf8"));
    const wrong = f.expect.filter((a) => a.type === "revert-label" && a.reason === "wrong-move");
    const notes = f.expect.filter((a) => a.type === "comment" || a.type === "edit-comment");
    if (wrong.length) assert.equal(notes.length, counted.has(file) ? 0 : wrong.length, file);
  }
});

test("a Triage-only user has no moves: the same move by a write user is the only difference", () => {
  const read = (actor, writers) => ({
    issues: [
      {
        number: 7,
        labels: ["factory:queued", "ready-for-agent"],
        comments: [],
        timeline: [{ kind: "labeled", label: "factory:queued", actor, at: "2026-12-02T09:00:00Z" }],
      },
    ],
    writers,
  });
  const run = (r) =>
    sweep({
      read: r,
      killSwitch: "true",
      now: "2026-12-02T10:00:00Z",
      ctx: { engine: { name: "workflow", identity: BOT }, run: "1", nonce: () => "n" },
    }).map((a) => a.type);
  assert.deepEqual(run(read("alice", ["alice"])), ["comment", "claim", "set-state", "start-stage"]);
  assert.deepEqual(run(read("mallory", ["alice"])), ["comment", "revert-label"]);
  assert.deepEqual(
    run(read("Alice", ["alice"])),
    ["comment", "claim", "set-state", "start-stage"],
    "logins compare case-insensitively",
  );
});

test("the read asks for the timeline and each comment's editor, and carries both", () => {
  const query = buildReadQuery();
  assert.match(query, /timelineItems\(last: 100, itemTypes: \[LABELED_EVENT, UNLABELED_EVENT\]\)/);
  assert.match(query, /editor \{ login \}/);
  const node = (extra) => ({
    number: 7,
    title: "t",
    state: "OPEN",
    body: "",
    labels: { nodes: [{ name: "factory:queued" }] },
    comments: {
      totalCount: 2,
      nodes: [
        {
          databaseId: 1,
          author: { login: "github-actions" },
          editor: { login: "mallory" },
          body: "x",
          createdAt: "t",
        },
        { databaseId: 2, author: { login: "alice" }, editor: null, body: "y", createdAt: "t" },
      ],
    },
    closedByPullRequestsReferences: { nodes: [] },
    ...extra,
  });
  const response = (n) => ({
    data: {
      repository: Object.fromEntries(
        Array.from({ length: STATES.length }, (_, i) => [
          `s${i}`,
          { pageInfo: { hasNextPage: false }, nodes: i === 0 ? [n] : [] },
        ]),
      ),
    },
  });
  const withTimeline = parseReadResponse(
    response(
      node({
        timelineItems: {
          nodes: [
            {
              __typename: "LabeledEvent",
              createdAt: "2026-12-02T09:00:00Z",
              actor: { login: "alice" },
              label: { name: "factory:queued" },
            },
            {
              __typename: "UnlabeledEvent",
              createdAt: "2026-12-02T09:00:01Z",
              actor: null,
              label: { name: "factory:building" },
            },
          ],
        },
      }),
    ),
  ).issues[0];
  assert.equal(withTimeline.comments[0].editor, "mallory");
  assert.equal("editor" in withTimeline.comments[1], false);
  assert.deepEqual(withTimeline.timeline, [
    { kind: "labeled", label: "factory:queued", actor: "alice", at: "2026-12-02T09:00:00Z" },
    { kind: "unlabeled", label: "factory:building", actor: "", at: "2026-12-02T09:00:01Z" },
  ]);
  assert.equal(
    "timeline" in parseReadResponse(response(node({}))).issues[0],
    false,
    "no timeline asked, none claimed",
  );
});

// The shell: permission read, and the new writes.
function tracker({ issue, writers, failWriters }) {
  const calls = [];
  const comments = [...(issue.comments ?? [])];
  return {
    calls,
    readState: () => ({ issues: [structuredClone({ ...issue, comments })], truncated: [] }),
    readWriters(logins) {
      calls.push(["readWriters", [...logins].sort()]);
      if (failWriters) throw new Error("boom");
      return writers.filter((w) => logins.includes(w));
    },
    comment: (n, body) => calls.push(["comment", n, body.slice(0, 40)]),
    editComment: (id, body) => calls.push(["editComment", id, body.slice(0, 40)]),
    revertLabels: (n, change) => calls.push(["revertLabels", n, change]),
    removeLabel: (n, label) => calls.push(["removeLabel", n, label]),
    release: (id, reason) => calls.push(["release", id, reason]),
    setState: (n, from, to) => calls.push(["setState", n, from, to]),
    claim: () => assert.fail("no claim here"),
  };
}
const engine = { name: "workflow", identity: BOT, startStage() {}, cancelStage() {} };
const shell = (t, log = () => {}) =>
  runSweep({
    tracker: t,
    engine,
    killSwitch: "true",
    clock: () => Date.parse("2026-12-02T10:00:00Z"),
    run: "1",
    nonce: () => "n",
    log,
  });

const wrongIssue = {
  number: 7,
  labels: ["factory:merged", "agent:plan"],
  comments: [],
  timeline: [
    { kind: "labeled", label: "factory:merged", actor: "mallory", at: "2026-12-02T09:00:00Z" },
  ],
};

test("the shell reads the permission of the people who moved labels, once each, and applies a revert and a Trigger refusal", () => {
  const t = tracker({ issue: wrongIssue, writers: ["alice"] });
  const { results } = shell(t);
  assert.deepEqual(t.calls[0], ["readWriters", ["mallory"]]);
  assert.deepEqual(
    t.calls.slice(1).map((c) => c[0]),
    ["removeLabel", "comment", "comment", "revertLabels"],
  );
  assert.deepEqual(t.calls.at(-1), ["revertLabels", 7, { add: [], remove: ["factory:merged"] }]);
  assert.ok(results.every((r) => r.status === "done"));
});

test("a failed permission read judges no label and says so; a Trigger label is still refused", () => {
  const t = tracker({ issue: wrongIssue, writers: [], failWriters: true });
  const lines = [];
  shell(t, (l) => lines.push(l));
  assert.ok(lines.some((l) => /could not be read/.test(l)));
  assert.ok(t.calls.every((c) => c[0] !== "revertLabels"));
  assert.ok(t.calls.some((c) => c[0] === "removeLabel" && c[2] === "agent:plan"));
});

test("a voided Claim is rewritten whole, not just edited, so the engine is its last editor again", () => {
  const issue = {
    number: 7,
    labels: ["factory:planning"],
    comments: [
      {
        id: 3,
        author: BOT,
        editor: "mallory",
        createdAt: "2026-12-02T08:00:00Z",
        body: "<!-- factory:claim v=1 engine=workflow claim=c7 stage=plan attempt=1 run=9 expires=2026-12-02T12:15:00Z released=done -->",
      },
    ],
    timeline: [
      {
        kind: "labeled",
        label: "factory:planning",
        actor: "github-actions",
        at: "2026-12-02T08:00:00Z",
      },
    ],
  };
  const t = tracker({ issue, writers: [] });
  shell(t);
  const edit = t.calls.find((c) => c[0] === "editComment");
  assert.equal(edit[1], 3);
  assert.equal(
    t.calls.some((c) => c[0] === "release"),
    false,
    "the rewrite replaces the release",
  );
  assert.deepEqual(t.calls.find((c) => c[0] === "setState").slice(1), [7, "planning", "queued"]);
});

test("factory:review-responding is a running, held state of the review-respond Stage, and a hand move into it is no Human move", () => {
  assert.ok(STATES.includes("review-responding"));
  assert.equal(stateOfLabel(stateLabel("review-responding")), "review-responding");
  assert.ok(RUNNING_STATES.includes("review-responding"), "it holds a Slot");
  assert.ok(HELD_STATES.includes("review-responding"), "its task holds its build");
  assert.equal(STAGE_OF_STATE["review-responding"], "review-respond");
  for (const from of [null, "reviewing", "checking", "needs-decision"]) {
    assert.equal(humanMoveKind({ from, to: "review-responding" }), null, String(from));
  }
});

test("a review-respond Claim is the evidence for factory:review-responding, and only a live one names it as the target", () => {
  const plan = {
    stage: "plan",
    attempt: 1,
    released: "done",
    expires: "2026-12-02T08:45:00Z",
    commentId: 1,
  };
  const build = {
    stage: "build",
    attempt: 1,
    released: "done",
    expires: "2026-12-02T09:00:00Z",
    commentId: 2,
  };
  const round = (extra) => ({
    stage: "review-respond",
    attempt: 1,
    expires: "2026-12-02T11:00:00Z",
    commentId: 3,
    ...extra,
  });
  const evidence = (claims) =>
    evidenceOf({
      issue: { number: 7, comments: [], pulls: [] },
      claims,
      statuses: {},
      isEngine,
      nowMs: Date.parse("2026-12-02T10:00:00Z"),
    });
  assert.equal(evidence([plan, build]).supports("review-responding"), false, "no round Claim");
  assert.equal(evidence([plan, build, round()]).supports("review-responding"), true);
  assert.equal(evidence([plan, build, round()]).target, "review-responding");
  assert.equal(evidence([plan, build, round({ released: "done" })]).target, "reviewing");
});

test("the engine's own re-add of factory:spec, after a revert, is no add on a stateful issue", () => {
  const timeline = [
    { kind: "labeled", label: "factory:spec", actor: "alice", at: "2026-12-02T09:00:00Z" },
    { kind: "labeled", label: "factory:planning", actor: BOT, at: "2026-12-02T09:10:00Z" },
    { kind: "unlabeled", label: "factory:spec", actor: "bob", at: "2026-12-02T09:20:00Z" },
    { kind: "labeled", label: "factory:spec", actor: BOT, at: "2026-12-02T09:30:00Z" },
  ];
  assert.equal(markedWithNoState(timeline, SPEC_LABEL, isEngine), true);
  const issue = {
    labels: [SPEC_LABEL, "factory:planning"],
    subIssueCount: 0,
    timeline,
    comments: [],
  };
  assert.equal(isSpecPlan(issue, isEngine), true);
});

test("a state label added in the same second as factory:spec counts as already present", () => {
  const at = "2026-12-02T09:00:00Z";
  for (const order of [
    ["factory:queued", SPEC_LABEL],
    [SPEC_LABEL, "factory:queued"],
  ]) {
    const timeline = order.map((label) => ({ kind: "labeled", label, actor: "alice", at }));
    assert.equal(markedWithNoState(timeline, SPEC_LABEL, isEngine), false, order.join());
    const issue = { labels: [SPEC_LABEL, "factory:queued"], subIssueCount: 0, timeline };
    assert.equal(isSpecPlan(issue, isEngine), false, order.join());
  }
});

test("a spec label added while a task plans is no put-back when it was removed with no state (#9)", () => {
  const spec = (kind, at) => ({ kind, label: SPEC_LABEL, actor: "alice", at });
  const state = (label, at) => ({ kind: "labeled", label, actor: "alice", at });
  const timeline = [
    spec("labeled", "2026-12-01T09:00:00Z"),
    spec("unlabeled", "2026-12-01T09:05:00Z"),
    state("factory:queued", "2026-12-02T09:00:00Z"),
    state("factory:planning", "2026-12-02T09:10:00Z"),
    spec("labeled", "2026-12-02T09:20:00Z"),
  ];
  assert.equal(markedWithNoState(timeline, SPEC_LABEL), false);
  const issue = { labels: [SPEC_LABEL, "factory:planning"], subIssueCount: 0, timeline };
  assert.equal(isSpecPlan(issue, isEngine), false);
});

test("a person's own remove and re-add of factory:spec keeps the first mark only while a state was on at both", () => {
  const ev = (kind, label, at) => ({ kind, label, actor: "alice", at });
  const head = [ev("labeled", SPEC_LABEL, "2026-12-01T09:00:00Z")];
  const planning = ev("labeled", "factory:planning", "2026-12-01T09:10:00Z");
  const gone = ev("unlabeled", "factory:planning", "2026-12-01T09:25:00Z");
  const off = ev("unlabeled", SPEC_LABEL, "2026-12-01T09:20:00Z");
  const on = ev("labeled", SPEC_LABEL, "2026-12-01T09:30:00Z");
  // A state on at the removal and at the re-add: a put-back, the first mark stands.
  assert.equal(markedWithNoState([...head, planning, off, on], SPEC_LABEL), true);
  // The state left between the removal and the re-add: the re-add is a new mark with no state.
  assert.equal(markedWithNoState([...head, planning, off, gone, on], SPEC_LABEL), true);
  // A state came in between instead: the re-add is a new mark made with a state on.
  const later = ev("labeled", "factory:planning", "2026-12-01T09:25:00Z");
  assert.equal(markedWithNoState([...head, off, later, on], SPEC_LABEL), false);
});
