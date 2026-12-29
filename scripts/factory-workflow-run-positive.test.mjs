// The run reader, positive evidence: a genuine run of the security Stage is
// found, with the item and the result its jobs give, and nothing that only
// looks unusual holds it. Unit: over the GitHub stand-in, it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { readWorkflowRun } from "../cli/src/factory/security/workflow-run.mjs";
import { parseClaim, renderClaimComment } from "../cli/src/factory/sweep/markers.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";
import {
  after,
  AUDITS_BY,
  auditJob,
  BASE,
  CALLER,
  called,
  DISPATCHER,
  DISPATCHER_REUSABLE,
  DISPATCHER_RUN,
  ENDED,
  HEAD,
  input,
  iso,
  job,
  JOBS,
  NONCE,
  otherRun,
  reading,
  recordName,
  RUN,
  SOURCE,
  WORKFLOW_AT,
  world,
} from "./workflow-run-fixtures.mjs";

const ITEM = {
  kind: "platform",
  claim: NONCE,
  source: SOURCE,
  mode: "pr",
  head: HEAD,
  base: BASE,
  key: `workflow:${SOURCE}:${RUN}`,
  implementation: WORKFLOW_AT,
  attempt: 1,
  completed: true,
  at: ENDED,
};
const assertFound = ({ answer }, { result = "pass", ...item } = {}, label) => {
  assert.deepEqual(answer, { state: "found", item: { ...ITEM, ...item }, result }, label);
  assert.ok(Object.isFrozen(answer.item));
};

test("a genuine clean run is found, by these reads in this order and no other", () => {
  const read = reading();
  assertFound(read);
  assert.deepEqual(read.waits, []);
  const since = encodeURIComponent(`>=${world().dispatcher.created_at}`);
  const [tip, middle, older] = world().history;
  assert.deepEqual(read.paths, [
    `actions/runs/${DISPATCHER_RUN}`,
    `actions/runs/${DISPATCHER_RUN}/attempts/1`,
    "git/ref/heads/main",
    `compare/${older}...${tip}`,
    `actions/runs/${DISPATCHER_RUN}/attempts/1/jobs?per_page=100&page=1`,
    `actions/runs/${RUN}`,
    `compare/${middle}...${tip}`,
    `actions/workflows/factory-security.yml/runs?created=${since}&per_page=100&page=1`,
    `actions/runs/${RUN}/attempts/1/jobs?per_page=100&page=1`,
  ]);
});

test("the four jobs of the workflow are the ones the reader wants", () => {
  assert.deepEqual(JOBS, ["start", "audit", "publish", "result"]);
});

test("each job's end gives the item's `completed` and the result", () => {
  const ends = ["failure", "cancelled", "skipped", "timed_out", null, "a-new-word", "SUCCESS"];
  for (const name of JOBS) {
    for (const conclusion of ends) {
      const read = after((s) => {
        s.run.conclusion = "failure";
        auditJob(s, name).conclusion = conclusion;
      });
      const completed = name === "publish" || name === "result";
      assertFound(read, { result: "no-pass", completed }, `${name} ${conclusion}`);
    }
  }
});

test("a run that was cancelled, or ended in a word the reader does not know, is not completed", () => {
  for (const conclusion of ["cancelled", "a-new-word", ""]) {
    const read = after((s) => (s.run.conclusion = conclusion));
    assertFound(read, { result: "no-pass", completed: false }, conclusion);
  }
  // The Caller's own jobs do not count, and neither does the end they give the run.
  for (const conclusion of [
    "failure",
    "neutral",
    "skipped",
    "timed_out",
    "action_required",
    "stale",
    "startup_failure",
  ]) {
    assertFound(
      after((s) => (s.run.conclusion = conclusion)),
      {},
      conclusion,
    );
  }
});

test("a run that has not ended is found, not completed, at its last update, and its jobs are not read", () => {
  for (const status of ["queued", "in_progress", "waiting", "a-new-word"]) {
    const read = after((s) => Object.assign(s.run, { status, conclusion: null }));
    assertFound(
      read,
      { result: "no-pass", completed: false, at: Date.parse(world().run.updated_at) },
      status,
    );
    assert.ok(!read.paths.some((path) => path.startsWith(`actions/runs/${RUN}/`)));
  }
});

test("the time is the latest end of the workflow's four jobs, whichever ended last", () => {
  for (const name of JOBS) {
    const late = ENDED + 7000;
    assertFound(
      after((s) => (auditJob(s, name).completed_at = iso(late))),
      { at: late },
      name,
    );
  }
});

