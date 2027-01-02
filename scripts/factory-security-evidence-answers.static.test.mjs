// The evidence function's answers: each row alone, pairs of causes for their
// order, the end of the wait, and both engines. The Workflow engine's reads go
// to the GitHub stand-in and the host reader is made up. Static: it starts
// nothing and reads no file but the sources.

import assert from "node:assert/strict";
import { test } from "node:test";

import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { createExecutionAuthority } from "../cli/src/factory/security/attribution.mjs";
import { createSecurityEvidence, securityEvidence } from "../cli/src/factory/security/evidence.mjs";
import { newestSecurityStatus } from "../cli/src/factory/sweep/security-hold.mjs";
import { deliveryIdentity } from "../cli/src/security/delivery-identity.mjs";
import { CREATED } from "./execution-authority-fixtures.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";
import { BROKEN } from "./trusted-reads-fixtures.mjs";
import {
  AUDITS_BY,
  auditJob,
  BASE,
  DESTINATION,
  ELSEWHERE,
  ENDED,
  HEAD,
  input as runInput,
  iso,
  MIDDLE,
  NONCE,
  otherRun,
  receiptName,
  RUN,
  SOURCE,
  WORKFLOW_AT,
  world,
} from "./workflow-run-fixtures.mjs";

const TWO_HOURS = 2 * 3_600_000;
const EXPIRES = Date.parse(runInput().claim.expires);
const judge = createExecutionAuthority({ shown: ["workflow", "orchestrate"] });
const shown = createSecurityEvidence({ judge });
const CONFIDENTIAL = { state: "confidential", destination: DESTINATION };
const HEAD_LINE = `<!-- factory:claim-head v=1 head=${HEAD} -->`;
const BASE_LINE = `<!-- factory:claim-delivery v=1 confidential base=${BASE} -->`;
const BODY = ["<!-- factory:claim -->", HEAD_LINE, BASE_LINE, "Factory claim."].join("\n");
const RECEIPT_AT = 1766000000000;

const executionOf = (key) => ({
  version: 1,
  source: SOURCE,
  mode: "pr",
  head: HEAD,
  base: BASE,
  execution: key,
});
const identityOf = (key) => deliveryIdentity(executionOf(key), DESTINATION);

/** GitHub's state of a clean run whose receipt is this run's. */
function genuine() {
  const state = world();
  const receipt = state.run.jobs[1].find((one) => one.name === receiptName);
  const delivery = identityOf(`workflow:${SOURCE}:${RUN}`);
  receipt.name = `${AUDITS_BY} / factory-receipt ${delivery} ${DESTINATION} ${RECEIPT_AT}`;
  return state;
}

const claimOf = (over) => ({ ...runInput().claim, ...over });
const inputOf = (over) => ({
  repository: runInput().repository,
  source: SOURCE,
  branch: "main",
  issue: runInput().issue,
  claim: claimOf(),
  body: BODY,
  head: HEAD,
  status: { targetUrl: `https://example.invalid/r#${NONCE}` },
  policy: CONFIDENTIAL,
  carry: null,
  ...over,
});

/**
 * One judgement of `state`. `over` changes the input, `reads` the answers at
 * the default branch and at a run's commit, and `host` makes it the
 * Orchestrate engine's.
 */
function judgement({
  state = genuine(),
  over = {},
  reads = {},
  host,
  now = ENDED + 60_000,
  onCall,
  approvals = {},
  call = shown,
  unknown = false,
} = {}) {
  const { approved = WORKFLOW_AT, policy = CONFIDENTIAL } = reads;
  const asked = [];
  const logs = [];
  const standIn = createStandIn({
    repo: runInput().repository,
    id: SOURCE,
    runs: state.runs,
    history: state.history,
    nowIso: iso(CREATED),
    onCall,
  });
  const deps = {
    gh: standIn.gh,
    wait: () => {},
    reads: {
      approvalAt: (ref) => {
        asked.push(["approval", ref]);
        if (ref === undefined) return approved;
        return approvals[ref] ? approvals[ref]() : (state.approvals[ref] ?? null);
      },
      policyAt: (ref) => {
        asked.push(["policy", ref]);
        return policy;
      },
    },
    now,
    log: (line) => logs.push(line),
    ...(host ? { host } : {}),
  };
  const answer = call(deps, inputOf(over));
  if (!unknown) assert.deepEqual(standIn.unknown, []);
  assert.ok(Object.isFrozen(answer));
  return { answer, asked, calls: standIn.calls.length, logs };
}

