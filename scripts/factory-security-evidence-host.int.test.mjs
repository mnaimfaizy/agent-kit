// The evidence function over the real host reader: a Host run record and a
// receipt in a temporary folder, as the engine and the publisher's account
// write them. Integration: it writes outside the repository. Every id, commit
// and digest is made up.

import assert from "node:assert/strict";
import fs, { rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { describe, it } from "node:test";

import { createExecutionAuthority } from "../cli/src/factory/security/attribution.mjs";
import { createSecurityEvidence } from "../cli/src/factory/security/evidence.mjs";
import { readHostRun } from "../cli/src/factory/security/host-run.mjs";
import { AT, CREATED, EXPIRES } from "./execution-authority-fixtures.mjs";
import {
  BASE,
  DESTINATION,
  HEAD,
  ISSUE,
  lookOf,
  makeHost,
  NONCE,
  noteOf,
  receiptOf,
  SOURCE,
  SPOILS,
} from "./host-run-fixtures.mjs";

const evidence = createSecurityEvidence({
  judge: createExecutionAuthority({ shown: ["orchestrate"] }),
});
const iso = (ms) => new Date(ms).toISOString();
const BODY = [
  "<!-- factory:claim -->",
  `<!-- factory:claim-head v=1 head=${HEAD} -->`,
  `<!-- factory:claim-delivery v=1 confidential base=${BASE} -->`,
  "Factory claim.",
].join("\n");

const TWO_HOURS = 2 * 60 * 60 * 1000;

/** The judgement of the host's one run, `now` after it ended. */
function judged(made, { now = AT + 60_000, look = {} } = {}) {
  return evidence(
    {
      gh: () => assert.fail("GitHub is not asked"),
      wait: () => {},
      reads: {},
      now,
      log: () => {},
      host: {
        read: (given) => readHostRun(given, { look: lookOf(made, look) }),
        recorded: () => true,
        running: () => false,
        stateDir: made.input.stateDir,
        settings: made.input.host,
      },
    },
    {
      repository: "o/r",
      source: SOURCE,
      branch: "main",
      issue: ISSUE,
      claim: {
        engine: "orchestrate",
        claim: NONCE,
        stage: "security",
        attempt: 1,
        run: `orc-${NONCE}`,
        createdAt: iso(CREATED),
        expires: iso(EXPIRES),
        commentId: 5,
      },
      body: BODY,
      head: HEAD,
      status: { targetUrl: `https://example.invalid/r#${NONCE}` },
      policy: { state: "confidential", destination: DESTINATION },
      carry: null,
    },
  );
}

const PASS = {
  state: "judged",
  authority: "attributed",
  delivery: "confirmed",
  completed: true,
  executed: true,
  result: "pass",
  reason: "progress",
};

describe("the function over the host reader", () => {
  for (const [label, given, expected] of [
    ["a clean run", {}, {}],
    ["a held run", { word: "held" }, { result: "held" }],
    ["an incomplete run", { word: "incomplete" }, { result: "no-pass" }],
    [
      "a cancelled run",
      { record: { state: "cancelled", cancelled: true, word: undefined } },
      { authority: "unattributed", completed: false, result: "no-pass", reason: "not-completed" },
    ],
  ]) {
    it(`judges ${label}`, (t) => {
      assert.deepEqual(judged(makeHost(t, given)), { ...PASS, ...expected });
    });
  }

  it("is final without a record", (t) => {
    const made = makeHost(t);
    rmSync(made.recordPath);
    const answer = judged(made);
    assert.deepEqual(
      [answer.result, answer.completed, answer.reason],
      ["no-pass", null, "record-missing"],
    );
  });

  it("finds a run without a receipt, as `no-pass`", (t) => {
    const made = makeHost(t);
    rmSync(made.receiptPath);
    rmSync(made.notePath);
    assert.deepEqual(judged(made).state, "wait");
    const answer = judged(made, { now: AT + TWO_HOURS });
    assert.deepEqual(
      [answer.delivery, answer.completed, answer.result],
      ["unconfirmed", true, "no-pass"],
    );
  });
});

/** What a delivered run is judged to be when nothing proves the archive. */
const UNPROVEN = {
  ...PASS,
  authority: "unattributed",
  result: "no-pass",
  reason: "execution-mismatch",
};

describe("a delivered run whose archive is not proven", () => {
  for (const [what, spoil] of Object.entries(SPOILS)) {
    it(`${what}: waited for two hours, and then no pass`, (t) => {
      const made = makeHost(t);
      spoil(made);
      const waits = { state: "wait", running: false, reached: true, overdue: false };
      assert.deepEqual(judged(made), waits);
      assert.deepEqual(judged(made, { now: AT + TWO_HOURS - 1 }), waits);
      assert.deepEqual(judged(made, { now: AT + TWO_HOURS }), UNPROVEN);
    });
  }

  it("a note of another account", (t) => {
    const made = makeHost(t);
    const look = { [made.notePath]: { uid: process.getuid() } };
    assert.deepEqual(judged(made, { look, now: AT + TWO_HOURS }), UNPROVEN);
  });

  it("never gets `progress` when the run did not complete", (t) => {
    const record = { state: "cancelled", cancelled: true, word: undefined, package: undefined };
    for (const now of [AT + 60_000, AT + TWO_HOURS]) {
      const answer = judged(makeHost(t, { record }), { now });
      assert.deepEqual([answer.result, answer.completed], ["no-pass", false]);
      assert.notEqual(answer.reason, "progress");
    }
  });
});

describe("a receipt that arrives while the reader works", () => {
  const NOTES = { "a note that says failed": "failed", "no note": null, "a good note": "passed" };
  /** Writes the note, if any, and then the receipt, as the publisher's account does. */
  const arrive = (made, after) => {
    if (after !== null) made.note(noteOf({ after }));
    made.receipt(receiptOf());
  };
  /** Runs `step` once, right before or right after the reader looks for the receipt. */
  function atTheLook(made, when, step, judge) {
    const real = fs.lstatSync;
    let isDone = false;
    fs.lstatSync = (path, ...rest) => {
      if (isDone || path !== made.receiptPath) return real(path, ...rest);
      isDone = true;
      if (when === "before") step();
      try {
        return real(path, ...rest);
      } finally {
        if (when === "after") step();
      }
    };
    syncBuiltinESMExports();
    try {
      return judge();
    } finally {
      fs.lstatSync = real;
      syncBuiltinESMExports();
      assert.ok(isDone, "the reader looked for the receipt");
    }
  }
  for (const [what, after] of Object.entries(NOTES)) {
    for (const when of ["before", "after"]) {
      it(`with ${what}, ${when} its look: \`pass\` only for a good note that it saw`, (t) => {
        const made = makeHost(t);
        rmSync(made.receiptPath);
        rmSync(made.notePath);
        const step = () => arrive(made, after);
        const answer = atTheLook(made, when, step, () => judged(made));
        if (when === "before" && after === "passed") assert.deepEqual(answer, PASS);
        else assert.equal(answer.state, "wait");
        // And the next look, long after the run, says what the note says.
        const later = judged(made, { now: AT + TWO_HOURS });
        assert.equal(later.result, after === "passed" ? "pass" : "no-pass");
      });
    }
  }
});
