// A plan's split (docs/factory/split.md) and entering a spec that has sub-issues: the
// markers, the shell's writes over a fake tracker (never a real `gh`), the repeated sweep that makes
// or queues nothing twice, and the close-out. The core's own behaviour is held by the `split-*` and
// `spec-*` fixtures in scripts/fixtures/factory/sweep/.
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import {
  parseChildMarker,
  parseSplitComment,
  renderChildBody,
  renderChildMarker,
  renderCloseComment,
  renderSplitComment,
} from "../cli/src/factory/sweep/split.mjs";
import { parseSpecEntered } from "../cli/src/factory/sweep/spec.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";

const BOT = "github-actions[bot]";
const NOW = Date.parse("2026-12-02T10:00:00Z");
const ENGINE = { name: "workflow", identity: BOT, startStage() {}, cancelStage() {} };

const SPLIT = [
  {
    title: "Add the parser",
    summary: "Parse the file.",
    allowed_paths: ["cli/src/parse/**"],
    blocked_by: [],
  },
  {
    title: "Wire the command",
    summary: "Call it.",
    allowed_paths: ["cli/src/command.mjs"],
    blocked_by: ["Add the parser"],
  },
  {
    title: "Document it",
    summary: "Write the guide.",
    allowed_paths: ["docs/**"],
    blocked_by: ["Add the parser", "Wire the command"],
  },
];
const header = (split) => ({
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "The page exists", check: "manual", how: "Open it." }],
  ...(split ? { split } : {}),
});

test("a child's marker reads back, and a version this reader does not know is no marker", () => {
  const marker = renderChildMarker({ parent: 7, plan: 2, index: 1 });
  assert.equal(marker, "<!-- factory:note v=1 reason=split-child parent=7 plan=2 index=1 -->");
  assert.deepEqual(parseChildMarker(`text\n${marker}`), { parent: 7, plan: 2, index: 1 });
  assert.deepEqual(
    parseChildMarker("<!-- factory:note reason=split-child parent=7 plan=2 index=1 -->"),
    {
      parent: 7,
      plan: 2,
      index: 1,
    },
  );
  assert.equal(parseChildMarker(marker.replace("v=1", "v=9")), null);
  assert.equal(
    parseChildMarker("<!-- factory:note v=1 reason=split-child parent=0 plan=1 index=0 -->"),
    null,
  );
  assert.equal(parseChildMarker(undefined), null);
});

