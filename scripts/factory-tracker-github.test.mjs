// The tracker adapter's `github` mapping over a fake `gh`: one GraphQL read per
// sweep (plus head statuses), the named operations' writes, and the Workflow
// engine's dispatch. Nothing here reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { createWorkflowEngine } from "../cli/src/factory/engine/workflow-engine.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { OPERATIONS, OPERATION_NAMES } from "../cli/src/factory/tracker/operations.mjs";
import { STATES } from "../cli/src/factory/sweep/states.mjs";
import {
  buildReadQuery,
  createGithubTracker,
  parseReadResponse,
} from "../cli/src/factory/tracker/github.mjs";
import { openRecurrenceIssue } from "../cli/src/factory/tracker/recurrence.mjs";

const ok = (stdout = "") => ({
  status: 0,
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
  stderr: "",
});
const NOW = Date.parse("2026-12-02T10:00:00Z");

// A fake `gh` that answers the endpoints a sweep uses, from an in-memory repo.
function fakeGh(repoState) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (args[1] === "graphql") {
      const nodes = (label) =>
        repoState.issues.filter((i) => i.labels.includes(label)).map(graphqlNode);
      const repository = {};
      STATES.forEach(
        (s, i) =>
          (repository[`s${i}`] = {
            pageInfo: { hasNextPage: false },
            nodes: nodes(`factory:${s}`),
          }),
      );
      return ok({ data: { repository } });
    }
    let m;
    if ((m = /^api repos\/[^/]+\/[^/]+$/.exec(joined) || /--jq \.default_branch/.exec(joined)))
      return ok("main\n");
    if ((m = /issues\/(\d+)\/comments --paginate/.exec(joined))) {
      return ok([
        repoState.issues.find((i) => i.number === Number(m[1])).comments.map(restComment),
      ]);
    }
    if ((m = /issues\/(\d+)\/comments -X POST/.exec(joined))) {
      const issue = repoState.issues.find((i) => i.number === Number(m[1]));
      const id = 5000 + calls.length;
      issue.comments.push({
        id,
        author: "github-actions",
        body: args[args.indexOf("-f") + 1].replace(/^body=/, ""),
      });
      return ok({ id });
    }
    if ((m = /issues\/(\d+)\/labels -X POST/.exec(joined))) {
      repoState.issues
        .find((i) => i.number === Number(m[1]))
        .labels.push(args.at(-1).replace("labels[]=", ""));
      return ok([]);
    }
    if ((m = /issues\/(\d+)\/labels\/(.+) -X DELETE/.exec(joined))) {
      const issue = repoState.issues.find((i) => i.number === Number(m[1]));
      issue.labels = issue.labels.filter((l) => l !== decodeURIComponent(m[2]));
      return ok([]);
    }
    if ((m = /^api repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)( -X PATCH)?/.exec(joined))) {
      const comment = repoState.issues
        .flatMap((i) => i.comments)
        .find((c) => c.id === Number(m[1]));
      if (m[2]) comment.body = args.at(-1).replace(/^body=/, "");
      return ok({ id: comment.id, body: comment.body });
    }
    if ((m = /repos\/[^/]+\/[^/]+\/contents\/(.+)\?ref=/.exec(joined))) {
      if (m[1] === ".github/factory/config.json" && repoState.config !== undefined) {
        return ok(repoState.config);
      }
      return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
    }
    if ((m = /collaborators\/([^/]+)\/permission/.exec(joined))) {
      const permission = repoState.permissions?.[m[1]];
      return permission
        ? ok(`${permission}\n`)
        : { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
    }
    if (/actions\/workflows\/.+\/dispatches/.test(joined)) {
      repoState.dispatches.push(args);
      return ok();
    }
    return { status: 1, stdout: "", stderr: `unexpected gh call: ${joined}` };
  };
  return { gh, calls };
}
const graphqlNode = (i) => ({
  number: i.number,
  title: "t",
  body: i.body ?? "",
  labels: { nodes: i.labels.map((name) => ({ name })) },
  comments: {
    nodes: i.comments.map((c) => ({
      databaseId: c.id,
      author: { login: c.author },
      body: c.body,
      createdAt: "2026-12-02T09:00:00Z",
    })),
  },
  closedByPullRequestsReferences: { nodes: [] },
});
const restComment = (c) => ({
  id: c.id,
  user: { login: c.author },
  body: c.body,
  created_at: "2026-12-02T09:00:00Z",
});

