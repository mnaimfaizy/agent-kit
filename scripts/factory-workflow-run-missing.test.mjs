// The run reader, missing evidence: an answer that fails, is gone, is cut off
// or has another form never reads as a clear yes, and each has one reason.
// Unit: over the GitHub stand-in, it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { readWorkflowRun } from "../cli/src/factory/security/workflow-run.mjs";
import {
  after,
  assertHeld,
  DISPATCHER_RUN,
  input,
  job,
  otherRun,
  reading,
  RUN,
  world,
} from "./workflow-run-fixtures.mjs";

const good = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
const bodyOf = (call, standIn) => JSON.parse(standIn.answer(call).stdout);
const GONE = { status: 1, stdout: '{"message":"Not Found"}', stderr: "gh: Not Found (HTTP 404)" };
const [TIP, MIDDLE, OLDER] = world().history;

/** Each read of a genuine run, in order: its path, and the reason a 404 gives there. */
const READS = [
  ["the Dispatcher's run", (at) => at === `actions/runs/${DISPATCHER_RUN}`, "dispatcher"],
  ["its first attempt", (at) => at === `actions/runs/${DISPATCHER_RUN}/attempts/1`, "start-record"],
  ["the branch's tip", (at) => at === "git/ref/heads/main", "unread"],
  ["the Dispatcher's commit", (at) => at === `compare/${OLDER}...${TIP}`, "unread"],
  [
    "the Dispatcher's jobs",
    (at) => at.startsWith(`actions/runs/${DISPATCHER_RUN}/attempts/1/jobs?`),
    "start-record",
    "jobs",
  ],
  ["the started run", (at) => at === `actions/runs/${RUN}`, "record-missing"],
  ["the started run's commit", (at) => at === `compare/${MIDDLE}...${TIP}`, "unread"],
  [
    "the list of runs",
    (at) => at.startsWith("actions/workflows/factory-security.yml/runs?"),
    "unread",
    "workflow_runs",
  ],
  [
    "the started run's jobs",
    (at) => at.startsWith(`actions/runs/${RUN}/attempts/1/jobs?`),
    "unread",
    "jobs",
  ],
];
const LISTS = READS.filter(([, , , key]) => key);

const FAILURES = {
  "a server error": { status: 1, stdout: "", stderr: "gh: Bad Gateway (HTTP 502)" },
  "a refusal": { status: 1, stdout: "", stderr: "gh: rate limit exceeded (HTTP 403)" },
  "a killed call": { status: null, stdout: "", stderr: "" },
  "no answer": {},
  "an empty answer": { status: 0, stdout: "", stderr: "" },
  "a cut-off answer": { status: 0, stdout: '{"id":73', stderr: "" },
  null: good(null),
  "an empty list": good([]),
  "an empty object": good({}),
};

for (const [i, [name, is, gone]] of READS.entries()) {
  test(`${name}: any failure is tried three times in all, and then holds as unread`, () => {
    for (const [what, failure] of Object.entries(FAILURES)) {
      const read = reading(world(), { onCall: (call) => (is(call.at) ? failure : undefined) });
      assertHeld(read, "unread", what);
      assert.deepEqual(read.waits, [1, 2], what);
      assert.equal(read.paths.length, i + 3, `${what}: no later row is read`);
      assert.equal(read.paths.filter(is).length, 3, what);
    }
  });

  test(`${name}: a call that throws is a failure, and a third try that is good counts`, () => {
    const thrown = reading(world(), {
      onCall: (call) => {
        if (is(call.at)) throw new Error("spawn failed");
      },
    });
    assertHeld(thrown, "unread");
    const read = reading(world(), {
      onCall: (call, seen) => (is(call.at) && seen < 2 ? FAILURES["a server error"] : undefined),
    });
    assert.equal(read.answer.result, "pass");
    assert.deepEqual(read.waits, [1, 2]);
  });

  test(`${name}: a 404 is an answer, asked once, and gives ${gone}`, () => {
    const read = reading(world(), { onCall: (call) => (is(call.at) ? GONE : undefined) });
    assertHeld(read, gone);
    assert.deepEqual(read.waits, []);
    assert.equal(read.paths.length, i + 1);
  });
}

test("a deleted Dispatcher's run, and a deleted run, have their reasons", () => {
  assertHeld(
    after((s) => s.runs.shift()),
    "dispatcher",
  );
  assertHeld(
    after((s) => s.runs.splice(1, 1)),
    "record-missing",
  );
});