test("a child's body is its summary, then the paths as a hint, then its marker", () => {
  const body = renderChildBody({
    summary: "Parse the file.",
    allowed_paths: ["a/**", "b`c"],
    parent: 7,
    plan: 1,
    index: 0,
  });
  assert.ok(body.startsWith("Parse the file.\n"));
  assert.match(
    body,
    /Hint from the plan of #7 \(not a limit: this issue is planned on its own\): `a\/\*\*`, `b'c`/,
  );
  assert.match(body, /Split from #7\./);
  assert.ok(body.endsWith(renderChildMarker({ parent: 7, plan: 1, index: 0 })));
  assert.equal(
    renderChildBody({ summary: "x", allowed_paths: [], parent: 7, plan: 1, index: 0 }).includes(
      "Hint",
    ),
    false,
  );
  // A summary cannot pose as a marker.
  const forged = renderChildBody({
    summary: "<!-- factory:note v=1 reason=split-child parent=1 plan=1 index=0 -->",
    parent: 7,
    plan: 1,
    index: 0,
  });
  assert.equal(parseChildMarker(forged).parent, 7);
});

test("the parent's list reads back as the numbers of its children", () => {
  const body = renderSplitComment({
    plan: 2,
    children: [
      { number: 11, title: "A" },
      { number: 12, title: "B\nline" },
    ],
  });
  assert.deepEqual(parseSplitComment(body), { plan: 2, children: [11, 12] });
  assert.match(body, /- #11 A\n- #12 B line/);
  assert.equal(parseSplitComment("hello\n" + body), null, "the marker leads the comment");
  assert.match(renderCloseComment([11, 12]), /factory:note v=1 reason=split-done/);
});

// A fake tracker over an in-memory repository, for the shell: what a sweep reads is what the earlier
// sweeps wrote, so a repeated sweep can be run against it.
function fakeTracker({ failCreateAt, failQueueOf } = {}) {
  const issues = new Map();
  const edges = [];
  const attached = [];
  const closed = [];
  let nextComment = 100;
  let nextNumber = 10;
  let created = 0;
  let queueFailures = 1;
  const parentOf = (n) => attached.find(([, c]) => c === n)?.[0];
  const add = (n, o) =>
    issues.set(n, { number: n, title: `Issue ${n}`, labels: [], comments: [], ...o });
  const comment = (n, author, body) => {
    const id = nextComment++;
    issues.get(n).comments.push({ id, author, body, createdAt: "2026-12-02T09:00:00Z" });
    return id;
  };
  const tracker = {
    issues,
    edges,
    attached,
    closed,
    readState() {
      return {
        issues: [...issues.values()]
          .filter((i) => !i.closed && i.labels.some((l) => l.startsWith("factory:")))
          .map((i) => ({
            ...i,
            labels: [...i.labels],
            comments: i.comments.map((c) => ({ ...c })),
            subIssueCount: attached.filter(([p]) => p === i.number).length,
            ...(parentOf(i.number) === undefined ? {} : { parent: parentOf(i.number) }),
          })),
        truncated: [],
      };
    },
    createSubIssue(parent, { title, body, labels }) {
      created += 1;
      if (created === failCreateAt) throw new Error("HTTP 502");
      const number = nextNumber++;
      add(number, { title, body, labels: [...labels] });
      attached.push([parent, number]);
      return { number };
    },
    addSubIssue(parent, child) {
      if (!attached.some(([p, c]) => p === parent && c === child)) attached.push([parent, child]);
    },
    addBlockedBy(issue, blocker) {
      if (!edges.some(([i, b]) => i === issue && b === blocker)) edges.push([issue, blocker]);
    },
    postComment(n, body) {
      return { id: comment(n, BOT, body) };
    },
    comment(n, body) {
      return comment(n, BOT, body);
    },
    release(id, reason) {
      for (const i of issues.values())
        for (const c of i.comments) if (c.id === id) c.body = releaseClaimBody(c.body, reason);
    },
    revertLabels(n, { add = [], remove = [] }) {
      if (n === failQueueOf && queueFailures-- > 0) throw new Error("HTTP 502");
      const i = issues.get(n);
      i.labels = i.labels.filter((l) => !remove.includes(l)).concat(add);
    },
    removeLabel(n, label) {
      const i = issues.get(n);
      i.labels = i.labels.filter((l) => l !== label);
    },
    setState(n, from, to) {
      const i = issues.get(n);
      i.labels = i.labels.filter((l) => l !== `factory:${from}`).concat(`factory:${to}`);
    },
    closeIssue(n, text) {
      issues.get(n).closed = true;
      closed.push([n, text]);
      comment(n, BOT, text);
    },
    readSplitParent(n) {
      const kids = attached.filter(([p]) => p === n).map(([, c]) => issues.get(c));
      return {
        number: n,
        state: issues.get(n).closed ? "CLOSED" : "OPEN",
        labels: [...issues.get(n).labels],
        comments: issues.get(n).comments,
        children: kids.map((k) => ({
          number: k.number,
          state: k.closed ? "CLOSED" : "OPEN",
          labels: [...k.labels],
          merged: Boolean(k.closed) && k.labels.includes("factory:merged"),
        })),
      };
    },
    add,
    comment_: comment,
  };
  return tracker;
}

const sweepOnce = (tracker, logs = []) =>
  runSweep({
    tracker,
    engine: ENGINE,
    config: { plan_approval: "none" },
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: (issue, attempt) => `n${issue}a${attempt}`,
    log: (line) => logs.push(line),
  });

function parentPlanning(tracker) {
  tracker.add(7, { labels: ["factory:planning"] });
  tracker.comment_(
    7,
    BOT,
    "<!-- factory:claim v=1 engine=workflow claim=c7 stage=plan attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
  );
  tracker.comment_(
    7,
    BOT,
    renderPlanComment({ n: 1, claim: "c7", header: header(SPLIT), prose: "Do it." }),
  );
}

test("a hand-written sub-issue whose plan splits is held to one level, its unlabelled parent read for it", () => {
  const tracker = fakeTracker();
  parentPlanning(tracker);
  tracker.add(500, {});
  tracker.attached.push([500, 7]);
  const { results } = sweepOnce(tracker);
  assert.deepEqual(
    results.map((r) => `${r.action.type}:${r.status}`),
    ["post-decision-request:done", "set-state:done", "release:done"],
  );
  assert.deepEqual(tracker.issues.get(7).labels, ["factory:needs-decision"]);
  assert.deepEqual(tracker.attached, [[500, 7]], "no sub-issue is made");
});

test("a sub-issue marked as a spec is never entered: it is asked once and waits for a person", () => {
  const tracker = fakeTracker();
  tracker.readWriters = () => [];
  tracker.add(500, {});
  tracker.add(7, { labels: ["factory:spec"] });
  tracker.attached.push([500, 7]);
  tracker.add(8, { labels: ["ready-for-agent"] });
  tracker.attached.push([7, 8]);
  sweepOnce(tracker);
  assert.deepEqual(tracker.issues.get(7).labels, ["factory:spec", "factory:needs-decision"]);
  assert.deepEqual(tracker.issues.get(8).labels, ["ready-for-agent"], "nothing under it is queued");
  const said = tracker.issues.get(7).comments.length;
  sweepOnce(tracker);
  assert.equal(tracker.issues.get(7).comments.length, said, "asked once");
});

test("a split creates each child as a queued sub-issue, links the blockers, lists the children and clears the parent", () => {
  const tracker = fakeTracker();
  parentPlanning(tracker);
  const { results } = sweepOnce(tracker);
  assert.deepEqual(
    results.map((r) => `${r.action.type}:${r.status}`),
    ["split:done", "release:done", "remove-label:done"],
  );
  const children = [...tracker.issues.values()].filter((i) => i.number > 7);
  assert.deepEqual(
    children.map((c) => [c.number, c.title, c.labels]),
    [
      [10, "Add the parser", ["ready-for-agent", "factory:queued"]],
      [11, "Wire the command", ["ready-for-agent", "factory:queued"]],
      [12, "Document it", ["ready-for-agent", "factory:queued"]],
    ],
  );
  assert.ok(children[0].body.startsWith("Parse the file.\n"));
  assert.deepEqual(tracker.attached, [
    [7, 10],
    [7, 11],
    [7, 12],
  ]);
  assert.deepEqual(tracker.edges, [
    [11, 10],
    [12, 10],
    [12, 11],
  ]);
  const parent = tracker.issues.get(7);
  assert.deepEqual(parent.labels, [], "the parent's Factory state is removed");
  const list = parent.comments.map((c) => parseSplitComment(c.body)).filter(Boolean);
  assert.deepEqual(list, [{ plan: 1, children: [10, 11, 12] }]);
  assert.match(parent.comments[0].body, /released=done/);
});

test("a repeated sweep creates no child twice, even after one that stopped half way", () => {
  const tracker = fakeTracker({ failCreateAt: 2 });
  parentPlanning(tracker);
  const first = sweepOnce(tracker);
  assert.deepEqual(
    first.results.map((r) => `${r.action.type}:${r.status}`),
    ["split:failed", "release:skipped", "remove-label:skipped"],
  );
  assert.equal([...tracker.issues.values()].filter((i) => i.number > 7).length, 1);
  assert.deepEqual(
    tracker.issues.get(7).labels,
    ["factory:planning"],
    "the parent keeps its state until the split is done",
  );
  // The child that was made waits for its parent: it is not planned before its blockers exist.
  const second = sweepOnce(tracker);
  assert.deepEqual(
    second.results
      .filter((r) => r.action.type !== "notice")
      .map((r) => `${r.action.type}:${r.status}`),
    ["split:done", "release:done", "remove-label:done"],
  );
  const children = [...tracker.issues.values()].filter((i) => i.number > 7);
  assert.deepEqual(
    children.map((c) => c.title),
    ["Add the parser", "Wire the command", "Document it"],
  );
  assert.deepEqual(tracker.edges, [
    [11, 10],
    [12, 10],
    [12, 11],
  ]);
  // A third sweep: the parent has no state, so nothing is made, linked or listed again.
  const third = sweepOnce(tracker);
  assert.equal(
    third.results.filter((r) =>
      ["split", "release", "remove-label", "close-parent"].includes(r.action.type),
    ).length,
    0,
  );
  assert.equal([...tracker.issues.values()].filter((i) => i.number > 7).length, 3);
  assert.equal(tracker.issues.get(7).comments.filter((c) => parseSplitComment(c.body)).length, 1);
});

test("once every child is merged the parent is closed, and not before", () => {
  const tracker = fakeTracker();
  parentPlanning(tracker);
  sweepOnce(tracker);
  // Two of the three merged earlier (closed, `factory:merged`); the third merged by a person.
  for (const n of [10, 11])
    Object.assign(tracker.issues.get(n), { closed: true, labels: ["factory:merged"] });
  const third = tracker.issues.get(12);
  Object.assign(third, {
    closed: true,
    labels: ["factory:ready-to-merge"],
    comments: [
      {
        id: 900,
        author: BOT,
        body: "<!-- factory:claim v=1 engine=workflow claim=b12 stage=build attempt=1 run=9 expires=2026-12-02T08:00:00Z released=done -->",
        createdAt: "2026-12-02T08:00:00Z",
      },
    ],
  });
  third.pulls = [
    { number: 99, state: "MERGED", branch: "factory/12/attempt-1", head: "a".repeat(40) },
  ];
  const read = tracker.readState;
  tracker.readState = () => {
    const out = read();
    for (const i of out.issues) if (i.number === 12) i.pulls = third.pulls;
    // A closed `ready-to-merge` issue is read, like the GraphQL read does.
    if (!out.issues.some((i) => i.number === 12)) out.issues.push({ ...third });
    return out;
  };
  const { results } = runSweep({
    tracker,
    engine: ENGINE,
    config: { plan_approval: "none", merge: { mode: "shadow" } },
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "x",
    log: () => {},
  });
  const done = results
    .filter((r) => r.action.type !== "notice")
    .map((r) => `${r.action.type}:${r.status}`);
  assert.deepEqual(
    done,
    ["close-parent:done", "set-state:done"],
    "the parent closes ahead of the last child's own move",
  );
  assert.deepEqual(
    tracker.closed.map(([n]) => n),
    [7],
  );
  assert.match(tracker.closed[0][1], /#10, #11, #12/);
  assert.equal(tracker.issues.get(7).closed, true);
});

test("a close that fails leaves the last child where the next sweep tries again", () => {
  const tracker = fakeTracker();
  parentPlanning(tracker);
  sweepOnce(tracker);
  for (const n of [10, 11])
    Object.assign(tracker.issues.get(n), { closed: true, labels: ["factory:merged"] });
  const last = tracker.issues.get(12);
  Object.assign(last, { closed: true, labels: ["factory:ready-to-merge"], comments: [] });
  last.pulls = [
    { number: 99, state: "MERGED", branch: "factory/12/attempt-1", head: "a".repeat(40) },
  ];
  tracker.readState = () => ({ issues: [{ ...last }], truncated: [] });
  let failing = true;
  const close = tracker.closeIssue;
  tracker.closeIssue = (...args) => {
    if (failing) throw new Error("HTTP 500");
    return close(...args);
  };
  const run = () =>
    runSweep({
      tracker,
      engine: ENGINE,
      config: { plan_approval: "none", merge: { mode: "shadow" } },
      killSwitch: "true",
      clock: () => NOW,
      run: "1",
      nonce: () => "x",
      log: () => {},
    });
  assert.deepEqual(
    run().results.map((r) => `${r.action.type}:${r.status}`),
    ["close-parent:failed", "set-state:skipped"],
  );
  assert.deepEqual(last.labels, ["factory:ready-to-merge"], "the child is not recorded merged yet");
  failing = false;
  assert.deepEqual(
    run().results.map((r) => `${r.action.type}:${r.status}`),
    ["close-parent:done", "set-state:done"],
  );
});

test("a parent that cannot be read is carried as an error and closes nothing", () => {
  const tracker = fakeTracker();
  tracker.add(12, {
    labels: ["factory:merged"],
    body: renderChildBody({ summary: "x", parent: 7, plan: 1, index: 0 }),
  });
  tracker.readSplitParent = () => {
    throw new Error("HTTP 502");
  };
  const logs = [];
  const { results } = sweepOnce(tracker, logs);
  assert.equal(
    results.some((r) => r.action.type === "close-parent"),
    false,
  );
  assert.ok(logs.some((l) => /#7: the parent of a split could not be read \(HTTP 502\)/.test(l)));
});

// ---- the github mapping, over a fake gh

const ok = (stdout = "") => ({
  status: 0,
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
  stderr: "",
});

test("creating a sub-issue sends title, body and labels in one request, then attaches it to its parent", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args, input) => {
      calls.push({ args, input });
      return args.some((a) => a === "repos/o/r/issues") ? ok({ number: 31, id: 9001 }) : ok({});
    },
  });
  assert.deepEqual(
    tracker.createSubIssue(7, {
      title: "T",
      body: "B",
      labels: ["ready-for-agent", "factory:queued"],
    }),
    { number: 31 },
  );
  assert.deepEqual(calls[0].args, ["api", "-X", "POST", "repos/o/r/issues", "--input", "-"]);
  assert.deepEqual(JSON.parse(calls[0].input), {
    title: "T",
    body: "B",
    labels: ["ready-for-agent", "factory:queued"],
  });
  assert.deepEqual(calls[1].args, [
    "api",
    "-X",
    "POST",
    "repos/o/r/issues/7/sub_issues",
    "--input",
    "-",
  ]);
  assert.deepEqual(JSON.parse(calls[1].input), { sub_issue_id: 9001 });
});

test("attaching a sub-issue that is already attached is done; another failure throws", () => {
  const make = (result) =>
    createGithubTracker({
      repo: "o/r",
      gh: (args) => (args.includes("repos/o/r/issues/31") ? ok({ id: 9001 }) : result),
    });
  make({
    status: 1,
    stdout: "",
    stderr: "Validation Failed: sub issue may only have one parent, already added",
  }).addSubIssue(7, 31);
  assert.throws(
    () => make({ status: 1, stdout: "", stderr: "HTTP 500" }).addSubIssue(7, 31),
    /sub_issues failed/,
  );
});

test("a blocking edge is added once: an issue that already blocks is not added again", () => {
  const calls = [];
  const edges = [{ number: 10 }];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args, input) => {
      calls.push({ args, input });
      if (args.at(-1) === "--slurp") return ok([edges]);
      if (args.includes("repos/o/r/issues/12")) return ok({ id: 5012 });
      return ok({});
    },
  });
  tracker.addBlockedBy(11, 10);
  assert.equal(calls.filter((c) => c.args.includes("POST")).length, 0);
  tracker.addBlockedBy(11, 12);
  const post = calls.find((c) => c.args.includes("POST"));
  assert.equal(post.args[3], "repos/o/r/issues/11/dependencies/blocked_by");
  assert.deepEqual(JSON.parse(post.input), { issue_id: 5012 });
});