const wait = (running, reached = true, overdue = false) => ({
  state: "wait",
  running,
  reached,
  overdue,
});
const final = (reason, completed = null, executed = null) => ({
  state: "judged",
  authority: "unattributed",
  delivery: "unconfirmed",
  completed,
  executed,
  result: "no-pass",
  reason,
});
const PASS = {
  state: "judged",
  authority: "attributed",
  delivery: "confirmed",
  completed: true,
  executed: true,
  result: "pass",
  reason: "progress",
};

// One cause for each row, as a change of the genuine case.
const running = (state) => Object.assign(state.run, { status: "in_progress", conclusion: null });
const noStart = (state) => state.dispatcher.jobs[1].pop();
const foreignChain = (state) => (state.run.referenced_workflows = []);
const noReceipt = (state) => {
  state.run.jobs[1] = state.run.jobs[1].filter((one) => !one.name.includes("factory-receipt"));
};
const stateAfter = (...changes) => {
  const state = genuine();
  for (const change of changes) change(state);
  return state;
};
const down = () => BROKEN;

test("a delivered, clean run of an attributed profile is the one that passes", () => {
  const { answer, asked, logs } = judgement();
  assert.deepEqual(answer, PASS);
  // Row 11's reads, after the reader's: the default branch's approval, then the audit commit's two.
  assert.deepEqual(asked.slice(-3), [
    ["approval", undefined],
    ["approval", MIDDLE],
    ["policy", MIDDLE],
  ]);
  assert.deepEqual(logs, [`security evidence: issue #${runInput().issue}: progress`]);
});

test("the production function never gives a pass", () => {
  const { answer } = judgement({ call: securityEvidence });
  assert.deepEqual(answer, {
    ...PASS,
    authority: "unattributed",
    result: "no-pass",
    reason: "attribution-unshown",
  });
});

test("row 1: a current policy that cannot be read waits, whatever the Claim says", () => {
  for (const state of ["unreadable", "unread"]) {
    for (const over of [{}, { claim: null, body: "" }]) {
      const got = judgement({ over: { ...over, policy: { state } } });
      assert.deepEqual(got.answer, wait(false, false));
      assert.equal(got.calls, 0);
    }
  }
});

test("row 2: without one of rule 1's three sources nothing is in force", () => {
  for (const state of ["absent", "private"]) {
    for (const over of [{ claim: null, body: "" }, { body: `x\n${HEAD_LINE}\ny` }]) {
      const got = judgement({ over: { ...over, policy: { state } } });
      assert.deepEqual(got.answer, { state: "not-in-force" });
      assert.equal(got.calls, 0);
      assert.deepEqual([got.asked, got.logs], [[], []]);
    }
  }
  // The Claim's line alone is a source.
  assert.deepEqual(judgement({ over: { policy: { state: "absent" } } }).answer, PASS);
});

test("row 3: no Claim, a void one or one without its two lines is final", () => {
  for (const [reason, over] of [
    ["no-claim", { claim: null }],
    ["claim-void", { claim: claimOf({ voided: true }) }],
    ["claim-lines", { body: `x\n${HEAD_LINE}` }],
    ["claim-lines", { body: `x\ny\n${BASE_LINE}` }],
    ["claim-lines", { body: `x\n${HEAD_LINE}\ny\n${BASE_LINE}` }],
    ["claim-lines", { body: BODY.replace(BASE, BASE.slice(1)) }],
    ["claim-lines", { body: BODY.replace(BASE, BASE.toUpperCase()) }],
    ["claim-lines", { body: BODY.replace("confidential", "private") }],
  ]) {
    const got = judgement({ over });
    assert.deepEqual(got.answer, final(reason), reason);
    assert.equal(got.calls, 0, reason);
  }
});

test("row 4: a Claim of another engine waits and is not reached, also after it expired", () => {
  const host = { recorded: () => false };
  for (const given of [
    { over: { claim: claimOf({ engine: "orchestrate" }) } },
    { over: { claim: claimOf({ engine: "another" }) } },
    { host },
  ]) {
    const got = judgement({ ...given, now: EXPIRES + TWO_HOURS * 2 });
    assert.deepEqual(got.answer, wait(false, false));
    assert.equal(got.calls, 0);
  }
});

