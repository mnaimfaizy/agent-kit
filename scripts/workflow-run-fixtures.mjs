// Shared inputs for the run reader's suites: one genuine Dispatcher's run and
// the security run it started, in GitHub's own form, built fresh on each call.
// Every name the reader compares is built from the workflow files, so that a
// change of a writer fails here; the title gets the two commits that no Caller
// writes yet. Ids, commits, runners and times are made up.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { readWorkflowRun } from "../cli/src/factory/security/workflow-run.mjs";
import { BASE, CREATED, HEAD, ISSUE, NONCE, SOURCE } from "./execution-authority-fixtures.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";

export { BASE, HEAD, ISSUE, NONCE, SOURCE };

const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const only = (list) => {
  assert.equal(list.length, 1);
  return list[0];
};
const matched = (path, pattern) => only([...file(path).matchAll(pattern)])[1];
const jobsPart = (path) => file(path).split(/^jobs:$/m)[1];
/** The text of a workflow's template with each `${{ <prefix><name> }}` filled in. */
const fill = (template, prefix, values) => {
  const text = template.replace(/\$\{\{ ([\w.]+) \}\}/g, (_, name) => {
    assert.ok(name.startsWith(prefix) && Object.hasOwn(values, name.slice(prefix.length)), name);
    return values[name.slice(prefix.length)];
  });
  assert.ok(!text.includes("${{"));
  return text;
};
/** The job of a Caller that calls the Kit's `reusable`. */
const callingJob = (caller, reusable) => {
  const jobs = jobsPart(caller).split(/^ {2}(?=[\w-]+:$)/m);
  const calling = only(jobs.filter((job) => job.includes(`/.github/workflows/${reusable}@`)));
  assert.ok(!/^ {4}name:/m.test(calling));
  return calling.slice(0, calling.indexOf(":"));
};

const KIT = "mnaimfaizy/agent-kit";
export const DISPATCHER = ".github/workflows/factory-dispatcher.yml";
export const CALLER = ".github/workflows/factory-security.yml";
export const DISPATCHER_REUSABLE = ".github/workflows/factory-dispatcher-reusable.yml";
export const SECURITY_REUSABLE = ".github/workflows/security-confidential-reusable.yml";
const RECORD_NAME = matched(DISPATCHER_REUSABLE, /^ {2}record:\n {4}name: (.+)$/gm);
/** The title's template in the example Caller, which names no commits. */
export const CALLER_TITLE = matched(
  "examples/factory/factory-security.yml",
  /^run-name: "(.+)"$/gm,
);
const [BEFORE_CLAIM, CLAIM_PART, ...REST] = CALLER_TITLE.split(/(?= claim=)/);
assert.ok(CLAIM_PART && REST.length === 0);
const TITLE = `${BEFORE_CLAIM} head=\${{ inputs.head }} base=\${{ inputs.base }}${CLAIM_PART}`;
export const SWEEPS_BY = callingJob(
  "examples/factory/factory-dispatcher.yml",
  "factory-dispatcher-reusable.yml",
);
export const AUDITS_BY = callingJob(
  "examples/factory/factory-security.yml",
  "security-audit-reusable.yml",
);
const ALL_JOBS = [...jobsPart(SECURITY_REUSABLE).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);
/** The four jobs the reader counts; the `receipt` job carries its values in its name. */
export const JOBS = ALL_JOBS.filter((name) => name !== "receipt");

/** The name GitHub shows for the `record` job of one start. */
export const recordName = (start) =>
  `${SWEEPS_BY} / ${fill(RECORD_NAME, "matrix.start.", { ...START, ...start })}`;
const INPUTS = { issue: String(ISSUE), attempt: "1", claim: NONCE, head: HEAD, base: BASE };
/** The title the reader wants of a run of the security Stage's Caller. */
export const titleOf = (inputs) => fill(TITLE, "inputs.", { ...INPUTS, ...inputs });
/** The title that the example Caller writes today. */
export const titleToday = (inputs) => fill(CALLER_TITLE, "inputs.", { ...INPUTS, ...inputs });

export const REPO = "o/r";
export const DISPATCHER_RUN = 7310000101;
export const RUN = 7310000202;
const START = { claim: NONCE, run: String(RUN), head: HEAD, base: BASE };
export const TIP = "11".repeat(20);
export const MIDDLE = "22".repeat(20);
export const OLDER = "33".repeat(20);
export const ELSEWHERE = "44".repeat(20);
export const WORKFLOW_AT = "55".repeat(20);
export const DISPATCHER_AT = "66".repeat(20);
export const iso = (ms) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
const minutes = (n) => CREATED + n * 60_000;
export const ENDED = minutes(30);

export const DELIVERY = "7c".repeat(32);
export const DESTINATION = 864213097;
export const CONFIRMED = CREATED + 25 * 60_000;
const RECEIPT_NAME = fill(
  /^ {4}name: (factory-receipt .*)$/m.exec(jobsPart(SECURITY_REUSABLE))[1],
  "needs.publish.outputs.receipt_",
  { delivery: DELIVERY, destination: DESTINATION, confirmed: CONFIRMED },
);
export const receiptName = `${AUDITS_BY} / ${RECEIPT_NAME}`;