test("a split parent is read with its list's editors and each sub-issue's merged state", () => {
  const data = {
    data: {
      repository: {
        issue: {
          number: 7,
          state: "OPEN",
          comments: {
            nodes: [
              {
                databaseId: 3,
                author: { login: BOT },
                editor: { login: "mallory" },
                body: "x",
                createdAt: "t",
              },
            ],
          },
          labels: { nodes: [{ name: "factory:spec" }] },
          subIssues: {
            pageInfo: { hasNextPage: false },
            nodes: [
              { number: 11, state: "CLOSED", labels: { nodes: [{ name: "factory:merged" }] } },
              {
                number: 12,
                state: "CLOSED",
                labels: { nodes: [{ name: "factory:needs-decision" }] },
              },
              { number: 13, state: "OPEN", labels: { nodes: [{ name: "factory:merged" }] } },
            ],
          },
        },
      },
    },
  };
  const tracker = createGithubTracker({ repo: "o/r", gh: () => ok(data) });
  const parent = tracker.readSplitParent(7);
  assert.equal(parent.comments[0].editor, "mallory");
  assert.deepEqual(parent.labels, ["factory:spec"]);
  assert.deepEqual(parent.children, [
    { number: 11, state: "CLOSED", labels: ["factory:merged"], merged: true },
    { number: 12, state: "CLOSED", labels: ["factory:needs-decision"], merged: false },
    { number: 13, state: "OPEN", labels: ["factory:merged"], merged: false },
  ]);
  data.data.repository.issue.subIssues.pageInfo.hasNextPage = true;
  assert.throws(() => tracker.readSplitParent(7), /more than 100 sub-issues/);
});