test("row 5: a Claim the reader's form refuses is final, and no reader is called", () => {
  for (const claim of [
    claimOf({ stage: "build" }),
    claimOf({ claim: "a b" }),
    claimOf({ run: 5 }),
  ]) {
    const got = judgement({ over: { claim } });
    assert.deepEqual(got.answer, final("claim-form"));
    assert.equal(got.calls, 0);
  }
});

test("row 7: a reader's unread waits without an end", () => {
  for (const [now, overdue] of [
    [ENDED, false],
    // Without a known end, the two hours run from the Claim's expiry.
    [EXPIRES + TWO_HOURS - 1, false],
    [EXPIRES + TWO_HOURS, true],
    [EXPIRES + TWO_HOURS * 100, true],
  ]) {
    assert.deepEqual(judgement({ onCall: down, now }).answer, wait(false, true, overdue));
    const state = stateAfter((s) => (s.approvals[MIDDLE] = "unread"));
    assert.deepEqual(judgement({ state, now }).answer, wait(false, true, overdue));
  }
});

test("row 11: an unread after the run's end is overdue two hours past that end", () => {
  for (const [now, overdue] of [
    [ENDED + TWO_HOURS - 1, false],
    [ENDED + TWO_HOURS, true],
  ]) {
    assert.ok(now < EXPIRES + TWO_HOURS);
    // The reader takes the approval and reads the run through, and only then is it unread.
    let asked = 0;
    const approvals = { [MIDDLE]: () => (asked++ === 0 ? WORKFLOW_AT : "unread") };
    assert.deepEqual(judgement({ approvals, now }).answer, wait(false, true, overdue));
  }
});

test("rows 8 and 9: a run that goes on and a record that is not there yet are waited for", () => {
  const until = EXPIRES + TWO_HOURS;
  for (const [change, running_, item, reason] of [
    [running, true, false, "running"],
    [noStart, false, null, "start-record"],
  ]) {
    const state = () => stateAfter(change);
    assert.deepEqual(judgement({ state: state(), now: until - 1 }).answer, wait(running_));
    assert.deepEqual(judgement({ state: state(), now: until }).answer, final(reason, item));
  }
});

test("row 10: any other held answer is final", () => {
  const got = judgement({ state: stateAfter(foreignChain) });
  assert.deepEqual(got.answer, final("chain"));
  // Nothing of the default branch is asked for a run that is held.
  assert.ok(!got.asked.some(([, ref]) => ref === undefined));
});

test("row 11: an unread approval or policy waits without an end", () => {
  const now = EXPIRES + TWO_HOURS * 100;
  for (const reads of [{ approved: "unread" }, { policy: { state: "unread" } }]) {
    assert.deepEqual(judgement({ reads, now }).answer, wait(false, true, true));
  }
});

test("row 12: a run's commit whose policy is not confidential is final", () => {
  for (const state of ["absent", "private", "unreadable"]) {
    assert.deepEqual(
      judgement({ reads: { policy: { state } } }).answer,
      final("not-confidential", true, true),
    );
  }
});

test("row 13: a completed audit without a receipt waits two hours after it ended", () => {
  const state = () => stateAfter(noReceipt);
  const until = ENDED + TWO_HOURS;
  assert.deepEqual(judgement({ state: state(), now: until - 1 }).answer, wait(false));
  assert.deepEqual(judgement({ state: state(), now: until }).answer, {
    ...PASS,
    delivery: "unconfirmed",
    result: "no-pass",
    reason: "delivery-unconfirmed",
  });
});

test("a run whose `publish` was skipped executed nothing, final or judged", () => {
  const skipped = stateAfter((s) => (auditJob(s, "publish").conclusion = "skipped"));
  const held = judgement({ state: skipped, reads: { policy: { state: "private" } } }).answer;
  assert.deepEqual([held.reason, held.executed], ["not-confidential", false]);
  const judged = judgement({ state: skipped }).answer;
  assert.deepEqual([judged.state, judged.executed, judged.result], ["judged", false, "no-pass"]);
});