test("one sweep makes exactly one GraphQL read, then dispatches the plan Caller", () => {
  const repoState = {
    dispatches: [],
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"], comments: [] }],
  };
  const { gh, calls } = fakeGh(repoState);
  const lines = [];
  const code = runFromEnvironment({
    gh,
    // The dispatcher passes the owner's Daily cap variable in, empty when it is not set.
    env: {
      GITHUB_REPOSITORY: "o/r",
      AGENT_KIT_FACTORY_ENABLED: "true",
      AGENT_KIT_FACTORY_DAILY_TOKENS: "",
      GITHUB_RUN_ID: "42",
    },
    clock: () => NOW,
    nonce: () => "nonce7",
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  assert.equal(code, 0, lines.join("\n"));
  assert.equal(calls.filter((a) => a[1] === "graphql").length, 1);
  assert.deepEqual(repoState.issues[0].labels.sort(), ["factory:planning", "ready-for-agent"]);
  assert.equal(repoState.dispatches.length, 1);
  const dispatch = repoState.dispatches[0];
  assert.ok(dispatch.includes("repos/o/r/actions/workflows/factory-plan.yml/dispatches"));
  for (const field of [
    "ref=main",
    "inputs[issue]=7",
    "inputs[attempt]=1",
    "inputs[claim]=nonce7",
  ]) {
    assert.ok(dispatch.includes(field), field);
  }
  assert.match(
    repoState.issues[0].comments[0].body,
    /^<!-- factory:claim v=1 engine=workflow claim=nonce7 stage=plan attempt=1 run=42 expires=2026-12-02T10:45:00Z -->/,
  );
});

test("with the Kill switch off no gh call is made at all", () => {
  const { gh, calls } = fakeGh({ dispatches: [], issues: [] });
  const code = runFromEnvironment({
    gh,
    env: { GITHUB_REPOSITORY: "o/r", AGENT_KIT_FACTORY_ENABLED: "yes" },
    clock: () => NOW,
    out: () => {},
    err: () => {},
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, []);
});

test("a sweep with no repository is refused with exit 2", () => {
  const errs = [];
  const code = runFromEnvironment({
    gh: () => ok(),
    env: {},
    out: () => {},
    err: (l) => errs.push(l),
  });
  assert.equal(code, 2);
  assert.match(errs[0], /no repository/);
});

test("the read is one query with a field per state and one for marked specs, and it reads comments, labels and linked pull requests", () => {
  const query = buildReadQuery();
  assert.equal((query.match(/issues\(first/g) ?? []).length, STATES.length + 1);
  for (const label of ["factory:queued", "factory:needs-decision", "factory:ready-to-merge"])
    assert.ok(query.includes(label));
  for (const field of [
    "labels(first",
    "comments(last",
    "closedByPullRequestsReferences",
    "headRefOid",
  ])
    assert.ok(query.includes(field));
  assert.equal((query.match(/^query/gm) ?? []).length, 1);
});

test("an issue that carries two state labels is returned once, with both", () => {
  const node = {
    number: 3,
    title: "t",
    labels: { nodes: [{ name: "factory:queued" }, { name: "factory:building" }] },
    comments: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [] },
  };
  const empty = { pageInfo: { hasNextPage: false }, nodes: [] };
  const repository = Object.fromEntries(
    Array.from({ length: STATES.length }, (_, i) => [`s${i}`, empty]),
  );
  repository.s0 = { ...empty, nodes: [node] };
  repository.s3 = { pageInfo: { hasNextPage: true }, nodes: [node] };
  const read = parseReadResponse({ data: { repository } });
  assert.equal(read.issues.length, 1);
  assert.deepEqual(read.issues[0].labels, ["factory:queued", "factory:building"]);
  assert.deepEqual(read.truncated, ["factory:building"]);
});

test("a GraphQL response without a repository is an error, not an empty read", () => {
  assert.throws(() => parseReadResponse({ errors: [{ message: "boom" }] }), /no repository/);
});

test("head statuses are read once per distinct head", () => {
  const calls = [];
  const sha = "a".repeat(40);
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => (
      calls.push(args),
      ok([
        [
          {
            id: 41,
            context: "factory/review",
            state: "success",
            description: "passed",
            target_url: "https://github.com/o/r/actions/runs/1#n7a1",
            creator: { login: "github-actions[bot]" },
            created_at: "2026-12-02T09:45:00Z",
          },
        ],
      ])
    ),
  });
  const out = tracker.readHeadStatuses([sha, sha]);
  assert.equal(calls.length, 1);
  assert.deepEqual(out[sha], [
    {
      id: 41,
      context: "factory/review",
      state: "success",
      description: "passed",
      targetUrl: "https://github.com/o/r/actions/runs/1#n7a1",
      creator: "github-actions[bot]",
      createdAt: "2026-12-02T09:45:00Z",
    },
  ]);
  assert.match(calls[0].join(" "), /commits\/a{40}\/statuses\?per_page=100/);
  assert.throws(() => tracker.readHeadStatuses(["main; rm -rf"]), /not a commit sha/);
});

test("the adapter names every operation, with a github mapping, and marks what is not built", () => {
  assert.deepEqual(OPERATION_NAMES, [
    "read-state",
    "read-head-statuses",
    "set-state",
    "claim",
    "read-claim",
    "release",
    "comment",
    "read-issue",
    "read-comments",
    "post-comment",
    "edit-comment",
    "read-file",
    "read-writers",
    "read-pull",
    "read-compare",
    "read-required-contexts",
    "read-checks",
    "read-failed-checks",
    "update-branch",
    "write-stage-check",
    "revert-label",
    "remove-label",
    "read-issue-comments",
    "read-control",
    "add-assignee",
    "create-sub-issue",
    "add-blocked-by",
    "read-split-parent",
    "close-pull",
    "close-issue",
  ]);
  for (const name of OPERATION_NAMES)
    assert.ok(OPERATIONS[name].github && OPERATIONS[name].does, name);
  for (const name of OPERATION_NAMES) assert.equal(OPERATIONS[name].implemented, true, name);
});

test("a repository that is not owner/name is refused, and a failing gh call names itself", () => {
  assert.throws(() => createGithubTracker({ repo: "o/r/x", gh: () => ok() }), /owner\/name/);
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: () => ({ status: 1, stdout: "", stderr: "HTTP 403" }),
  });
  assert.throws(() => tracker.comment(1, "x"), /HTTP 403/);
});