test("each wake the Dispatcher starts from, and a path with its ref, are accepted", () => {
  for (const event of ["issues", "schedule", "workflow_dispatch"]) {
    assertFound(
      after((s) => (s.dispatcher.event = event)),
      {},
      event,
    );
  }
  assertFound(
    after((s) => {
      s.dispatcher.path = `${DISPATCHER}@refs/heads/main`;
      s.run.path = `${CALLER}@refs/heads/main`;
    }),
  );
});

test("a run at the branch's tip, and a branch with a slash or a sign, are found", () => {
  assertFound(
    after((s) => {
      s.dispatcher.head_sha = s.history[0];
      s.run.head_sha = s.history[0];
    }),
  );
  const read = after(
    (s) => {
      s.dispatcher.head_branch = s.run.head_branch = "release/v1#x";
    },
    {
      given: { ...input(), branch: "release/v1#x" },
      onCall: (call) =>
        call.at.startsWith("git/ref/")
          ? {
              status: 0,
              stdout: JSON.stringify({ object: { type: "commit", sha: world().history[0] } }),
              stderr: "",
            }
          : undefined,
    },
  );
  assertFound(read);
  assert.ok(read.paths.includes("git/ref/heads/release/v1%23x"));
});

test("an owner may have each sign the sweep accepts", () => {
  for (const repository of ["an_owner/r", "an.owner-1/r_.x"]) {
    assertFound(reading(world(), { given: { ...input(), repository } }), {}, repository);
  }
});

test("a repeated Dispatcher's run keeps the record of its first attempt", () => {
  assertFound(
    after((s) => {
      s.dispatcher.earlier = { 1: { ...s.dispatcher, jobs: undefined, earlier: undefined } };
      Object.assign(s.dispatcher, {
        run_attempt: 2,
        event: "schedule",
        referenced_workflows: [],
        conclusion: "failure",
      });
      s.dispatcher.jobs[2] = [];
    }),
  );
});

test("the record job's own end does not count, because its name is the record", () => {
  for (const over of [
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { status: "queued", conclusion: null, completed_at: null },
  ]) {
    assertFound(
      after((s) => Object.assign(s.dispatcher.jobs[1].at(-1), over)),
      {},
      JSON.stringify(over),
    );
  }
});

test("other called workflows, and other jobs, do not hold a run", () => {
  assertFound(
    after((s) => {
      s.dispatcher.referenced_workflows.unshift(called(".github/workflows/x.yml", WORKFLOW_AT));
      s.run.referenced_workflows.push(called(DISPATCHER_REUSABLE, WORKFLOW_AT));
      s.dispatcher.jobs[1].push(job("factory-start"), job("lint / sweep / record"));
      s.run.jobs[1].push(job("start"), job("result"), job(`${AUDITS_BY} / other`));
      s.run.jobs[1].push(job(`x / ${AUDITS_BY} / start`), job(" / start"));
    }),
  );
});

test("runs of other tasks, and earlier runs of this one, are no second run", () => {
  const { claim } = input();
  for (const [id, inputs, over] of [
    [RUN - 1, {}, { display_title: `factory-security #${input().issue} attempt 1 claim=older-2` }],
    [RUN + 1, { issue: `${input().issue}0`, claim: "x-1" }],
    [RUN + 1, { issue: "1", claim: `${claim.claim}0` }],
    [RUN + 1, { issue: "1", claim: `0${claim.claim}` }],
    // Before the Dispatcher's run, so before the Claim.
    [RUN + 1, {}, { created_at: iso(Date.parse(world().dispatcher.created_at) - 1000) }],
  ]) {
    assertFound(
      after((s) => s.runs.push(otherRun(id, inputs, over))),
      {},
      JSON.stringify([id, inputs, over]),
    );
  }
});

test("a second run that somebody deleted leaves the first found: the reader cannot show it", () => {
  assertFound(
    after((s) => {
      s.runs.push(otherRun(RUN + 1, {}));
      s.runs.pop();
    }),
  );
});

