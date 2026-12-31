// The evidence function over the real host reader: a Host run record and a
// receipt in a temporary folder, as the engine and the publisher's account
// write them. Integration: it writes outside the repository. Every id, commit
// and digest is made up.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { describe, it } from "node:test";

import { createExecutionAuthority } from "../cli/src/factory/security/attribution.mjs";
import { createSecurityEvidence } from "../cli/src/factory/security/evidence.mjs";
import { readHostRun } from "../cli/src/factory/security/host-run.mjs";
import { AT, CREATED, EXPIRES } from "./execution-authority-fixtures.mjs";
import {
  ARCHIVE,
  BASE,
  DESTINATION,
  HEAD,
  ISSUE,
  lookOf,
  makeHost,
  NONCE,
  SOURCE,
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

/** The judgement of the host's one run, with the package check's result `checked`. */
function judged(made, { checked = { archive: { sha256: ARCHIVE } } } = {}) {
  return evidence(
    {
      gh: () => assert.fail("GitHub is not asked"),
      wait: () => {},
      reads: {},
      now: AT + 60_000,
      log: () => {},
      host: {
        read: (given) => readHostRun(given, { look: lookOf(made) }),
        recorded: () => true,
        running: () => false,
        stateDir: made.input.stateDir,
        settings: made.input.host,
        checked,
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
  executed: null,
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

  it("shows the delivery and no pass without a package check", (t) => {
    assert.deepEqual(judged(makeHost(t), { checked: null }), {
      ...PASS,
      authority: "unattributed",
      result: "no-pass",
      reason: "execution-mismatch",
    });
  });
});