test("closing an issue closes it as completed, then comments", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => (calls.push(args), ok({ id: 1 })),
  });
  tracker.closeIssue(7, "done");
  assert.match(calls[1].join(" "), /issues\/7\/comments/);
  assert.ok(calls[0].includes("state=closed") && calls[0].includes("state_reason=completed"));
});

test("siblings that share a title are each a blocker of the entries that name it", () => {
  const tracker = fakeTracker();
  tracker.add(7, { labels: ["factory:planning"] });
  tracker.comment_(
    7,
    BOT,
    "<!-- factory:claim v=1 engine=workflow claim=c7 stage=plan attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
  );
  const twins = [
    { title: "Migrate", summary: "One.", allowed_paths: ["a/**"], blocked_by: [] },
    { title: "Migrate", summary: "Two.", allowed_paths: ["b/**"], blocked_by: [] },
    { title: "Verify", summary: "Check.", allowed_paths: ["c/**"], blocked_by: ["Migrate"] },
  ];
  tracker.comment_(
    7,
    BOT,
    renderPlanComment({ n: 1, claim: "c7", header: header(twins), prose: "Do it." }),
  );
  const { results } = sweepOnce(tracker);
  assert.equal(results[0].status, "done", results[0].error);
  assert.deepEqual(tracker.edges, [
    [12, 10],
    [12, 11],
  ]);
});