test("row 14: what is left is judged, with no pass but of `progress` and `pass` together", () => {
  const failed = stateAfter((s) => (s.run.conclusion = "failure"));
  assert.deepEqual(judgement({ state: failed }).answer, { ...PASS, result: "no-pass" });
  const cancelled = stateAfter((s) => {
    auditJob(s, "audit").conclusion = "failure";
    s.run.conclusion = "failure";
  });
  assert.deepEqual(judgement({ state: cancelled, now: ENDED }).answer, {
    ...PASS,
    authority: "unattributed",
    completed: false,
    result: "no-pass",
    reason: "not-completed",
  });
  // No approval at the default branch: unattributed, and the report that arrived is not lost.
  assert.deepEqual(judgement({ reads: { approved: null } }).answer, {
    ...PASS,
    authority: "unattributed",
    result: "no-pass",
    reason: "execution-mismatch",
  });
  assert.equal(judgement({ over: { status: null } }).answer.reason, "disagreement");
  assert.equal(judgement({ over: { head: MIDDLE } }).answer.reason, "head-changed");
});

test("a status that names another Claim, or none, is no pass", () => {
  for (const targetUrl of [
    `https://example.invalid/r#${"0".repeat(NONCE.length)}`,
    "https://example.invalid/r",
    undefined,
  ]) {
    const { answer } = judgement({ over: { status: { targetUrl } } });
    assert.equal(answer.result, "no-pass", String(targetUrl));
    assert.equal(answer.authority, "unattributed", String(targetUrl));
  }
});

test("an audit under an earlier approved version counts while the default branch approves one", () => {
  assert.deepEqual(judgement({ reads: { approved: ELSEWHERE } }).answer, PASS);
  assert.deepEqual(judgement({ reads: { approved: null } }).answer, {
    ...PASS,
    authority: "unattributed",
    result: "no-pass",
    reason: "execution-mismatch",
  });
});

test("row 11: the approval at the run's commit, unread after the reader took it, waits", () => {
  let asked = 0;
  const approvals = { [MIDDLE]: () => (asked++ === 0 ? WORKFLOW_AT : "unread") };
  assert.deepEqual(judgement({ approvals }).answer, wait(false));
  assert.equal(asked, 2);
});

test("row 5: a Claim whose times are none is final", () => {
  for (const over of [
    { expires: "soon" },
    { expires: undefined },
    { createdAt: "x" },
    { createdAt: undefined },
    { originalExpires: "x" },
  ]) {
    const got = judgement({ over: { claim: claimOf(over) }, now: ENDED });
    assert.deepEqual(got.answer, final("claim-form"), JSON.stringify(over));
    assert.equal(got.calls, 0);
  }
});

test("of two causes the earlier row answers", () => {
  const unread = { approved: "unread" };
  const long = EXPIRES + TWO_HOURS * 10;
  for (const [label, given, expected] of [
    ["1 before 3", { over: { policy: { state: "unread" }, claim: null } }, wait(false, false)],
    [
      "3 before 4",
      { over: { claim: claimOf({ engine: "orchestrate", voided: true }) } },
      final("claim-void"),
    ],
    [
      "4 before 5",
      { over: { claim: claimOf({ engine: "orchestrate", stage: "build" }) } },
      wait(false, false),
    ],
    ["8 before 11", { state: stateAfter(running), reads: unread }, wait(true)],
    ["8 before 14", { state: stateAfter(running), reads: { approved: null } }, wait(true)],
    ["9 before 14", { state: stateAfter(noStart), reads: { approved: null } }, wait(false)],
    ["10 before 11", { state: stateAfter(foreignChain), reads: unread, now: long }, final("chain")],
    ["11 before 12", { reads: { approved: "unread", policy: { state: "private" } } }, wait(false)],
    [
      "11 before 13",
      { state: stateAfter(noReceipt), reads: unread, now: long },
      wait(false, true, true),
    ],
    [
      "12 before 13",
      { state: stateAfter(noReceipt), reads: { policy: { state: "private" } }, now: ENDED },
      final("not-confidential", true, true),
    ],
    [
      "13 before 14",
      { state: stateAfter(noReceipt), reads: { approved: null }, now: ENDED },
      wait(false),
    ],
    [
      "5 before 7",
      { over: { claim: claimOf({ stage: "build" }) }, onCall: down },
      final("claim-form"),
    ],
  ]) {
    assert.deepEqual(judgement(given).answer, expected, label);
  }
});

