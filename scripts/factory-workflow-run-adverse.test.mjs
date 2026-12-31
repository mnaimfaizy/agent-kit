// The run reader, adverse evidence: each thing that is there and is wrong holds
// the answer with the reason of its row, and with nothing else. Unit: over the
// GitHub stand-in, it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseClaim } from "../cli/src/factory/sweep/markers.mjs";
import {
  after,
  assertHeld,
  AUDITS_BY,
  auditJob,
  BASE,
  CALLER,
  called,
  DISPATCHER_AT,
  DISPATCHER_REUSABLE,
  ELSEWHERE,
  HEAD,
  input,
  iso,
  ISSUE,
  job,
  JOBS,
  NONCE,
  otherRun,
  reading,
  recordName,
  RUN,
  SECURITY_REUSABLE,
  SOURCE,
  step,
  SWEEPS_BY,
  titleOf,
  titleToday,
  unrun,
  WORKFLOW_AT,
  receiptName,
  OLDER,
  MIDDLE,
  world,
} from "./workflow-run-fixtures.mjs";

const foreign = { repository: { id: SOURCE + 1 } };
const claimed = (over) => ({ given: { ...input(), claim: { ...input().claim, ...over } } });
const records = (s) => s.dispatcher.jobs[1];
const renamed = (name) => (s) => (records(s).at(-1).name = name);
const bare = recordName().slice(`${SWEEPS_BY} / `.length);
const TAG_OUTSIDE = { head_branch: "main", head_sha: ELSEWHERE };
const titled = (title) => (s) => (s.run.display_title = title);
const ENDS_BUT_SUCCESS = [
  "failure",
  "cancelled",
  "skipped",
  "neutral",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
  "a-new-word",
  "SUCCESS",
  "",
];
/** What an entry holds that no machine ran, one thing at a time: `undefined` is a missing key. */
const NOT_RUN = [
  ["no runner and no steps", { runner_id: null, steps: [] }],
  ...[undefined, null, 0, -1, 1.5, 2 ** 53, "1000000417", true, {}, [1]].map((runner_id) => [
    `a runner of ${JSON.stringify(runner_id)}`,
    { runner_id },
  ]),
  ...[
    undefined,
    null,
    [],
    "success",
    1,
    { conclusion: "success" },
    { 0: step("Run true", 1), length: 1 },
    [step("Run true", 1, "skipped")],
    [step("Set up job", 1, "failure"), step("Run true", 2, "skipped")],
    [step("Run true", 1, null)],
    [step("Run true", 1, ["success"])],
    [null],
    ["success"],
    [["success"]],
    [{ name: "Run true", status: "completed", number: 1 }],
    [null, "success", ["success"], {}],
  ].map((steps) => [`steps of ${JSON.stringify(steps)}`, { steps }]),
];
const repeated = (again) => (s) => {
  s.run.run_attempt = 2;
  s.run.jobs[2] = again(s.run.jobs[1]);
};