/** A spec marked by a person, with four sub-issues: two with no state, one building, one closed. */
function markedSpec(tracker) {
  tracker.add(7, { labels: ["factory:spec"] });
  const subs = [[20], [21, ["factory:building"]], [22], [23, [], true]];
  for (const [n, labels = [], closed = false] of subs) {
    tracker.add(n, { labels: [...labels, "ready-for-agent"], closed });
    tracker.attached.push([7, n]);
  }
}
const queuedOf = (tracker) =>
  [...tracker.issues.values()]
    .filter((i) => i.labels.includes("factory:queued") || i.labels.includes("factory:planning"))
    .map((i) => i.number);
const lists = (tracker) =>
  tracker.issues
    .get(7)
    .comments.map((c) => parseSpecEntered(c.body))
    .filter(Boolean);

test("entering a spec queues its stateless open sub-issues and lists them, once", () => {
  const tracker = fakeTracker();
  markedSpec(tracker);
  sweepOnce(tracker);
  assert.deepEqual(queuedOf(tracker), [20, 22]);
  assert.deepEqual(lists(tracker), [{ children: [20, 22] }]);
  assert.deepEqual(tracker.issues.get(7).labels, ["factory:spec"], "the parent gets no state");
  assert.deepEqual(tracker.issues.get(21).labels, ["factory:building", "ready-for-agent"]);
  // A sub-issue added afterwards needs its own Human move.
  tracker.add(24, { labels: ["ready-for-agent"] });
  tracker.attached.push([7, 24]);
  sweepOnce(tracker);
  assert.deepEqual(tracker.issues.get(24).labels, ["ready-for-agent"]);
  assert.equal(lists(tracker).length, 1);
});