test("a second run and more than 1,000 runs are no pass", () => {
  const second = stateAfter((s) => s.runs.push(otherRun(RUN + 1, {})));
  assert.deepEqual(judgement({ state: second }).answer, final("second-run"));
  const many = stateAfter((s) => {
    for (let i = 0; i < 1000; i += 1) {
      s.runs.push(otherRun(RUN + 1000 + i, { issue: "1", claim: `x-${i}` }));
    }
  });
  assert.deepEqual(judgement({ state: many }).answer, final("second-run"));
});

// The Orchestrate engine, over a made-up host reader.
const KEY = `orchestrate:${SOURCE}:${NONCE}`;
const ARCHIVE = "e5".repeat(32);
const hostClaim = (change) => claimOf({ engine: "orchestrate", run: "local-1", ...change });
const itemOf = (over) => ({
  kind: "host",
  claim: NONCE,
  source: SOURCE,
  mode: "pr",
  head: HEAD,
  base: BASE,
  key: KEY,
  implementation: `sha256:${ARCHIVE}`,
  attempt: 1,
  completed: true,
  at: ENDED,
  ...over,
});
const receipt = {
  version: 1,
  delivery: identityOf(KEY),
  execution: executionOf(KEY),
  destination: DESTINATION,
  confirmed: RECEIPT_AT,
};
const foundOf = (over) => ({
  state: "found",
  item: itemOf(),
  receipt,
  result: "pass",
  destination: DESTINATION,
  ...over,
});
function host(answer = foundOf(), over = {}) {
  const read = [];
  return {
    read: (given) => {
      read.push(given);
      return answer;
    },
    given: read,
    recorded: () => true,
    running: () => false,
    stateDir: "/made/up/state",
    settings: { receipts: "/made/up/receipts" },
    ...over,
  };
}
const onHost = (engine, given = {}) =>
  judgement({ host: engine, ...given, over: { claim: hostClaim(), ...given.over } });

test("the Orchestrate engine reads its own computer, and nothing of the repository's approval", () => {
  const engine = host();
  const { answer, asked, calls } = onHost(engine);
  assert.deepEqual(answer, PASS);
  assert.deepEqual([asked, calls], [[], 0]);
  assert.deepEqual(engine.given, [
    {
      claim: hostClaim(),
      issue: runInput().issue,
      source: SOURCE,
      revision: { mode: "pr", head: HEAD, base: BASE },
      stateDir: "/made/up/state",
      host: { receipts: "/made/up/receipts" },
    },
  ]);
  assert.equal(onHost(host(foundOf({ result: "held" }))).answer.result, "held");
});

test("a Host run record alone puts the rule in force", () => {
  const over = { policy: { state: "absent" }, body: `x\n${HEAD_LINE}\ny` };
  assert.deepEqual(onHost(host(), { over }).answer, final("claim-lines", null, true));
  assert.deepEqual(onHost(host(foundOf(), { recorded: () => false }), { over }).answer, {
    state: "not-in-force",
  });
});

test("row 6: an audit the engine still runs is waited for, and no reader is called", () => {
  const until = EXPIRES + TWO_HOURS;
  const engine = host(foundOf(), { running: () => true });
  assert.deepEqual(onHost(engine, { now: until - 1 }).answer, wait(true));
  assert.deepEqual(onHost(engine, { now: until }).answer, final("running", null, true));
  assert.deepEqual(engine.given, []);
});

test("the host's held answers: teardown waits, another is final", () => {
  const held = (reason) => host({ state: "held", reason });
  assert.deepEqual(onHost(held("teardown")).answer, wait(false));
  assert.deepEqual(
    onHost(held("teardown"), { now: EXPIRES + TWO_HOURS }).answer,
    final("teardown", null, true),
  );
  assert.deepEqual(onHost(held("record-missing")).answer, final("record-missing", null, true));
});

test("an item without a digest is asked for as `none`, completed or not, and never progresses", () => {
  for (const implementation of ["unproven", undefined, ARCHIVE]) {
    for (const completed of [true, false]) {
      const item = itemOf({ implementation, completed });
      const engine = host(foundOf({ item }));
      const { answer } = onHost(engine, { now: EXPIRES + TWO_HOURS });
      assert.notEqual(answer.result, "pass", `${implementation} ${completed}`);
      assert.notEqual(answer.reason, "progress", `${implementation} ${completed}`);
    }
  }
});

test("on the host the item's own digest is asked for: its reader proved the version", () => {
  const item = itemOf({ implementation: `sha256:${"e6".repeat(32)}` });
  assert.deepEqual(onHost(host(foundOf({ item }))).answer, PASS);
});