test("what a sweep records of a start, the reader finds", () => {
  const issue = 7;
  const now = Date.parse("2026-12-02T10:00:00Z");
  const start = { engine: "workflow", stage: "build", attempt: 1, run: "900" };
  const standIn = createStandIn({
    repo: "o/r",
    id: SOURCE,
    runId: RUN,
    nowIso: iso(now),
    issues: [
      {
        number: issue,
        labels: ["factory:checking"],
        comments: [
          {
            id: 1,
            author: "github-actions[bot]",
            createdAt: iso(now - 3_600_000),
            body: renderClaimComment({
              ...start,
              claim: "b-1",
              expires: iso(now - 60_000),
              released: "done",
            }),
          },
        ],
        pulls: [
          {
            number: 107,
            state: "OPEN",
            branch: "factory/7/attempt-1",
            head: HEAD,
            base: BASE,
            ci: "SUCCESS",
          },
        ],
      },
    ],
  });
  const lines = [];
  let nonces = 0;
  const caller =
    "on:\n  workflow_dispatch:\n    inputs:\n      head:\n        required: true\n      base:\n        required: true\n";
  const exit = runFromEnvironment({
    gh: standIn.gh,
    env: {
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: String(DISPATCHER_RUN),
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_REF: "refs/heads/main",
      GITHUB_WORKFLOW_REF: `o/r/${DISPATCHER}@refs/heads/main`,
      GITHUB_OUTPUT: "/the/output/file",
      AGENT_KIT_START_RECORDS: "1",
      AGENT_KIT_FACTORY_ENABLED: "true",
      AGENT_KIT_FACTORY_DAILY_TOKENS: "",
    },
    clock: () => now,
    nonce: (number, attempt) => `${number}-${attempt}-${++nonces}`,
    out: () => {},
    err: () => {},
    reporting: {
      delivery: () => "confidential",
      caller: () => caller,
      append: (line) => lines.push(line),
    },
  });
  assert.equal(exit, 0);
  assert.deepEqual(standIn.unknown, []);
  const [record] = JSON.parse(lines.at(-1).slice("starts=".length));
  const claim = standIn
    .commentsOf(issue)
    .map((comment) => parseClaim(comment.body))
    .find((one) => one?.claim === record.claim);
  assert.equal(claim.stage, "security");

  const state = world();
  state.dispatcher.jobs[1] = [job(recordName(record))];
  const { display_title } = otherRun(1, { ...record, issue: "7", attempt: String(claim.attempt) });
  state.run.display_title = display_title;
  assertFound(reading(state, { given: { ...input(), issue, claim } }), { claim: record.claim });
});

test("an input out of its form throws before any request", () => {
  const changes = [
    (i) => delete i.branch,
    (i) => (i.more = 1),
    (i) => (i.repository = "o"),
    (i) => (i.repository = "../r"),
    (i) => (i.repository = "./r"),
    (i) => (i.repository = "o/.."),
    (i) => (i.repository = "o/r/x"),
    (i) => (i.repository = "o/r?x"),
    (i) => (i.source = 0),
    (i) => (i.source = "1"),
    (i) => (i.branch = ""),
    (i) => (i.branch = "a//b"),
    (i) => (i.branch = "a/../b"),
    (i) => (i.branch = "a..b"),
    (i) => (i.branch = "a/.b"),
    (i) => (i.branch = "a b"),
    (i) => (i.branch = "a\n"),
    (i) => (i.branch = "a?b"),
    (i) => (i.branch = 1),
    (i) => (i.issue = 1.5),
    (i) => (i.claim = null),
    (i) => (i.claim.engine = "orchestrate"),
    (i) => (i.claim.stage = "build"),
    (i) => (i.claim.claim = "a b"),
    (i) => (i.claim.attempt = "1"),
    (i) => (i.claim.attempt = 0),
    (i) => (i.claim.attempt = NaN),
    (i) => delete i.claim.run,
    (i) => (i.revision.mode = "full"),
    (i) => (i.revision.head = HEAD.slice(1)),
    (i) => (i.revision.base = HEAD.toUpperCase()),
    (i) => (i.revision.more = 1),
    (i) => (i.approved.workflow = "v1"),
    (i) => (i.approved.dispatcher = null),
    (i) => (i.approved.more = WORKFLOW_AT),
  ];
  const deps = {
    gh: () => assert.fail("nothing is asked"),
    wait: () => assert.fail("nothing waits"),
  };
  for (const change of changes) {
    const given = input();
    change(given);
    assert.throws(() => readWorkflowRun(deps, given), TypeError, String(change));
  }
  for (const given of [undefined, null, [], "x"]) {
    assert.throws(() => readWorkflowRun(deps, given), TypeError);
  }
});