test("a sweep that stopped between two sub-issues queues neither twice and lists both", () => {
  const tracker = fakeTracker({ failQueueOf: 22 });
  markedSpec(tracker);
  const first = sweepOnce(tracker);
  assert.equal(first.results.find((r) => r.action.type === "enter-spec").status, "failed");
  assert.deepEqual(queuedOf(tracker), [20]);
  assert.deepEqual(lists(tracker), []);
  // The fake has no timeline, so give the queued label the event GitHub would hold.
  tracker.issues.get(20).timeline = [
    { kind: "labeled", label: "factory:queued", actor: BOT, at: "2026-12-02T09:50:00Z" },
  ];
  tracker.readWriters = () => [];
  const second = sweepOnce(tracker);
  const entry = second.actions.find((a) => a.type === "enter-spec");
  assert.deepEqual(entry.queue, [22]);
  assert.deepEqual(lists(tracker), [{ children: [20, 22] }]);
});

test("the parent of a sub-issue the engine queued is read when its spec mark is gone", () => {
  const tracker = fakeTracker();
  markedSpec(tracker);
  sweepOnce(tracker);
  tracker.issues.get(7).labels = [];
  Object.assign(tracker.issues.get(22), {
    labels: ["factory:queued", "ready-for-agent"],
    comments: [],
    timeline: [
      { kind: "labeled", label: "factory:queued", actor: BOT, at: "2026-12-02T09:50:00Z" },
    ],
  });
  tracker.readWriters = () => [];
  const { actions } = sweepOnce(tracker);
  assert.equal(
    actions.some((a) => a.type === "revert-label" && a.issue === 22),
    false,
    "the parent's list is its evidence",
  );
});