const CASES = {
  dispatcher: [
    ["a sweep by hand", null, claimed({ run: "local-1766000000" })],
    ["a run of zero", null, claimed({ run: "0" })],
    ["a run id with a path in it", null, claimed({ run: "1+1" })],
    ["a run id over the safe integers", null, claimed({ run: "9".repeat(20) })],
    ["a run of another repository", (s) => Object.assign(s.dispatcher, foreign)],
    [
      "a first attempt of another repository",
      (s) => (s.dispatcher.earlier = { 1: { ...foreign } }),
    ],
    [
      "another workflow's run",
      (s) => (s.dispatcher.path = ".github/workflows/factory-dispatcher2.yml"),
    ],
    ["the Caller's own run", null, claimed({ run: String(RUN) })],
    ["a pull request wake", (s) => (s.dispatcher.event = "pull_request")],
    ["an event a Consumer added", (s) => (s.dispatcher.event = "push")],
    ["the Dispatcher's file from another branch", (s) => (s.dispatcher.head_branch = "topic")],
    ["a run of no branch", (s) => (s.dispatcher.head_branch = null)],
    [
      "a tag named like the default branch, outside its history",
      (s) => Object.assign(s.dispatcher, TAG_OUTSIDE),
    ],
    ["no called workflow", (s) => (s.dispatcher.referenced_workflows = [])],
    ["called workflows of null", (s) => (s.dispatcher.referenced_workflows = null)],
    [
      "the Dispatcher's reusable at another commit",
      (s) => (s.dispatcher.referenced_workflows[0].sha = ELSEWHERE),
    ],
    [
      "the Dispatcher's reusable of a fork",
      (s) =>
        (s.dispatcher.referenced_workflows[0].path = `someone/agent-kit/${DISPATCHER_REUSABLE}@v1`),
    ],
    [
      "the Dispatcher's reusable twice",
      (s) => s.dispatcher.referenced_workflows.push(called(DISPATCHER_REUSABLE, DISPATCHER_AT)),
    ],
  ],
  "start-record": [
    ["a start by another workflow, with a copied Claim comment", (s) => records(s).pop()],
    [
      "a tag named like the default branch, on a commit of it, whose sweep starts nothing",
      (s) => {
        s.dispatcher.head_sha = s.history[1];
        s.approvals[s.history[1]] = DISPATCHER_AT;
        records(s).splice(1);
      },
    ],
    [
      "an added entry with the record's name alone, for a genuine run",
      (s) => records(s).splice(-1, 1, unrun(recordName())),
    ],
    ...NOT_RUN.map(([what, over]) => [
      `a record job with ${what}`,
      (s) => Object.assign(records(s).at(-1), over),
    ]),
    ...["queued", "in_progress", "waiting", "a-new-word"].map((status) => [
      `a record job that is ${status}`,
      (s) => (records(s).at(-1).status = status),
    ]),
    ...[null, ...ENDS_BUT_SUCCESS].map((conclusion) => [
      `a record job that ended in ${JSON.stringify(conclusion)}`,
      (s) => (records(s).at(-1).conclusion = conclusion),
    ]),
    ["two equal records", (s) => records(s).push(job(recordName()))],
    ["two records of two runs", (s) => records(s).push(job(recordName({ run: String(RUN + 1) })))],
    ["two records under two calling jobs", (s) => records(s).push(job(`other / ${bare}`))],
    [
      "a record that only a later attempt has",
      (s) => {
        s.dispatcher.run_attempt = 2;
        s.dispatcher.jobs[2] = [records(s).pop()];
      },
    ],
    ["another head", renamed(recordName({ head: ELSEWHERE }))],
    ["another base", renamed(recordName({ base: ELSEWHERE }))],
    ["the head and the base changed over", renamed(recordName({ head: BASE, base: HEAD }))],
    ["a longer Claim", renamed(recordName({ claim: `${NONCE}0` }))],
    ["a Claim with a word before it", renamed(recordName({ claim: `x ${NONCE}` }))],
    ["a run id of zero", renamed(recordName({ run: "0" }))],
    ["a run id with a leading zero", renamed(recordName({ run: `0${RUN}` }))],
    ["a run id over the safe integers", renamed(recordName({ run: "9".repeat(20) }))],
    ["a short head", renamed(recordName({ head: HEAD.slice(1) }))],
    ["an upper-case base", renamed(recordName({ base: BASE.toUpperCase() }))],
    ["a name without the calling job", renamed(bare)],
    ["an empty calling job", renamed(` / ${bare}`)],
    ["a job of a workflow called by a called one", renamed(`x / ${recordName()}`)],
    ["a job under the record's name", renamed(`${recordName()} / x`)],
    ["a word after the record", renamed(`${recordName()} x`)],
    ["a line after the record", renamed(`${recordName()}\n`)],
    ["a word before the record", renamed(`${SWEEPS_BY} / x${bare}`)],
  ],
  caller: [
    ["a run of another repository", (s) => Object.assign(s.run, foreign)],
    ["another workflow's run", (s) => (s.run.path = ".github/workflows/factory-build.yml")],
    ["a run another event started", (s) => (s.run.event = "push")],
    ["another issue's title", (s) => (s.run.display_title = titleOf({ issue: "1" }))],
    ["another attempt's title", (s) => (s.run.display_title = titleOf({ attempt: "2" }))],
    ["another Claim's title", (s) => (s.run.display_title = titleOf({ claim: "x-1" }))],
    ["a title with more in it", (s) => (s.run.display_title += " x")],
    [
      "a run of another head, whose record names the wanted one",
      titled(titleOf({ head: ELSEWHERE })),
    ],
    [
      "a run of another base, whose record names the wanted one",
      titled(titleOf({ base: ELSEWHERE })),
    ],
    [
      "a title with the head and the base changed over",
      titled(titleOf({ head: BASE, base: HEAD })),
    ],
    ["a title with the head in capitals", titled(titleOf({ head: HEAD.toUpperCase() }))],
    ["a title with the base in capitals", titled(titleOf({ base: BASE.toUpperCase() }))],
    ["a title in capitals", titled(titleOf().toUpperCase())],
    [
      "a title with the head cut off by one character",
      titled(titleOf({ head: HEAD.slice(0, -1) })),
    ],
    [
      "a title with the base cut off by one character",
      titled(titleOf({ base: BASE.slice(0, -1) })),
    ],
    ["a title cut off by one character", titled(titleOf().slice(0, -1))],
    ["a title in today's form, without commits", titled(titleToday())],
    [
      "a title with the Claim before the commits",
      titled(`${titleToday()} head=${HEAD} base=${BASE}`),
    ],
    ["a Claim of another attempt", null, claimed({ attempt: 2 })],
    ["the Caller's file from another branch", (s) => (s.run.head_branch = "topic")],
    [
      "a tag named like the default branch, outside its history",
      (s) => Object.assign(s.run, TAG_OUTSIDE),
    ],
  ],
  chain: [
    ["a changed called workflow", (s) => (s.run.referenced_workflows[0].sha = ELSEWHERE)],
    [
      "the private audit's workflow in its place",
      (s) => {
        const path = ".github/workflows/security-audit-reusable.yml";
        s.run.referenced_workflows = [called(path, WORKFLOW_AT)];
      },
    ],
    [
      "the workflow of a fork",
      (s) => (s.run.referenced_workflows[0].path = `someone/agent-kit/${SECURITY_REUSABLE}@v1`),
    ],
    [
      "the workflow twice",
      (s) => s.run.referenced_workflows.push(called(SECURITY_REUSABLE, WORKFLOW_AT)),
    ],
    ["no called workflow", (s) => (s.run.referenced_workflows = null)],
  ],
  repeated: [
    ["a repeat of all jobs", repeated((jobs) => jobs.map((one) => ({ ...one })))],
    [
      "a repeat of one job",
      repeated((jobs) => jobs.map((one, i) => (i === 2 ? { ...one, id: one.id + 5000 } : one))),
    ],
    [
      "a repeat of the failed jobs",
      (s) => {
        auditJob(s, "publish").conclusion = "failure";
        repeated((jobs) => jobs.map((one) => ({ ...one, conclusion: "success" })))(s);
      },
    ],
    ["a third attempt", (s) => (s.run.run_attempt = 3)],
  ],
  "second-run": [
    ["a second run a workflow started for the Claim", (s) => s.runs.push(otherRun(RUN + 1, {}))],
    [
      "a second run for the Claim with a title in today's form",
      (s) =>
        s.runs.push(
          otherRun(RUN + 1, {}, { display_title: titleToday({ issue: "1", attempt: "9" }) }),
        ),
    ],
    [
      "a run before it for the Claim with a title in today's form",
      (s) => s.runs.push(otherRun(RUN - 1, {}, { display_title: titleToday({ issue: "1" }) })),
    ],
    [
      "a later run for the issue with a title in today's form",
      (s) =>
        s.runs.push(
          otherRun(RUN + 1, {}, { display_title: titleToday({ attempt: "2", claim: "newer-1" }) }),
        ),
    ],
    [
      "a later run for the issue at other commits",
      (s) =>
        s.runs.push(
          otherRun(RUN + 1, { attempt: "2", claim: "newer-1", head: ELSEWHERE, base: ELSEWHERE }),
        ),
    ],
    [
      "a second run a person started for the Claim, under a title of their own",
      (s) =>
        s.runs.push(otherRun(RUN + 1, {}, { display_title: `again: ${NONCE}`, event: "push" })),
    ],
    [
      "a run before it with the Claim in its title",
      (s) => s.runs.push(otherRun(RUN - 1, { issue: "1" })),
    ],
    [
      "a later run for the issue, of a newer Claim whose comment was deleted, at the same revision",
      (s) => {
        auditJob(s, "result").conclusion = "success";
        s.runs.push(
          otherRun(RUN + 1, { attempt: "2", claim: "newer-1" }, { conclusion: "failure" }),
        );
      },
    ],
    [
      "a later run for the issue with a title cut after the attempt",
      (s) =>
        s.runs.push(
          otherRun(RUN + 1, {}, { display_title: `factory-security #${ISSUE} attempt ` }),
        ),
    ],
    [
      "a second run in the second of the Dispatcher's start",
      (s) => s.runs.push(otherRun(RUN + 1, {}, { created_at: s.dispatcher.created_at })),
    ],
    [
      "a second run on the last page",
      (s) => {
        for (let i = 1; i <= 250; i++)
          s.runs.push(otherRun(RUN + 1000 + i, { issue: "1", claim: `x-${i}` }));
        s.runs.push(otherRun(RUN - 100, { issue: "1" }));
      },
    ],
  ],
  jobs: [
    ...["start", "audit", "publish", "result"].flatMap((name) => [
      [`no ${name}`, (s) => (auditJob(s, name).name = `${AUDITS_BY} / other`)],
      [`${name} twice`, (s) => s.run.jobs[1].push(job(`${AUDITS_BY} / ${name}`))],
      [
        `${name} in the place of another`,
        (s) => (auditJob(s, name === "start" ? "audit" : "start").name = `${AUDITS_BY} / ${name}`),
      ],
      [`${name} under another calling job`, (s) => (auditJob(s, name).name = `other / ${name}`)],
      [`${name} as the Caller's own job`, (s) => (auditJob(s, name).name = name)],
      [`${name} without an end`, (s) => (auditJob(s, name).completed_at = null)],
      [`${name} still running`, (s) => (auditJob(s, name).status = "in_progress")],
    ]),
    [
      "all four under a second calling job too",
      (s) => {
        for (const name of ["start", "audit", "publish", "result"])
          s.run.jobs[1].push(job(`other / ${name}`));
      },
    ],
    ["no job at all", (s) => (s.run.jobs[1] = [])],
    ...["startup_failure", "success"].map((conclusion) => [
      `four added green entries alone, on a run that ended in ${conclusion}`,
      (s) => {
        s.run.conclusion = conclusion;
        s.run.jobs[1] = JOBS.map((name) => unrun(`${AUDITS_BY} / ${name}`));
      },
    ]),
    ...JOBS.flatMap((name) => [
      ...[...ENDS_BUT_SUCCESS, null].map((conclusion) => [
        `the genuine four and an added ${name} that ended in ${JSON.stringify(conclusion)}`,
        (s) => s.run.jobs[1].push(unrun(`${AUDITS_BY} / ${name}`, { conclusion })),
      ]),
      [
        `the genuine four and an added ${name} that has not ended`,
        (s) =>
          s.run.jobs[1].push(
            unrun(`${AUDITS_BY} / ${name}`, {
              status: "in_progress",
              conclusion: null,
              completed_at: null,
            }),
          ),
      ],
      [`a green ${name} without steps yet`, (s) => (auditJob(s, name).steps = [])],
    ]),
    ...NOT_RUN.map(([what, over]) => [
      `a green audit with ${what}`,
      (s) => Object.assign(auditJob(s, "audit"), over),
    ]),
  ],
};