test("the Workflow engine dispatches a Stage's Caller and refuses a Stage name that is not plain", () => {
  const calls = [];
  const engine = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: (a) => (calls.push(a), ok()),
  });
  assert.equal(engine.name, "workflow");
  assert.equal(engine.identity, "github-actions[bot]");
  engine.startStage({ issue: 5, stage: "plan", attempt: 2, claim: "abc" });
  assert.ok(calls[0].includes("repos/o/r/actions/workflows/factory-plan.yml/dispatches"));
  assert.throws(
    () => engine.startStage({ issue: 5, stage: "../x", attempt: 1, claim: "a" }),
    /not a Stage name/,
  );
});

test("the Workflow engine dispatches the merge Caller with the pull request, the exact head and the method", () => {
  const calls = [];
  const engine = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: (a) => (calls.push(a), ok()),
  });
  const head = "a".repeat(40);
  engine.startMerge({ issue: 7, pull: 9, head, method: "squash" });
  assert.deepEqual(calls[0], [
    "api",
    "-X",
    "POST",
    "repos/o/r/actions/workflows/factory-merge.yml/dispatches",
    "-f",
    "ref=main",
    "-f",
    "inputs[issue]=7",
    "-f",
    "inputs[pull]=9",
    "-f",
    `inputs[head]=${head}`,
    "-f",
    "inputs[method]=squash",
  ]);
  for (const bad of [
    { head: "abc", method: "squash" },
    { head, method: "ff-only" },
    { head: `${head};x`, method: "merge" },
  ]) {
    assert.throws(() => engine.startMerge({ issue: 7, pull: 9, ...bad }), /not a/);
  }
  const refused = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: () => ({ status: 1, stdout: "", stderr: "HTTP 404" }),
  });
  assert.throws(
    () => refused.startMerge({ issue: 7, pull: 9, head, method: "squash" }),
    /dispatching factory-merge\.yml failed/,
  );
});