test("an audit without a package check is unattributed, and its delivery is not shown as missing", () => {
  const item = itemOf({ implementation: "unproven" });
  const unproven = (over) =>
    host({
      state: "held",
      reason: "implementation-unproven",
      item,
      receipt,
      destination: DESTINATION,
      ...over,
    });
  // The publisher's note may still come, so a receipt is not judged at once either.
  assert.deepEqual(onHost(unproven()).answer, wait(false));
  assert.deepEqual(onHost(unproven(), { now: ENDED + TWO_HOURS - 1 }).answer, wait(false));
  assert.deepEqual(onHost(unproven(), { now: ENDED + TWO_HOURS }).answer, {
    ...PASS,
    authority: "unattributed",
    result: "no-pass",
    reason: "execution-mismatch",
  });
  assert.deepEqual(onHost(unproven({ receipt: null }), { now: ENDED }).answer, wait(false));
  assert.equal(
    onHost(unproven({ receipt: null }), { now: ENDED + TWO_HOURS }).answer.delivery,
    "unconfirmed",
  );
});

// The head that the gate's own update gave the pull request, carried from the audited one.
const CARRIED_TO = "c4".repeat(20);
const CARRY = Object.freeze({
  to: CARRIED_TO,
  recorded: HEAD,
  carried: null,
  delivered: NONCE,
  descends: true,
  overlap: false,
  resolved: false,
});
const onCarried = (carry) => judgement({ over: { head: CARRIED_TO, carry } }).answer;

test("a supported carry-over passes, and every other one does not", () => {
  assert.deepEqual(onCarried(CARRY), PASS);
  for (const [label, carry, reason] of [
    ["none", null, "head-changed"],
    ["a suffix of 7 characters for the new head", { to: CARRIED_TO.slice(0, 7) }, "suffix-only"],
    [
      "a suffix of 7 characters for the audited head",
      { recorded: HEAD.slice(0, 7) },
      "suffix-only",
    ],
    ["another Claim's delivery", { delivered: "b2a9d7c1-3e5f-4a80" }, "carry-unsupported"],
    ["no recorded delivery", { delivered: null }, "carry-unsupported"],
    ["an overlap", { overlap: true }, "carry-unsupported"],
    ["a resolved conflict", { resolved: true }, "carry-unsupported"],
    ["a head that does not descend", { descends: false }, "carry-unsupported"],
  ]) {
    const answer = onCarried(carry && { ...CARRY, ...carry });
    assert.deepEqual([answer.result, answer.reason], ["no-pass", reason], label);
  }
});

test("a pull request whose base has moved gives the same answer, and is not asked for", () => {
  const paths = [];
  const moved = (call) => {
    paths.push(call.path ?? call.target);
    return undefined;
  };
  const state = genuine();
  state.history = [ELSEWHERE, ...state.history];
  assert.deepEqual(judgement({ state, onCall: moved }).answer, PASS);
  assert.ok(paths.length > 0);
  assert.ok(!paths.some((path) => path.includes("/pulls")), paths.join());
});

test("a status of a foreign writer is not the engine's, and no status lifts a run's result", () => {
  const written = (creator) => ({
    context: SECURITY_CONTEXT,
    creator,
    state: "success",
    description: "passed",
    targetUrl: `https://example.invalid/r#${NONCE}`,
  });
  const isEngine = (login) => login === "github-actions[bot]";
  const taken = (creator) => newestSecurityStatus([written(creator)], isEngine);
  const foreign = judgement({ over: { status: taken("someone-else") } }).answer;
  assert.deepEqual([foreign.result, foreign.reason], ["no-pass", "disagreement"]);
  assert.deepEqual(judgement({ over: { status: taken("github-actions[bot]") } }).answer, PASS);
  // The function is not told who wrote a status: even the engine's "passed" gives no pass alone.
  const state = stateAfter((s) => (s.run.conclusion = "failure"));
  const answer = judgement({ state, over: { status: taken("github-actions[bot]") } }).answer;
  assert.equal(answer.result, "no-pass");
});