test("each part of an answer that the reader needs is needed in its form", () => {
  const [run, first, tip, , jobs, started, , runs, ended] = READS.map(([, is]) => is);
  const last = (list) => list.at(-1);
  const CHANGES = [
    [run, (b) => (b.id = 1)],
    [run, (b) => (b.id = String(b.id))],
    [run, (b) => delete b.repository],
    [run, (b) => (b.repository.id = "1")],
    [first, (b) => (b.id = 1)],
    [first, (b) => (b.run_attempt = 2)],
    [first, (b) => delete b.repository],
    [first, (b) => delete b.path],
    [first, (b) => (b.event = 1)],
    [first, (b) => delete b.head_branch],
    [first, (b) => (b.head_sha = b.head_sha.slice(1))],
    [first, (b) => delete b.referenced_workflows],
    [first, (b) => (b.referenced_workflows = {})],
    [first, (b) => delete b.referenced_workflows[0].sha],
    [first, (b) => delete b.referenced_workflows[0].path],
    [first, (b) => (b.created_at = "yesterday")],
    [first, (b) => (b.created_at = "2026-99-99T00:00:00Z")],
    [first, (b) => (b.created_at = "2026-01-01")],
    [tip, (b) => (b.object.type = "tag")],
    [tip, (b) => (b.object.sha = "main")],
    [tip, (b) => delete b.object],
    [READS[3][1], (b) => (b.status = "a-new-word")],
    [READS[6][1], (b) => delete b.status],
    [started, (b) => (b.id = 1)],
    [started, (b) => delete b.repository],
    [started, (b) => delete b.path],
    [started, (b) => delete b.event],
    [started, (b) => (b.head_branch = 1)],
    [started, (b) => delete b.head_sha],
    [started, (b) => (b.run_attempt = "1")],
    [started, (b) => delete b.referenced_workflows],
    [started, (b) => delete b.display_title],
    [started, (b) => delete b.status],
    [started, (b) => delete b.conclusion],
    [started, (b) => (b.conclusion = null)],
    [started, (b) => delete b.updated_at],
    [runs, (b) => (b.total_count = "4")],
    [runs, (b) => (b.total_count = -1)],
    [runs, (b) => delete b.workflow_runs],
    [runs, (b) => (b.workflow_runs = {})],
    [runs, (b) => delete last(b.workflow_runs).id],
    [runs, (b) => (last(b.workflow_runs).display_title = null)],
    [runs, (b) => delete last(b.workflow_runs).repository],
    // GitHub's list of this repository's runs holds no other repository's.
    [runs, (b) => (last(b.workflow_runs).repository.id += 1)],
    ...[jobs, ended].flatMap((is) => [
      [is, (b) => delete b.total_count],
      [is, (b) => delete b.jobs],
      [is, (b) => delete last(b.jobs).id],
      [is, (b) => delete last(b.jobs).name],
      [is, (b) => delete last(b.jobs).status],
      [is, (b) => (last(b.jobs).conclusion = 1)],
      [is, (b) => delete last(b.jobs).completed_at],
      [is, (b) => (last(b.jobs).completed_at = "soon")],
    ]),
  ];
  for (const [is, change] of CHANGES) {
    const read = reading(world(), {
      onCall: (call, _seen, standIn) => {
        if (!is(call.at)) return undefined;
        const body = bodyOf(call, standIn);
        change(body);
        return good(body);
      },
    });
    assertHeld(read, "unread", String(change));
    assert.deepEqual(read.waits, [1, 2], String(change));
  }
});

/** The state with 250 more entries in the list that `is` reads, so that it has three pages. */
const long = (is, count = 250) => {
  const state = world();
  if (is === LISTS[0][1]) state.dispatcher.jobs[1].unshift(...fillers(count));
  if (is === LISTS[1][1])
    for (let i = 1; i <= count; i++)
      state.runs.push(otherRun(RUN + 1000 + i, { issue: "1", claim: `x-${i}` }));
  if (is === LISTS[2][1]) state.run.jobs[1].unshift(...fillers(count));
  return state;
};
const fillers = (count) => Array.from({ length: count }, (_, i) => job(`other-${i}`));
const pageOf = (call) => Number(call.query.page);
const INCOMPLETE = ["unread", "second-run", "jobs"];