const approvedNowhere = (commit) => (s) => delete s.approvals[commit];
CASES.approval = [
  ["no approval at the Dispatcher's run's commit", approvedNowhere(OLDER)],
  ["no approval at the audit run's commit", approvedNowhere(MIDDLE)],
  [
    "an approval at the branch's tip alone",
    (s) => (s.approvals = { [s.history[0]]: DISPATCHER_AT }),
  ],
];
CASES.dispatcher.push(
  [
    "another version approved at the Dispatcher's commit",
    (s) => (s.approvals[OLDER] = WORKFLOW_AT),
  ],
  [
    "a commit outside the history, with no approval",
    (s) => Object.assign(s.dispatcher, TAG_OUTSIDE),
  ],
);
CASES.chain.push([
  "another version approved at the audit's commit",
  (s) => (s.approvals[MIDDLE] = DISPATCHER_AT),
]);
CASES.unread = ["OLDER", "MIDDLE"].map((which) => [
  `an approval at the ${which} commit that could not be read`,
  (s) => (s.approvals[{ OLDER, MIDDLE }[which]] = "unread"),
]);

for (const [reason, cases] of Object.entries(CASES)) {
  for (const [name, change, options] of cases) {
    test(`${reason}: ${name}`, () => {
      const read = change ? after(change, options) : reading(world(), options);
      assertHeld(read, reason);
      assert.deepEqual(read.waits, [], "GitHub's answer is clear, so nothing is asked again");
    });
  }
}

