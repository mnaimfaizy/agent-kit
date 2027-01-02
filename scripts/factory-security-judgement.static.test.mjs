// What an answer of the security evidence means for the run's outcome, and how
// it releases the Claim: every row of both tables. The values are made up.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { securityOutcome } from "../cli/src/factory/security/outcome.mjs";
import { evidenceRelease, evidenceRunFacts } from "../cli/src/factory/sweep/security-evidence.mjs";

const waiting = (given = {}) => ({
  state: "wait",
  running: false,
  reached: true,
  overdue: false,
  ...given,
});
const answer = (given = {}) => ({
  state: "judged",
  authority: "attributed",
  delivery: "confirmed",
  completed: true,
  executed: true,
  result: "no-pass",
  reason: "made-up",
  ...given,
});
const LOST = { delivery: "unconfirmed" };
const FOREIGN = { authority: "unattributed" };

const outcomeOf = (given, context) =>
  securityOutcome({ ...evidenceRunFacts(given, context), spending: "known" });
const holds = (...kinds) => ({ action: null, holds: kinds });
const act = (action) => ({ action, holds: [] });

describe("the outcome of an answer", () => {
  const rows = [
    ["waits while the evidence may come", waiting(), {}, act("wait")],
    ["waits for a task that was not reached", undefined, {}, act("wait")],
    ["waits past its time until the note is there", waiting({ overdue: true }), {}, act("wait")],
    [
      "holds past its time once the note is there",
      waiting({ overdue: true }),
      { unreadNoted: true },
      holds("delivery", "unattributed"),
    ],
    ["does not count the note before the time", waiting(), { unreadNoted: true }, act("wait")],
    ["moves the task on a pass", answer({ result: "pass" }), {}, act("progress")],
    [
      "holds a completed audit without a receipt, with no Technical hold",
      answer(LOST),
      {},
      holds("delivery"),
    ],
    ["holds a foreign result", answer(FOREIGN), {}, holds("unattributed")],
    [
      "holds both when nothing shows whether it completed",
      answer({ ...LOST, ...FOREIGN, completed: null }),
      {},
      holds("delivery", "unattributed"),
    ],
    ["asks a person for a held report", answer({ result: "held" }), {}, act("needs-decision")],
    [
      "asks a person when the status says held",
      answer(),
      { heldStatus: true },
      act("needs-decision"),
    ],
    [
      "ends a run that was ended on purpose",
      answer({ ...LOST, ...FOREIGN, completed: null }),
      { ended: true },
      act("release-ended"),
    ],
    [
      "judges a completed run though it was ended on purpose",
      answer(LOST),
      { ended: true },
      holds("delivery"),
    ],
    [
      "holds a run that did not complete, with no receipt",
      answer({ ...LOST, completed: false }),
      {},
      holds("technical", "delivery", "unattributed"),
    ],
    [
      "holds a run that did not complete, with a receipt",
      answer({ completed: false }),
      {},
      holds("technical", "unattributed"),
    ],
    ["takes a Technical hold for any other result", answer(), {}, holds("technical")],
  ];
  for (const [name, given, context, expected] of rows) {
    it(name, () => assert.deepEqual(outcomeOf(given, context), expected));
  }

  it("leaves a result that needs no evidence to the caller", () => {
    assert.equal(evidenceRunFacts({ state: "not-in-force" }), null);
  });
});

describe("how an answer releases a Claim", () => {
  const AS = ["paused", "stopped", "expired", "held"];
  const done = { reason: "done", cancel: false };
  const rows = [
    ["leaves it while the run is not known to go on", waiting(), {}, () => null],
    ["leaves it when the task was not reached", undefined, {}, () => null],
    [
      "releases it as today while the run goes on",
      waiting({ running: true }),
      {},
      (as) => ({ reason: as, cancel: true }),
    ],
    ["releases a completed audit done", answer(), {}, () => done],
    [
      "releases it done and cancels it when nothing shows",
      answer({ completed: null }),
      {},
      () => ({ reason: "done", cancel: true }),
    ],
    ["releases a completed audit done after a pause", answer(), { ended: true }, () => done],
    [
      "releases as today when ended on purpose and nothing shows",
      answer({ completed: null }),
      { ended: true },
      (as) => ({ reason: as, cancel: true }),
    ],
    [
      "releases a run that did not complete as today",
      answer({ completed: false }),
      {},
      (as) => ({ reason: as, cancel: true }),
    ],
    [
      "releases done past its time once the note is there",
      waiting({ overdue: true }),
      { unreadNoted: true },
      () => ({ reason: "done", cancel: true }),
    ],
    [
      "releases as today where no evidence is needed",
      { state: "not-in-force" },
      {},
      (as) => ({ reason: as, cancel: true }),
    ],
  ];
  for (const [name, given, context, expected] of rows) {
    it(name, () => {
      for (const as of AS) {
        assert.deepEqual(evidenceRelease(given, { ...context, as }), expected(as), as);
      }
    });
  }
});