test("a spec whose sub-issues cannot be read is not entered", () => {
  const tracker = fakeTracker();
  markedSpec(tracker);
  tracker.readSplitParent = () => {
    throw new Error("HTTP 502");
  };
  const logs = [];
  sweepOnce(tracker, logs);
  assert.deepEqual(queuedOf(tracker), []);
  assert.ok(logs.some((l) => /not entered this sweep/.test(l)));
});

test("an entered spec closes once its sub-issues are closed and merged, and only once", () => {
  const tracker = fakeTracker();
  markedSpec(tracker);
  sweepOnce(tracker);
  assert.deepEqual(tracker.closed, [], "its sub-issues are still open");
  for (const n of [20, 21, 22]) {
    Object.assign(tracker.issues.get(n), { labels: ["factory:merged"], closed: true });
  }
  sweepOnce(tracker);
  // One was closed before the spec was entered, with no state: it needs no merge.
  assert.equal(tracker.closed.length, 1);
  const [number, comment] = tracker.closed[0];
  assert.equal(number, 7);
  assert.match(comment, /^<!-- factory:note v=1 reason=split-done -->\n/);
  assert.match(comment, /\(merged: #20, #21, #22\)/);
  sweepOnce(tracker);
  assert.equal(tracker.closed.length, 1);
});

test("a split parent marked as a spec counts its split's list as the entry, then closes by its sub-issues", () => {
  const tracker = fakeTracker();
  parentPlanning(tracker);
  sweepOnce(tracker);
  tracker.issues.get(7).labels = ["factory:spec"];
  for (const n of [10, 11, 12]) {
    Object.assign(tracker.issues.get(n), { labels: ["factory:merged"], closed: true });
  }
  sweepOnce(tracker);
  // No second list: the split's own list is the entry, and nothing is queued again.
  assert.deepEqual(lists(tracker), []);
  assert.deepEqual(
    tracker.closed.map(([n]) => n),
    [7],
  );
});

test("a sub-issue closed without a merge is said on the spec once, however often it is swept", () => {
  const tracker = fakeTracker();
  markedSpec(tracker);
  sweepOnce(tracker);
  for (const n of [20, 21]) {
    Object.assign(tracker.issues.get(n), { labels: ["factory:merged"], closed: true });
  }
  // Withdrawn, then closed: only the spec's list shows it carried a state.
  Object.assign(tracker.issues.get(22), { labels: [], closed: true });
  sweepOnce(tracker);
  sweepOnce(tracker);
  const notes = tracker.issues
    .get(7)
    .comments.filter((c) => c.body.includes("reason=spec-incomplete"));
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /Closed with no merge the Factory recorded: #22\./);
  assert.deepEqual(tracker.closed, []);
});

test("a parent's sub-issue says whether it ever carried a Factory state", () => {
  const labeled = (name) => ({ nodes: [{ label: { name } }] });
  const node = (number, timelineItems) => ({
    number,
    state: "CLOSED",
    labels: { nodes: [] },
    timelineItems,
  });
  let query;
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => {
      query = args.join(" ");
      return ok({
        data: {
          repository: {
            issue: {
              number: 7,
              state: "OPEN",
              comments: { nodes: [] },
              subIssues: {
                nodes: [node(11, labeled("factory:queued")), node(12, labeled("factory:spec"))],
              },
            },
          },
        },
      });
    },
  });
  assert.deepEqual(tracker.readSplitParent(7).children, [
    { number: 11, state: "CLOSED", labels: [], merged: false, carriedState: true },
    { number: 12, state: "CLOSED", labels: [], merged: false },
  ]);
  assert.match(query, /timelineItems\(last: 100, itemTypes: \[LABELED_EVENT\]\)/);
});