test("a commit the branch does not have yet is not in its history", () => {
  for (const [nth, reason] of ["dispatcher", "caller"].entries()) {
    let compared = 0;
    const onCall = (call) =>
      call.at.startsWith("compare/") && compared++ === nth
        ? { status: 0, stdout: '{"status":"behind"}', stderr: "" }
        : undefined;
    assertHeld(reading(world(), { onCall }), reason);
  }
});

test("a Claim that names no Actions run asks nothing, and a foreign run is asked once", () => {
  for (const run of ["local-1766000000", "0", "1e3", "0x10", "9".repeat(20)]) {
    const read = reading(world(), claimed({ run }));
    assertHeld(read, "dispatcher", run);
    assert.equal(read.paths.length, 0, run);
  }
  const read = after((s) => Object.assign(s.dispatcher, foreign));
  assert.equal(read.paths.length, 1);
});

test("whatever an edited Claim comment holds ends in an answer, never in a throw", () => {
  const { claim: genuine } = input();
  const parsed = (over) => {
    const { claim, attempt, run, expires, rest = "" } = { ...genuine, ...over };
    const body = `<!-- factory:claim v=1 engine=workflow claim=${claim} stage=security attempt=${attempt} run=${run} expires=${expires}${rest} -->`;
    const got = parseClaim(body);
    assert.ok(got, body.slice(0, 200));
    return { given: { ...input(), claim: got } };
  };
  assert.equal(reading(world(), parsed({})).answer.state, "found");
  assert.equal(reading(world(), parsed({ rest: " released=any:word" })).answer.state, "found");
  assert.equal(reading(world(), parsed({ expires: "1" })).answer.state, "found");

  for (const attempt of ["9007199254740992", "9".repeat(20), "9".repeat(400)]) {
    const given = parsed({ attempt });
    // The title that such a number would be written as, so that only its size holds the run.
    const read = after(
      (s) => (s.run.display_title = titleOf({ attempt: String(given.given.claim.attempt) })),
      given,
    );
    assertHeld(read, "caller", attempt.slice(0, 20));
  }
  const odd = ["-", ".", "..", "+", ":", "__proto__", "x".repeat(5000)];
  for (const claim of odd) assertHeld(reading(world(), parsed({ claim })), "start-record", claim);
  for (const run of [...odd, "00", "1.5", "-1", "9".repeat(400)]) {
    assertHeld(reading(world(), parsed({ run })), "dispatcher", run.slice(0, 20));
  }
});