test("the Workflow engine cancels a Stage run by the nonce at the end of its run-name, and only that one", () => {
  const calls = [];
  const runs = {
    queued: [{ id: 11, display_title: "factory-build #5 attempt 1 claim=zzz" }],
    in_progress: [
      { id: 21, display_title: "factory-build #5 attempt 2 claim=abc" },
      { id: 22, display_title: "factory-build #5 attempt 2 claim=abcd" },
      { id: 23, display_title: "claim=abc is in the middle of a title" },
    ],
  };
  const engine = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: (a) => {
      calls.push(a);
      const status = /status=(\w+)/.exec(a[1] ?? "")?.[1];
      return ok(JSON.stringify({ workflow_runs: runs[status] ?? [] }));
    },
  });
  const cancelled = engine.cancelStage({ stage: "build", claim: "abc" });
  assert.deepEqual(cancelled, [21]);
  assert.ok(
    calls.some((a) =>
      a[1].startsWith("repos/o/r/actions/workflows/factory-build.yml/runs?status=queued"),
    ),
  );
  assert.ok(
    calls.some((a) =>
      a[1].startsWith("repos/o/r/actions/workflows/factory-build.yml/runs?status=in_progress"),
    ),
  );
  const posts = calls.filter((a) => a.includes("-X"));
  assert.deepEqual(posts, [["api", "repos/o/r/actions/runs/21/cancel", "-X", "POST"]]);
});

test("cancelling finds no run when none carries the nonce, treats a run that already ended as done, and refuses a bad name or nonce", () => {
  const none = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: () => ok(JSON.stringify({ workflow_runs: [] })),
  });
  assert.deepEqual(none.cancelStage({ stage: "plan", claim: "abc" }), []);
  const ended = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: (a) =>
      a.includes("-X")
        ? {
            status: 1,
            stdout: "",
            stderr: "HTTP 409: Cannot cancel a workflow run that is completed",
          }
        : ok(JSON.stringify({ workflow_runs: [{ id: 5, display_title: "x claim=abc" }] })),
  });
  assert.deepEqual(ended.cancelStage({ stage: "plan", claim: "abc" }), []);
  const broken = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: () => ({ status: 1, stdout: "", stderr: "HTTP 500" }),
  });
  assert.throws(() => broken.cancelStage({ stage: "plan", claim: "abc" }), /HTTP 500/);
  assert.throws(() => none.cancelStage({ stage: "../x", claim: "abc" }), /not a Stage name/);
  assert.throws(() => none.cancelStage({ stage: "plan", claim: "a b" }), /not a plain nonce/);
});

test("a marked issue's read carries its label events, for telling a Spec plan from a task", () => {
  const gh = (args) =>
    args.join(" ").includes("/events")
      ? ok([
          [
            {
              event: "labeled",
              label: { name: "factory:spec" },
              created_at: "2026-12-01T00:00:00Z",
            },
            {
              event: "unlabeled",
              label: { name: "factory:queued" },
              created_at: "2026-12-02T00:00:00Z",
            },
            { event: "assigned", created_at: "2026-12-02T00:00:00Z" },
          ],
        ])
      : ok({ body: "B", labels: [{ name: "factory:spec" }], sub_issues_summary: { total: 0 } });
  const read = createGithubTracker({ gh, repo: "o/r" }).readIssue(7);
  assert.deepEqual(read.timeline, [
    { kind: "labeled", label: "factory:spec", at: "2026-12-01T00:00:00Z" },
    { kind: "unlabeled", label: "factory:queued", at: "2026-12-02T00:00:00Z" },
  ]);
});