const UNLIKE = "d5".repeat(20);
// `change` is laid over the engine's own Claim.
const claimWith = (change) => ({ change });
const BROKEN_INPUTS = Object.entries({
  "the source": { source: SOURCE + 1 },
  "the branch": { branch: "trunk" },
  "the issue": { issue: runInput().issue + 1 },
  "no claim": { claim: null },
  "a voided claim": claimWith({ voided: true }),
  "another engine's claim": claimWith({ engine: "other" }),
  "another stage": claimWith({ stage: "qa" }),
  "another nonce": claimWith({ claim: "b2a9d7c1-3e5f-4a80" }),
  "another run": claimWith({ run: "7" }),
  "another attempt": claimWith({ attempt: 2 }),
  "no creation time": claimWith({ createdAt: "no time" }),
  "a claim that expired before the run": claimWith({ expires: iso(CREATED - 1) }),
  "a released claim": claimWith({ released: "expired" }),
  "no head line": { body: `x\n\n${BASE_LINE}` },
  "another head on line 2": { body: ["x", HEAD_LINE.replace(HEAD, UNLIKE), BASE_LINE].join("\n") },
  "no base line": { body: `x\n${HEAD_LINE}` },
  "another base": { body: ["x", HEAD_LINE, BASE_LINE.replace(BASE, UNLIKE)].join("\n") },
  "another judged head": { head: UNLIKE },
  "no status": { status: null },
  "another claim's status": { status: { targetUrl: "https://example.invalid/r#other" } },
  "a policy that cannot be read": { policy: { state: "unread" } },
});

test("each input of a good evidence broken alone gives no pass, for the workflow", () => {
  assert.deepEqual(judgement().answer, PASS);
  for (const [label, { change, ...rest }] of BROKEN_INPUTS) {
    const over = change ? { ...rest, claim: claimOf(change) } : rest;
    const { answer } = judgement({ over, unknown: true });
    assert.notEqual(answer.result, "pass", label);
  }
  assert.notEqual(judgement({ reads: { approved: null } }).answer.result, "pass");
  for (const [label, approval] of Object.entries({
    "no approval at the audit's commit": null,
    "another approval at the audit's commit": UNLIKE,
  })) {
    const approvals = { [genuine().run.head_sha]: () => approval };
    assert.notEqual(judgement({ approvals }).answer.result, "pass", label);
  }
});

test("each input of a good evidence broken alone gives no pass, on the Orchestrate engine", () => {
  assert.deepEqual(onHost(host()).answer, PASS);
  // The host reader is made up here: what it is given is held by its own suite.
  const inputs = BROKEN_INPUTS.filter(([label]) => !["the branch", "another run"].includes(label));
  for (const [label, { change, ...rest }] of inputs) {
    const over = change ? { ...rest, claim: hostClaim(change) } : rest;
    const read = (given) =>
      given.issue === runInput().issue &&
      given.source === SOURCE &&
      given.claim.claim === NONCE &&
      given.claim.attempt === 1 &&
      given.revision.head === HEAD &&
      given.revision.base === BASE
        ? foundOf()
        : { state: "held", reason: "record-foreign" };
    const { answer } = onHost(host(foundOf(), { read }), { over });
    assert.notEqual(answer.result, "pass", label);
  }
  for (const [label, found] of Object.entries({
    "another claim's item": { item: itemOf({ claim: "b2a9d7c1-3e5f-4a80" }) },
    "another source": { item: itemOf({ source: SOURCE + 1 }) },
    "another head": { item: itemOf({ head: UNLIKE }) },
    "another base": { item: itemOf({ base: UNLIKE }) },
    "another run": { item: itemOf({ key: "exec-other" }) },
    "a second attempt": { item: itemOf({ attempt: 2 }) },
    "not completed": { item: itemOf({ completed: false }) },
    "ended after the claim": { item: itemOf({ at: EXPIRES + 1 }) },
    "no receipt": { receipt: null },
    "another delivery": { receipt: { ...receipt, delivery: "f7".repeat(32) } },
    "another destination": { destination: DESTINATION + 1 },
    "an adverse result": { result: "no-pass" },
    "a held result": { result: "held" },
  })) {
    const answer = onHost(host(foundOf(found))).answer;
    assert.notEqual(answer.result, "pass", label);
  }
});

test("a policy state that nobody knows opens nothing", () => {
  for (const policy of [undefined, null, "confidential", "absent", {}, { state: "public" }]) {
    const { answer, calls } = judgement({ over: { policy } });
    assert.deepEqual([answer, calls], [wait(false, false), 0], JSON.stringify(policy));
  }
});