test("the first row that holds gives the reason, and no later row is read", () => {
  const breaks = [
    ["dispatcher", (s) => (s.dispatcher.event = "push"), 2],
    ["start-record", (s) => (s.dispatcher.jobs[1] = []), 5],
    ["caller", (s) => (s.run.event = "push"), 6],
    ["chain", (s) => (s.run.referenced_workflows = []), 7],
    ["repeated", (s) => (s.run.run_attempt = 2), 7],
    ["second-run", (s) => s.runs.push(otherRun(RUN + 1, {})), 8],
    ["jobs", (s) => (s.run.jobs[1] = []), 9],
  ];
  for (const [i, [reason, , reads]] of breaks.entries()) {
    const read = after((s) => breaks.slice(i).forEach(([, change]) => change(s)));
    assertHeld(read, reason);
    assert.equal(read.paths.length, reads, reason);
  }
});

test("an audit under an older approved version counts after an update, and is held once the approval at its own commit is gone", () => {
  // The default branch moves on and approves another version: the run's commit still says its own.
  const updated = (s) => (s.approvals[s.history[0]] = ELSEWHERE);
  assert.equal(after(updated).answer.state, "found");
  assertHeld(
    after((s) => {
      updated(s);
      delete s.approvals[MIDDLE];
    }),
    "approval",
  );
});