for (const [i, [name, is, gone, key]] of LISTS.entries()) {
  const reason = INCOMPLETE[i];
  const changed = (change, state = long(is)) =>
    reading(state, {
      onCall: (call, seen, standIn) => {
        if (!is(call.at)) return undefined;
        const body = bodyOf(call, standIn);
        change(body, pageOf(call), seen);
        return good(body);
      },
    });

  test(`${name}: every page is read, and a page that fails or is gone has its reason`, () => {
    const whole = reading(long(is));
    assert.equal(whole.answer.result, "pass");
    assert.equal(whole.paths.filter(is).length, 3);
    for (const page of [2, 3]) {
      const on = (answer) =>
        reading(long(is), {
          onCall: (call) => (is(call.at) && pageOf(call) === page ? answer : undefined),
        });
      const failed = on(FAILURES["a cut-off answer"]);
      assertHeld(failed, "unread");
      assert.deepEqual(failed.waits, [1, 2]);
      assertHeld(on(GONE), gone);
    }
  });

  test(`${name}: a number of entries that is not the total gives ${reason}`, () => {
    for (const [what, change] of [
      ["a page cut short", (b, page) => page === 2 && b[key].splice(1, 1)],
      ["an empty page", (b, page) => page === 2 && (b[key] = [])],
      ["a last page cut short", (b, page) => page === 3 && b[key].splice(0, 1)],
      ["a total that is one more", (b) => (b.total_count += 1)],
      ["a total that is one less", (b) => (b.total_count -= 1)],
      ["an entry twice", (b, page) => page === 2 && (b[key][1] = b[key][0])],
    ]) {
      assertHeld(changed(change), reason, what);
    }
  });

  test(`${name}: a total that changes is read again from the start, three times in all`, () => {
    const moving = changed((b, page) => (b.total_count += page));
    assertHeld(moving, reason);
    assert.deepEqual(moving.waits, [1, 2]);
    assert.equal(moving.paths.filter(is).length, 6, "each reading stops at the change");
    const settled = changed((b, page, seen) => {
      if (page === 2 && seen < 2) b.total_count += 1;
    });
    assert.equal(settled.answer.result, "pass");
    assert.deepEqual(settled.waits, [1, 2]);
  });

  test(`${name}: a total over 1,000 is ${i === 1 ? "second-run" : "read as any other"}`, () => {
    const state = long(is, 1001);
    const read = reading(state);
    if (i === 1) {
      assertHeld(read, "second-run");
      assert.equal(read.paths.filter(is).length, 1);
    } else {
      assert.equal(read.answer.result, "pass");
      assert.equal(read.paths.filter(is).length, 11);
    }
  });
}

test("a list whose total is far over its entries ends at its first empty page", () => {
  const [, is] = LISTS[0];
  const read = reading(world(), {
    onCall: (call, _seen, standIn) => {
      if (!is(call.at)) return undefined;
      const body = bodyOf(call, standIn);
      body.total_count = 5_000;
      return good(body);
    },
  });
  assertHeld(read, "unread");
  assert.equal(read.paths.filter(is).length, 2);
});

test("a list of runs with exactly 1,000 is read whole", () => {
  const read = reading(long(LISTS[1][1], 1000 - 3));
  assert.equal(read.answer.result, "pass");
  assert.equal(read.paths.filter(LISTS[1][1]).length, 10);
});

test("a list of runs without the run itself is unread, also when it shows another", () => {
  const [, is, , key] = LISTS[1];
  for (const change of [() => {}, (s) => s.runs.push(otherRun(RUN + 1, {}))]) {
    const state = world();
    change(state);
    const read = reading(state, {
      onCall: (call, _seen, standIn) => {
        if (!is(call.at)) return undefined;
        const body = bodyOf(call, standIn);
        body[key] = body[key].filter((run) => run.id !== RUN);
        body.total_count = body[key].length;
        return good(body);
      },
    });
    assertHeld(read, "unread");
    assert.deepEqual(read.waits, []);
  }
});

test("a pause that throws is no answer of GitHub, and gets out", () => {
  const deps = {
    gh: () => FAILURES["a server error"],
    wait: () => {
      throw new RangeError("stopped");
    },
  };
  assert.throws(() => readWorkflowRun(deps, input()), RangeError);
});