test("the plan Stage's operations read the issue, post and edit with the body on stdin, and read a base-branch file", () => {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    const joined = args.join(" ");
    if (joined.includes("/contents/")) {
      return joined.includes("missing.json")
        ? { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
        : joined.includes("broken.json")
          ? { status: 1, stdout: "", stderr: "HTTP 500" }
          : ok("raw text");
    }
    if (args.includes("POST"))
      return ok({ id: 77, html_url: "https://github.com/o/r/issues/7#issuecomment-77" });
    if (args.includes("PATCH")) return ok({});
    return ok({
      body: "B",
      labels: [{ name: "security" }, "plain"],
      sub_issues_summary: { total: 2 },
      parent_issue_url: "https://api.github.com/repos/o/r/issues/1",
    });
  };
  const tracker = createGithubTracker({ gh, repo: "o/r" });
  assert.deepEqual(tracker.readIssue(7), {
    body: "B",
    labels: ["security", "plain"],
    subIssueCount: 2,
    hasParent: true,
  });
  const big = "é".repeat(60_000);
  assert.deepEqual(tracker.postComment(7, big), {
    id: 77,
    url: "https://github.com/o/r/issues/7#issuecomment-77",
  });
  const post = calls.find((c) => c.args.includes("POST"));
  assert.deepEqual(post.args, ["api", "-X", "POST", "repos/o/r/issues/7/comments", "--input", "-"]);
  assert.equal(JSON.parse(post.input).body, big, "the body travels on stdin, never in an argument");
  tracker.editComment(5, "new");
  const patch = calls.find((c) => c.args.includes("PATCH"));
  assert.equal(
    patch.args.find((a) => a.startsWith("repos/")),
    "repos/o/r/issues/comments/5",
  );
  assert.equal(JSON.parse(patch.input).body, "new");
  assert.equal(tracker.readFile("a/b.json", "main"), "raw text");
  assert.equal(tracker.readFile("missing.json", "main"), null);
  assert.throws(() => tracker.readFile("broken.json", "main"), /HTTP 500/);
  assert.ok(
    calls.some((c) => c.args.join(" ").includes("contents/a/b.json?ref=main")),
    "the ref is a query parameter",
  );
});

test("a linked pull request is read with its branch, head and the head's check state", () => {
  const empty = { pageInfo: { hasNextPage: false }, nodes: [] };
  const repository = Object.fromEntries(
    Array.from({ length: STATES.length }, (_, i) => [`s${i}`, empty]),
  );
  repository.s3 = {
    ...empty,
    nodes: [
      {
        number: 7,
        title: "t",
        labels: { nodes: [{ name: "factory:building" }] },
        comments: { nodes: [] },
        closedByPullRequestsReferences: {
          nodes: [
            {
              number: 9,
              state: "OPEN",
              isCrossRepository: false,
              headRefName: "factory/7/attempt-1",
              headRefOid: "a".repeat(40),
              url: "https://github.com/o/r/pull/9",
              commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
            },
            {
              number: 10,
              state: "OPEN",
              headRefName: "factory/7/attempt-2",
              headRefOid: "b".repeat(40),
              commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
            },
          ],
        },
      },
    ],
  };
  const { issues } = parseReadResponse({ data: { repository } });
  assert.deepEqual(issues[0].pulls, [
    {
      number: 9,
      state: "OPEN",
      branch: "factory/7/attempt-1",
      head: "a".repeat(40),
      fork: false,
      ci: "SUCCESS",
      // Not asked of this fixture, so not yet known.
      mergeable: null,
      // Its address, for the link to its checks in a `ci-failed` note (#707); none when unread.
      url: "https://github.com/o/r/pull/9",
    },
    // A pull request whose repository is not read counts as a fork: it is never closed.
    {
      number: 10,
      state: "OPEN",
      branch: "factory/7/attempt-2",
      head: "b".repeat(40),
      fork: true,
      ci: null,
      // Not asked of this fixture, so not yet known.
      mergeable: null,
    },
  ]);
});

test("the read asks for each pull request's branch and its head commit's rollup state", () => {
  const query = buildReadQuery();
  for (const field of ["headRefName", "statusCheckRollup", "isCrossRepository", " url "])
    assert.ok(query.includes(field));
});