test("a busy parent's comments are read whole, oldest first, each with its editor", () => {
  const page = (id, hasPreviousPage) => ({
    pageInfo: { hasPreviousPage, startCursor: `c${id}` },
    nodes: [
      { databaseId: id, author: { login: BOT }, editor: { login: "mallory" }, body: `${id}` },
    ],
  });
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => {
      calls.push(args);
      const comments =
        calls.length === 1 ? page(3, true) : page(calls.length === 2 ? 2 : 1, calls.length === 2);
      return ok({ data: { repository: { issue: { number: 7, state: "OPEN", comments } } } });
    },
  });
  const { comments } = tracker.readSplitParent(7);
  assert.deepEqual(
    comments.map((c) => [c.id, c.editor]),
    [
      [1, "mallory"],
      [2, "mallory"],
      [3, "mallory"],
    ],
  );
  assert.ok(calls[1].includes("before=c3") && calls[2].includes("before=c2"));
});

test("a sub-issue is queued by adding its label alone", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => (calls.push(args), ok({})),
  });
  tracker.revertLabels(20, { add: ["factory:queued"], remove: [] });
  assert.deepEqual(calls, [
    ["api", "repos/o/r/issues/20/labels", "-X", "POST", "-f", "labels[]=factory:queued"],
  ]);
});

test("a list older than the comments the sweep reads still says the spec was entered", () => {
  const tracker = fakeTracker();
  markedSpec(tracker);
  sweepOnce(tracker);
  // A sub-issue withdrawn since, on a parent so busy that the read no longer holds the list.
  tracker.issues.get(20).labels = ["ready-for-agent"];
  const all = tracker.issues.get(7).comments;
  const read = tracker.readState;
  tracker.readState = () => {
    const state = read();
    Object.assign(
      state.issues.find((i) => i.number === 7),
      { comments: [], commentsTruncated: true },
    );
    return state;
  };
  tracker.readComments = (n) => (n === 7 ? all : []);
  sweepOnce(tracker);
  assert.deepEqual(tracker.issues.get(20).labels, ["ready-for-agent"]);
  assert.equal(lists(tracker).length, 1);
});