test("a receipt job that is not exactly one success gives no receipt", () => {
  const bare = receiptName.slice(`${AUDITS_BY} / `.length);
  const [, delivery, destination, confirmed] = bare.split(" ");
  const jobOf = (s) => s.run.jobs[1].findIndex((one) => one.name === receiptName);
  const without = (s) => s.run.jobs[1].splice(jobOf(s), 1)[0];
  const renamed = (name) => (s) => (s.run.jobs[1][jobOf(s)].name = `${AUDITS_BY} / ${name}`);
  const values = (...three) => renamed(`factory-receipt ${three.join(" ")}`);
  const cases = {
    "no receipt job": without,
    "two of them": (s) => s.run.jobs[1].push(job(receiptName)),
    "two with other values": (s) =>
      s.run.jobs[1].push(job(`${receiptName.slice(0, -1)}${(Number(confirmed.at(-1)) + 1) % 10}`)),
    "one that no machine ran": (s) => (s.run.jobs[1][jobOf(s)] = unrun(receiptName)),
    "one that failed and no machine ran": (s) =>
      s.run.jobs[1].push(unrun(receiptName, { conclusion: "failure" })),
    "one that failed": (s) => (s.run.jobs[1][jobOf(s)].conclusion = "failure"),
    "one that was skipped": (s) =>
      (s.run.jobs[1][jobOf(s)] = unrun(receiptName, { conclusion: "skipped" })),
    "one that still runs": (s) => (s.run.jobs[1][jobOf(s)].status = "in_progress"),
    "one under another calling job alone": (s) => {
      without(s);
      s.run.jobs[1].push(job(`other / ${bare}`));
    },
    "the job's name without its values": renamed("factory-receipt"),
    "empty values": values("", "", ""),
    "a short digest": values(delivery.slice(1), destination, confirmed),
    "a long digest": values(`${delivery}a`, destination, confirmed),
    "a digest in capitals": values(delivery.toUpperCase(), destination, confirmed),
    "a destination of zero": values(delivery, "0", confirmed),
    "a leading zero": values(delivery, `0${destination}`, confirmed),
    "a destination over the safe integers": values(delivery, "9007199254740992", confirmed),
    "a time over the safe integers": values(delivery, destination, "9".repeat(20)),
    "a value too few": values(delivery, destination),
    "a word too many": values(delivery, destination, confirmed, "x"),
    "a word before": renamed(`x ${bare}`),
    "a line after": renamed(`${bare}\n`),
  };
  for (const [label, change] of Object.entries(cases)) {
    const { answer } = after(change);
    assert.equal(answer.state, "found", label);
    assert.equal(answer.receipt, null, label);
  }
});

test("a held and an incomplete run, both delivered, give one answer, whatever a status says", () => {
  const answers = ["held", "incomplete"].map((word) => {
    const read = after((s) => {
      s.run.conclusion = "failure";
      auditJob(s, "result").conclusion = "failure";
      s.run.jobs[1].push(job(`the word is ${word}`));
    });
    assert.ok(!read.paths.some((path) => /status|comment|check/.test(path)));
    return read.answer;
  });
  assert.equal(answers[0].result, "no-pass");
  assert.equal(answers[0].item.completed, true);
  assert.deepEqual(answers[0], answers[1]);
});

test("a run that a tag started and that has a record is found, and is not completed", () => {
  const { answer } = after((s) => {
    s.run.conclusion = "failure";
    auditJob(s, "start").conclusion = "failure";
    for (const name of ["audit", "publish"]) auditJob(s, name).conclusion = "skipped";
    auditJob(s, "result").conclusion = "failure";
  });
  assert.deepEqual(
    [answer.state, answer.item.completed, answer.result],
    ["found", false, "no-pass"],
  );
});

test("a second run counts from GitHub's time of the Dispatcher's run, not from the comment's", () => {
  const late = claimed({ createdAt: iso(Date.parse(world().run.updated_at) + 60_000) });
  const second = otherRun(RUN + 1, {});
  assertHeld(
    after((s) => s.runs.push(second), late),
    "second-run",
  );
  assert.equal(second.path, CALLER);
});