const PLAN_HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "The page exists", check: "manual", how: "Open it." }],
};
const planningIssue = (header) => ({
  number: 7,
  body: "## Acceptance criteria\n\n- [ ] The page exists\n",
  labels: ["factory:planning"],
  comments: [
    {
      id: 1,
      author: "github-actions",
      body: "<!-- factory:claim v=1 engine=workflow claim=c7 stage=plan attempt=1 run=9 expires=2026-12-02T10:30:00Z -->",
    },
    {
      id: 2,
      author: "github-actions",
      body: renderPlanComment({ n: 1, claim: "c7", header, prose: "## Agent plan\n\nDo it." }),
    },
  ],
});
const sweepOnce = (repoState) => {
  const { gh, calls } = fakeGh(repoState);
  const lines = [];
  const code = runFromEnvironment({
    gh,
    env: { GITHUB_REPOSITORY: "o/r", AGENT_KIT_FACTORY_ENABLED: "true", GITHUB_RUN_ID: "42" },
    identity: "github-actions",
    clock: () => NOW,
    nonce: () => "nonce7",
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  return { code, calls, lines };
};

test("plan_approval comes from the config on the default branch, and low holds a low plan", () => {
  const repoState = {
    dispatches: [],
    config: JSON.stringify({ plan_approval: "low" }),
    issues: [planningIssue(PLAN_HEADER)],
  };
  const { code, lines } = sweepOnce(repoState);
  assert.equal(code, 0, lines.join("\n"));
  const issue = repoState.issues[0];
  assert.deepEqual(issue.labels, ["factory:needs-decision"]);
  const request = issue.comments.find((c) => c.body.startsWith("<!-- factory:decision-request"));
  assert.match(request.body, /### Q1: Build this plan\?/);
});

test("with no config file the default holds only high plans", () => {
  const repoState = { dispatches: [], issues: [planningIssue(PLAN_HEADER)] };
  const { code, lines } = sweepOnce(repoState);
  assert.equal(code, 0, lines.join("\n"));
  assert.deepEqual(repoState.issues[0].labels, ["factory:planned"]);
});

test("a config that cannot be read holds every plan, and the sweep says so", () => {
  const repoState = {
    dispatches: [],
    config: '{"plan_approval":"sometimes"}',
    issues: [planningIssue(PLAN_HEADER)],
  };
  const { lines } = sweepOnce(repoState);
  assert.deepEqual(repoState.issues[0].labels, ["factory:needs-decision"]);
  assert.ok(
    lines.some((l) => /plan_approval is "sometimes"/.test(l)),
    lines.join("\n"),
  );
});

test("a re-queued task is judged on the replies of people the repository says have write access", () => {
  const first = planningIssue(PLAN_HEADER);
  const repoState = {
    dispatches: [],
    config: JSON.stringify({ plan_approval: "low" }),
    permissions: { maintainer: "write", reader: "read" },
    issues: [first],
  };
  assert.equal(sweepOnce(repoState).code, 0);
  const issue = repoState.issues[0];
  // the person answers, and swaps needs-decision for queued; a reader also replies
  issue.comments.push({ id: 100, author: "reader", body: "A1: no" });
  issue.comments.push({ id: 101, author: "maintainer", body: "A1: yes" });
  issue.labels = ["factory:queued", "ready-for-agent"];
  const { code, lines } = sweepOnce(repoState);
  assert.equal(code, 0, lines.join("\n"));
  assert.deepEqual(issue.labels.sort(), ["factory:planned", "ready-for-agent"]);
});

test("a re-queue with only a stranger's answer goes back to needs-decision, naming the answer", () => {
  const repoState = {
    dispatches: [],
    config: JSON.stringify({ plan_approval: "low" }),
    permissions: { maintainer: "write" },
    issues: [planningIssue(PLAN_HEADER)],
  };
  assert.equal(sweepOnce(repoState).code, 0);
  const issue = repoState.issues[0];
  issue.comments.push({ id: 100, author: "stranger", body: "A1: yes" });
  issue.labels = ["factory:queued", "ready-for-agent"];
  assert.equal(sweepOnce(repoState).code, 0);
  assert.deepEqual(issue.labels.sort(), ["factory:needs-decision", "ready-for-agent"]);
  assert.match(issue.comments.at(-1).body, /A1 is empty/);
});

test("readWriters counts admin and write, not read or an unknown login, and a flaky read throws", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const login = /collaborators\/([^/]+)\//.exec(args.join(" "))[1];
    if (login === "boom") return { status: 1, stdout: "", stderr: "HTTP 502 Bad Gateway" };
    const permission = { a: "admin", w: "write", r: "read", n: "none" }[login];
    return permission
      ? ok(`${permission}\n`)
      : { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  };
  const tracker = createGithubTracker({ repo: "o/r", gh });
  assert.deepEqual(tracker.readWriters(["a", "w", "r", "n", "ghost", "w"]), ["a", "w"]);
  assert.equal(calls.length, 5, "one call per distinct login");
  assert.throws(() => tracker.readWriters(["boom"]), /collaborators failed/);
  assert.deepEqual(
    tracker.readWriters(["not a login!"]),
    [],
    "a malformed login is never sent to gh",
  );
});

test("the read carries each issue's body", () => {
  const data = {
    data: {
      repository: Object.fromEntries(
        STATES.map((_, i) => i).map((i) => [
          `s${i}`,
          {
            pageInfo: { hasNextPage: false },
            nodes:
              i === 0
                ? [
                    graphqlNode({
                      number: 3,
                      body: "Make it.",
                      labels: ["factory:queued"],
                      comments: [],
                    }),
                  ]
                : [],
          },
        ]),
      ),
    },
  };
  assert.equal(parseReadResponse(data).issues[0].body, "Make it.");
});

test("a superseded pull request is closed first, then one comment is posted on it, the branch untouched (#685)", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => (calls.push(args), ok({ id: 1 })),
  });
  tracker.closePull(8, "replaced");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].join(" ").includes("repos/o/r/pulls/8") && calls[0].includes("state=closed"));
  assert.match(calls[1].join(" "), /issues\/8\/comments/);
  assert.ok(
    !calls.flat().some((a) => /git\/refs|branches/.test(String(a))),
    "no branch is deleted",
  );
});