export const step = (name, number, conclusion = "success") => ({
  name,
  status: "completed",
  conclusion,
  number,
  started_at: iso(minutes(4)),
  completed_at: iso(minutes(5)),
});
let jobId = 9410000001;
/** A job that a machine ran. */
export const job = (name, over = {}) => ({
  id: jobId++,
  name,
  status: "completed",
  conclusion: "success",
  completed_at: iso(minutes(5)),
  runner_id: 1000000417,
  runner_name: "GitHub Actions 1000000417",
  runner_group_id: 3,
  runner_group_name: "GitHub Actions",
  steps: [step("Set up job", 1), step("Run true", 2), step("Complete job", 3)],
  ...over,
});
/** An entry of a list of jobs that no machine ran. */
export const unrun = (name, over = {}) =>
  job(name, {
    runner_id: null,
    runner_name: null,
    runner_group_id: null,
    runner_group_name: null,
    steps: [],
    ...over,
  });
export const called = (path, sha, over = {}) => ({
  path: `${KIT}/${path}@refs/tags/v1`,
  sha,
  ref: "refs/tags/v1",
  ...over,
});
const base = {
  head_branch: "main",
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
};

/** Another run of the security Stage's Caller. */
export const otherRun = (id, inputs, over = {}) => ({
  ...base,
  id,
  path: CALLER,
  event: "workflow_dispatch",
  head_sha: MIDDLE,
  display_title: titleOf(inputs),
  created_at: iso(minutes(10)),
  updated_at: iso(minutes(20)),
  referenced_workflows: [called(SECURITY_REUSABLE, WORKFLOW_AT)],
  jobs: { 1: [] },
  ...over,
});

/** GitHub's state after one genuine, clean run. */
export function world() {
  const dispatcher = {
    ...base,
    id: DISPATCHER_RUN,
    path: DISPATCHER,
    event: "schedule",
    head_sha: OLDER,
    display_title: "factory-dispatcher",
    created_at: iso(minutes(-1)),
    updated_at: iso(minutes(6)),
    referenced_workflows: [called(DISPATCHER_REUSABLE, DISPATCHER_AT)],
    jobs: {
      1: [
        job(`${SWEEPS_BY} / sweep`),
        job(recordName({ claim: "another-1", run: "7310000201" })),
        job(recordName()),
      ],
    },
  };
  const run = otherRun(
    RUN,
    {},
    {
      created_at: iso(minutes(1)),
      updated_at: iso(minutes(31)),
      jobs: {
        1: [
          job("target"),
          ...JOBS.map((name, i) =>
            job(`${AUDITS_BY} / ${name}`, {
              completed_at: iso(ENDED - (JOBS.length - 1 - i) * 1000),
            }),
          ),
          job(receiptName, { completed_at: iso(ENDED) }),
          job("check", { completed_at: iso(minutes(31)) }),
        ],
      },
    },
  );
  const others = [
    otherRun(7310000050, { issue: String(ISSUE), claim: "older-1" }),
    otherRun(7310000300, { issue: "12", claim: "another-2" }),
  ];
  // What is approved at each run's own commit.
  const approvals = { [OLDER]: DISPATCHER_AT, [MIDDLE]: WORKFLOW_AT };
  return {
    runs: [dispatcher, run, ...others],
    history: [TIP, MIDDLE, OLDER],
    approvals,
    dispatcher,
    run,
  };
}

export const auditJob = (state, name) =>
  only(state.run.jobs[1].filter((one) => one.name === `${AUDITS_BY} / ${name}`));

export const input = () => ({
  repository: REPO,
  source: SOURCE,
  branch: "main",
  issue: ISSUE,
  claim: {
    engine: "workflow",
    claim: NONCE,
    stage: "security",
    attempt: 1,
    run: String(DISPATCHER_RUN),
    expires: iso(CREATED + 3_600_000),
    commentId: 5,
    createdAt: iso(CREATED),
  },
  revision: { mode: "pr", head: HEAD, base: BASE },
});

const READ = ["api", "--method", "GET", "-H", "X-GitHub-Api-Version: 2022-11-28"];

/**
 * One reading of `state`: the answer, the paths asked, and the pauses. `onCall` may answer first;
 * it gets the call and how often its path was asked before.
 */
export function reading(state = world(), { given = input(), onCall } = {}) {
  const before = structuredClone(given);
  const repo = given.repository;
  const { runs, history, branch } = state;
  const asked = new Map();
  const paths = [];
  const waits = [];
  const standIn = createStandIn({
    repo,
    id: SOURCE,
    runs,
    history,
    ...(branch ? { branch } : {}),
    nowIso: iso(CREATED),
    onCall: (call) => {
      const seen = asked.get(call.target) ?? 0;
      asked.set(call.target, seen + 1);
      paths.push(call.target.slice(`repos/${repo}/`.length));
      return onCall?.({ ...call, at: paths.at(-1) }, seen, standIn);
    },
  });
  const approvalsAsked = [];
  const approvalAt = (commit) => {
    approvalsAsked.push(commit);
    return state.approvals[commit] ?? null;
  };
  const deps = { gh: standIn.gh, wait: (tried) => waits.push(tried), approvalAt };
  const answer = readWorkflowRun(deps, given);
  assert.deepEqual(standIn.unknown, []);
  for (const args of standIn.calls) {
    assert.deepEqual(args.slice(0, -1), READ);
    assert.ok(args.at(-1).startsWith(`repos/${repo}/`));
  }
  assert.deepEqual(given, before, "the input is as it was");
  assert.ok(Object.isFrozen(answer));
  return { answer, paths, waits, approvalsAsked };
}

/** Asserts an answer that has the reason and nothing else. */
export function assertHeld({ answer }, reason, label) {
  assert.deepEqual(answer, { state: "held", reason }, label);
  assert.deepEqual(Reflect.ownKeys(answer), ["state", "reason"], label);
}

/** A genuine state after `change`, read. */
export const after = (change, options) => {
  const state = world();
  change(state);
  return reading(state, options);
};