test("a comment that fails after the close opens the pull request again and raises the error, so the next sweep retries (#685)", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => {
      calls.push(args);
      return args.join(" ").includes("/comments")
        ? { status: 1, stdout: "", stderr: "HTTP 500" }
        : ok({});
    },
  });
  assert.throws(() => tracker.closePull(8, "replaced"), /HTTP 500/);
  assert.ok(calls[0].includes("state=closed"));
  assert.ok(calls.at(-1).includes("state=open") && calls.at(-1).join(" ").includes("pulls/8"));
});

test("a close that fails posts no comment (#685)", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => (calls.push(args), { status: 1, stdout: "", stderr: "HTTP 500" }),
  });
  assert.throws(() => tracker.closePull(8, "replaced"), /HTTP 500/);
  assert.equal(calls.length, 1);
});

// A tracker over a gh that fails the comment POST, with the comment read answered as `reread`.
const closeWithFailedComment = (reread) => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => {
      calls.push(args);
      const line = args.join(" ");
      if (line.includes("-X POST") && line.includes("/comments"))
        return { status: 1, stdout: "", stderr: "HTTP 502" };
      if (line.includes("/comments")) return reread();
      return ok({});
    },
  });
  return { calls, tracker };
};
const reopened = (calls) => calls.some((a) => a.includes("state=open"));

test("a comment POST that errors after the comment landed leaves the pull request closed (#685)", () => {
  const { calls, tracker } = closeWithFailedComment(() =>
    ok([[{ id: 1, user: { login: "bot" }, body: "replaced" }]]),
  );
  tracker.closePull(8, "replaced");
  assert.ok(!reopened(calls));
});

test("a comment POST that errors with no comment on the re-read reopens the pull request (#685)", () => {
  const { calls, tracker } = closeWithFailedComment(() => ok([[]]));
  assert.throws(() => tracker.closePull(8, "replaced"), /HTTP 502/);
  assert.ok(reopened(calls));
});

test("a re-read that fails reopens the pull request (#685)", () => {
  const { calls, tracker } = closeWithFailedComment(() => ({
    status: 1,
    stdout: "",
    stderr: "HTTP 500",
  }));
  assert.throws(() => tracker.closePull(8, "replaced"), /HTTP 502/);
  assert.ok(reopened(calls));
});

test("the read carries each pull request's mergeability and base tip: true, false, or null while GitHub works it out (#827)", () => {
  assert.match(
    buildReadQuery(),
    /closedByPullRequestsReferences[^\n]* mergeable baseRef \{ target \{ oid \} \}/,
  );
  const pull = (number, mergeable) => ({
    number,
    state: "OPEN",
    isCrossRepository: false,
    headRefName: "factory/7/attempt-1",
    headRefOid: "a".repeat(40),
    ...(mergeable ? { mergeable } : {}),
    baseRef: { target: { oid: "b".repeat(40) } },
  });
  const repository = {};
  for (let i = 0; i < STATES.length; i += 1) repository[`s${i}`] = { pageInfo: {}, nodes: [] };
  repository.s0.nodes = [
    {
      number: 7,
      closedByPullRequestsReferences: {
        nodes: [
          pull(1, "MERGEABLE"),
          pull(2, "CONFLICTING"),
          pull(3, "UNKNOWN"),
          pull(4),
          { ...pull(5, "CONFLICTING"), baseRef: null },
        ],
      },
    },
  ];
  const [issue] = parseReadResponse({ data: { repository } }).issues;
  assert.deepEqual(
    issue.pulls.map((p) => [p.mergeable, p.baseTip]),
    [
      [true, "b".repeat(40)],
      [false, "b".repeat(40)],
      [null, "b".repeat(40)],
      [null, "b".repeat(40)],
      [false, undefined],
    ],
  );
});

test("moving a state label adds the new one and removes the old; with no old one (a Spec plan's first state) it only adds", () => {
  const calls = [];
  const tracker = createGithubTracker({
    repo: "o/r",
    gh: (args) => {
      calls.push(args.join(" "));
      return ok({});
    },
  });
  tracker.setState(7, "queued", "planning");
  assert.deepEqual(calls, [
    "api repos/o/r/issues/7/labels -X POST -f labels[]=factory:planning",
    "api repos/o/r/issues/7/labels/factory%3Aqueued -X DELETE",
  ]);
  calls.length = 0;
  tracker.setState(7, null, "planning");
  assert.deepEqual(calls, ["api repos/o/r/issues/7/labels -X POST -f labels[]=factory:planning"]);
});

test("openRecurrenceIssue finds an open issue by its marker and otherwise opens exactly one", () => {
  const MARKER = "<!-- ci-recovery:recurrence sig=v1-abc -->";
  const run = (open) => {
    const calls = [];
    const gh = (args, input) => {
      calls.push({ args: args.join(" "), input });
      return args.includes("--slurp") ? ok([open]) : ok({ number: 90 });
    };
    return {
      calls,
      result: openRecurrenceIssue(
        { gh, repo: "o/r" },
        { marker: MARKER, title: "T", body: `${MARKER}\nB`, labels: ["ci"] },
      ),
    };
  };
  const found = run([
    { number: 5, body: "unrelated" },
    { number: 6, body: `x ${MARKER}`, pull_request: {} },
    { number: 7, body: `x ${MARKER}` },
  ]);
  assert.deepEqual(found.result, { number: 7, created: false });
  assert.equal(found.calls.length, 1);
  const fresh = run([{ number: 5, body: "unrelated" }]);
  assert.deepEqual(fresh.result, { number: 90, created: true });
  assert.deepEqual(JSON.parse(fresh.calls[1].input), {
    title: "T",
    body: `${MARKER}\nB`,
    labels: ["ci"],
  });
  assert.throws(
    () => openRecurrenceIssue({ gh: () => ok(), repo: "o/r/x" }, { marker: MARKER }),
    /owner\/name/,
  );
  assert.throws(
    () =>
      openRecurrenceIssue(
        { gh: () => ({ status: 1, stdout: "", stderr: "HTTP 500" }), repo: "o/r" },
        { marker: MARKER },
      ),
    /failed: HTTP 500/,
  );
});

test("the recurrence issue is not an operation the sweep's bundle knows", () => {
  assert.ok(!OPERATION_NAMES.includes("open-recurrence-issue"));
});

test("repository() gives the default branch and the numeric id from one read, and no id it cannot use", () => {
  const answer = (stdout, status = 0) => {
    const calls = [];
    const tracker = createGithubTracker({
      gh: (args) => (calls.push(args), { status, stdout, stderr: "HTTP 500" }),
      repo: "o/r",
    });
    return { tracker, calls };
  };
  const { tracker, calls } = answer(JSON.stringify({ default_branch: "trunk", id: 1234 }));
  assert.deepEqual(tracker.repository(), { defaultBranch: "trunk", id: 1234 });
  assert.deepEqual(calls, [["api", "repos/o/r", "--jq", "{default_branch, id}"]]);
  for (const id of [0, -1, 1.5, 2 ** 53, "1234", null, undefined, true]) {
    const { tracker: t } = answer(JSON.stringify({ default_branch: "main", id }));
    assert.deepEqual(t.repository(), { defaultBranch: "main", id: null }, String(id));
  }
  for (const branch of [null, 7, undefined]) {
    const { tracker: t } = answer(JSON.stringify({ default_branch: branch, id: 9 }));
    assert.deepEqual(t.repository(), { defaultBranch: "", id: 9 }, String(branch));
  }
  assert.throws(() => answer("", 1).tracker.repository(), /gh api repos\/o\/r --jq failed/);
  // `defaultBranch()` keeps its own read and its string for every other caller.
  const old = answer("main\n");
  assert.equal(old.tracker.defaultBranch(), "main");
  assert.deepEqual(old.calls, [["api", "repos/o/r", "--jq", ".default_branch"]]);
});
