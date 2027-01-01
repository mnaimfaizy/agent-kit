// What must hold across every case of a security run's evidence: no move without
// proof, no interruption that a later sweep does not finish, late evidence, the
// turns of many tasks, label reconciliation, a policy that changes, and forged
// input. Generated: each row of the sweep's table with each status, engine and
// state of the Claim. The core is given made-up answers; nothing reaches a network.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { securityEvidence } from "../cli/src/factory/security/evidence.mjs";
import { createTrustedReads } from "../cli/src/factory/security/trusted-reads.mjs";
import { evidenceReadsOf } from "../cli/src/factory/sweep/evidence-reads.mjs";
import { renderHoldRecord } from "../cli/src/factory/sweep/security-hold.mjs";
import { noteMarker } from "../cli/src/factory/sweep/markers.mjs";
import { deliveryIdentity } from "../cli/src/security/delivery-identity.mjs";
import {
  apply,
  BOT,
  claimOf,
  FOREIGN,
  HEAD,
  HELD,
  judged,
  NEITHER,
  NO_RECEIPT,
  NOT_IN_FORCE,
  OTHER_HEAD,
  OVERDUE,
  PASS,
  PAUSED,
  run,
  total,
  tracker,
  WAIT,
} from "./factory-security-tracker-fixtures.mjs";
import * as authority from "./execution-authority-fixtures.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";
import { policyText } from "./reporting-eligibility-fixtures.mjs";
import { APPROVAL_AT, approvalBytes, fileAnswer, POLICY_AT } from "./trusted-reads-fixtures.mjs";
import * as workflow from "./workflow-run-fixtures.mjs";

const ENGINES = ["workflow", "orchestrate"];
const STRANGER = "stranger";

const status = (state, description, extra = {}) => ({
  context: SECURITY_CONTEXT,
  state,
  description,
  creator: BOT,
  createdAt: "2026-12-02T09:30:00Z",
  targetUrl: "https://github.com/o/r/issues/7#s2",
  ...extra,
});
const STATUSES = {
  "no status": null,
  "its own passed": status("success", "passed"),
  "the passed of another Claim": status("success", "passed", {
    targetUrl: "https://github.com/o/r/issues/7#s9",
  }),
  "an old passed that names no Claim": status("success", "passed", {
    targetUrl: undefined,
    createdAt: "2026-12-02T08:00:00Z",
  }),
  "a passed by a stranger": status("success", "passed", { creator: STRANGER }),
  "no audit result": status("failure", "no audit result"),
  "held for a maintainer": status("failure", "held for a maintainer"),
  "an error": status("error", "made-up"),
};
const EVIDENCE = {
  "a wait": WAIT,
  "a wait past its time": OVERDUE,
  "a task not reached": null,
  "a pass": PASS,
  "no receipt": NO_RECEIPT,
  "a foreign result": FOREIGN,
  neither: NEITHER,
  "nothing that shows completion": judged({ completed: null, result: "pass" }),
  "a held report": HELD,
  "a run that did not complete": judged({ completed: false, delivery: "unconfirmed" }),
  "a pass of a run that did not complete": judged({ completed: false, result: "pass" }),
  "any other result": judged(),
};
const CLAIMS = { "a live Claim": null, "a released Claim": "done", "a paused Claim": "paused" };

/** One task in `checking` with one security Claim and `found` as its security status. */
const task = (engine, { released = null, found, timeline, extra = [], third } = {}) => {
  const read = tracker(engine, {
    kinds: [],
    claimed: { released, ...(third === false ? { third } : {}) },
    extra,
    timeline,
  });
  if (found) read.statuses[HEAD].unshift(structuredClone(found));
  return read;
};
const moves = (actions) => actions.filter((a) => a.type === "set-state").map((a) => a.to);
const starts = (actions) => actions.filter((a) => ["claim", "start-stage"].includes(a.type));
/** Runs `sweeps` sweeps and writes what each one does; returns all their actions. */
const settle = (read, engine, evidence, sweeps = 3) => {
  const all = [];
  for (let done = 0; done < sweeps; done += 1) {
    const actions = run(read, { engine, evidence });
    all.push(...actions);
    apply(read, actions);
  }
  return all;
};

/** Every case of the table, on both engines. */
function* cases() {
  for (const engine of ENGINES) {
    for (const [claim, released] of Object.entries(CLAIMS)) {
      for (const [row, evidence] of Object.entries(EVIDENCE)) {
        yield { engine, claim, released, row, evidence };
      }
    }
  }
}
const nameOf = ({ engine, claim, row }) => `${engine}, ${claim}, ${row}`;

describe("no move to ready-to-merge without proof", () => {
  for (const given of cases()) {
    it(`only a pass moves it: ${nameOf(given)}`, () => {
      const { engine, released, evidence } = given;
      for (const [name, found] of Object.entries(STATUSES)) {
        const read = task(engine, { released, found });
        const moved = moves(settle(read, engine, evidence, 4)).includes("ready-to-merge");
        assert.equal(moved, evidence === PASS, name);
      }
    });
  }
});

describe("a task that was not reached", () => {
  for (const engine of ENGINES) {
    it(`has no write that depends on the evidence, on the ${engine} engine`, () => {
      for (const [name, found] of Object.entries(STATUSES)) {
        // A live Claim is left, and no record, note, request, pass or move is written.
        const actions = settle(task(engine, { found }), engine, null);
        const written = actions.filter((a) => !["ask-evidence", "notice"].includes(a.type));
        assert.deepEqual(written, [], name);
      }
    });
  }
});

/** What the sweeps leave on the tracker. */
const left = (read) => {
  const bodies = read.issues[0].comments.map((c) => c.body);
  const of = (pattern) => bodies.flatMap((b) => pattern.exec(b)?.[0] ?? []).sort();
  return {
    labels: [...read.issues[0].labels].sort(),
    claims: of(/^<!-- factory:claim v=1 [^>]*-->/),
    records: of(/^<!-- factory:hold [^>]*-->/),
    notes: of(/^<!-- factory:note [^>]*-->/),
    requests: bodies.filter((b) => b.startsWith("<!-- factory:decision-request")).length,
    passes: read.statuses[HEAD].filter((s) => s.context === SECURITY_CONTEXT).length,
  };
};

describe("a sweep that stops after any action is finished by the next", () => {
  for (const given of cases()) {
    it(nameOf(given), () => {
      const { engine, released, evidence } = given;
      const end = (read) => {
        settle(read, engine, evidence);
        return left(read);
      };
      const whole = end(task(engine, { released }));
      for (const list of [whole.records, whole.notes]) {
        assert.equal(new Set(list).size, list.length);
      }
      assert.ok(whole.requests <= 1);
      const actions = run(task(engine, { released }), { engine, evidence });
      for (let done = 0; done < actions.length; done += 1) {
        // The Decision Request and its move are no part of these writes.
        const types = actions.slice(0, done).map((a) => a.type);
        if (types.includes("post-decision-request") && !types.includes("set-state")) continue;
        const read = apply(task(engine, { released }), actions.slice(0, done));
        assert.deepEqual(end(read), whole, `after ${done} actions`);
      }
    });
  }
});

describe("label reconciliation undoes no move of the sweep", () => {
  for (const given of cases()) {
    it(nameOf(given), () => {
      const { engine, released, evidence } = given;
      const actions = settle(task(engine, { released, timeline: true }), engine, evidence, 4);
      assert.deepEqual(
        actions.filter((a) => a.type === "revert-label" || a.code === "mover-unreadable"),
        [],
      );
    });
  }
});

describe("late evidence", () => {
  for (const engine of ENGINES) {
    it(`in time, it moves the task with no hold, on the ${engine} engine`, () => {
      const read = task(engine);
      settle(read, engine, WAIT);
      assert.deepEqual(moves(settle(read, engine, PASS)), ["ready-to-merge"]);
      assert.deepEqual(left(read).records, []);
    });

    it(`past the time, it ends the holds once the label is off, on the ${engine} engine`, () => {
      const read = task(engine);
      settle(read, engine, OVERDUE);
      assert.equal(left(read).records.length, 2);
      // Nothing changes while the label is on.
      assert.deepEqual(moves(settle(read, engine, PASS)), []);
      read.issues[0].labels = read.issues[0].labels.filter((l) => l !== PAUSED);
      assert.deepEqual(moves(settle(read, engine, PASS)), ["ready-to-merge"]);
      assert.ok(left(read).records.every((r) => r.includes(" ended=1 ")));
    });
  }
});

const POLICIES = ["absent", "private", "confidential", "unreadable"];

describe("a policy that changes, with a head that goes away and comes back", () => {
  for (const engine of ENGINES) {
    for (const first of POLICIES) {
      for (const second of POLICIES) {
        it(`${first} then ${second}, on the ${engine} engine`, () => {
          for (const released of Object.values(CLAIMS)) {
            const read = task(engine, { released, found: STATUSES["its own passed"] });
            const all = [];
            for (const [policy, head] of [
              [first, HEAD],
              [second, OTHER_HEAD],
              [second, HEAD],
              [first, HEAD],
            ]) {
              read.issues[0].pulls[0].head = head;
              read.statuses[head] ??= [read.statuses[HEAD].find((s) => s.context === "factory/qa")];
              const evidence = policy === "unreadable" ? null : NEITHER;
              for (let sweeps = 0; sweeps < 2; sweeps += 1) {
                const actions = run(read, { engine, evidence, policy });
                all.push(...actions);
                apply(
                  read,
                  actions.filter((a) => a.type !== "start-stage"),
                );
              }
            }
            // The Claim is in force by its third line, whatever the policy says now.
            assert.ok(!moves(all).includes("ready-to-merge"));
            const audits = all.filter(
              (a) => a.type === "claim" && a.claim.stage === "security" && a.body.includes(HEAD),
            );
            assert.deepEqual(audits, []);
          }
        });
      }
    }
  }
});

const comment = (body, extra) => ({
  id: 50,
  author: BOT,
  createdAt: "2026-12-02T09:45:00Z",
  body,
  ...extra,
});
const other = (engine) => (engine === "workflow" ? "orchestrate" : "workflow");
const FORGED = {
  "an ending note": () => `${noteMarker("security-ending-paused-s2")}\nMade up.`,
  "an unread note": () => `${noteMarker("security-unread-s2")}\nMade up.`,
  "a standing hold record": () =>
    renderHoldRecord({ kind: "unattributed", claim: "s2", head: HEAD, pull: 9 }),
  "an ended hold record": () =>
    renderHoldRecord({ kind: "delivery", claim: "s2", head: HEAD, pull: 9, ended: true }),
  "a Claim of the other engine": (engine) =>
    claimOf(other(engine), { released: null }).body.replace("claim=s2", "claim=x9"),
};
const BY_ANYONE_ELSE = { "a stranger": { author: STRANGER }, "an editor": { editor: STRANGER } };

describe("forged input changes nothing", () => {
  const writes = (actions) => actions.filter((a) => !["notice", "ask-evidence"].includes(a.type));
  for (const engine of ENGINES) {
    for (const [what, body] of Object.entries(FORGED)) {
      for (const [who, by] of Object.entries(BY_ANYONE_ELSE)) {
        it(`${what} by ${who}, on the ${engine} engine`, () => {
          for (const [kinds, released] of [
            [["delivery"], "held"],
            [[], "held"],
            [[], null],
          ]) {
            for (const evidence of [OVERDUE, NO_RECEIPT, PASS, WAIT]) {
              const under = (extra) => {
                const read = tracker(engine, { kinds, claimed: { released }, extra });
                return writes(run(read, { engine, evidence }));
              };
              assert.deepEqual(under([comment(body(engine), by)]), under([]), evidence.state);
            }
          }
        });
      }
    }

    it(`a passed on a head without a Claim, on the ${engine} engine`, () => {
      for (const creator of [BOT, STRANGER]) {
        const read = tracker(engine, { kinds: [] });
        read.issues[0].comments = read.issues[0].comments.filter((c) => c.id !== total.id);
        read.issues[0].comments.splice(1);
        read.statuses[HEAD].unshift(status("success", "passed", { creator }));
        assert.deepEqual(moves(settle(read, engine, null)), [], creator);
      }
    });

    it(`a refusal by a stranger, on the ${engine} engine`, () => {
      const refusal = status("error", refusalDescription("advisories-token"), {
        creator: STRANGER,
      });
      for (const evidence of [WAIT, NOT_IN_FORCE, judged({ executed: false })]) {
        const under = (found) => writes(run(task(engine, { found }), { engine, evidence }));
        assert.deepEqual(under(refusal), under(null));
      }
    });
  }
});

const TWO_HOURS = 2 * 3_600_000;
const MINUTE = 60_000;

/** The evidence function's answer about the made-up workflow run, read at `now`. */
function judgedAt(state, now, { recordUnread = false } = {}) {
  const given = workflow.input();
  const { runs, history, approvals } = state;
  const atCommit = Object.fromEntries(
    Object.entries({ ...approvals, main: workflow.WORKFLOW_AT }).map(([ref, release]) => [
      ref,
      {
        [APPROVAL_AT]: approvalBytes(release),
        [POLICY_AT]: policyText("workflow", { destination: { id: workflow.DESTINATION } }),
      },
    ]),
  );
  const standIn = createStandIn({
    repo: given.repository,
    id: workflow.SOURCE,
    runs,
    history,
    nowIso: new Date(authority.CREATED).toISOString(),
    onCall: ({ target }) =>
      recordUnread && target.includes("/actions/")
        ? { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 500)" }
        : fileAnswer(atCommit, target),
  });
  const deps = { gh: standIn.gh, wait: () => {} };
  const answer = securityEvidence(
    { ...deps, reads: createTrustedReads(deps, given.repository), now, log: () => {} },
    {
      repository: given.repository,
      source: workflow.SOURCE,
      branch: "main",
      issue: workflow.ISSUE,
      claim: given.claim,
      body: [
        "<!-- factory:claim -->",
        `<!-- factory:claim-head v=1 head=${authority.HEAD} -->`,
        `<!-- factory:claim-delivery v=1 confidential base=${authority.BASE} -->`,
      ].join("\n"),
      head: authority.HEAD,
      status: { targetUrl: `https://example.invalid/r#${authority.NONCE}` },
      policy: { state: "confidential", destination: workflow.DESTINATION },
      carry: null,
    },
  );
  assert.deepEqual(standIn.unknown, []);
  return answer;
}

/** The made-up run with its receipt, or without one. */
const withReceipt = (there) => {
  const state = workflow.world();
  const jobs = state.run.jobs[1];
  const at = jobs.findIndex((one) => one.name === workflow.receiptName);
  if (!there) {
    jobs.splice(at, 1);
    return state;
  }
  const delivery = deliveryIdentity(
    {
      version: 1,
      source: workflow.SOURCE,
      mode: "pr",
      head: authority.HEAD,
      base: authority.BASE,
      execution: `workflow:${workflow.SOURCE}:${workflow.RUN}`,
    },
    workflow.DESTINATION,
  );
  jobs[at].name =
    `${workflow.AUDITS_BY} / factory-receipt ${delivery} ${workflow.DESTINATION} 1766000000000`;
  return state;
};

describe("a record or a receipt a minute before and after the two hours", () => {
  const end = workflow.ENDED + TWO_HOURS;

  it("a receipt is confirmed either side, and its absence is waited for only before", () => {
    for (const now of [end - MINUTE, end + MINUTE]) {
      assert.equal(judgedAt(withReceipt(true), now).delivery, "confirmed");
    }
    assert.equal(judgedAt(withReceipt(false), end - MINUTE).state, "wait");
    const late = judgedAt(withReceipt(false), end + MINUTE);
    assert.deepEqual([late.state, late.delivery], ["judged", "unconfirmed"]);
  });

  it("an unread record is past its time only after, and is used when it is read later", () => {
    const until = Date.parse(workflow.input().claim.expires) + TWO_HOURS;
    for (const [now, overdue] of [
      [until - MINUTE, false],
      [until + MINUTE, true],
    ]) {
      const answer = judgedAt(withReceipt(true), now, { recordUnread: true });
      assert.deepEqual([answer.state, answer.overdue], ["wait", overdue]);
      assert.equal(judgedAt(withReceipt(true), now).delivery, "confirmed");
    }
  });
});

describe("six and more tasks", () => {
  it("each gets its turn over the start times, five judged in each sweep", () => {
    const numbers = [11, 12, 13, 14, 15, 16, 17];
    const engine = { name: "workflow", identity: BOT };
    const reads = evidenceReadsOf({
      policy: "confidential",
      gh: () => assert.fail("the evidence is made up"),
      wait: () => {},
      slug: "o/r",
      tracker: { repository: () => ({ id: 1, defaultBranch: "main" }) },
      engine,
      evidence: () => PASS,
      log: () => {},
    });
    const asks = numbers.map((issue) => ({
      issue,
      look: false,
      older: false,
      authors: [],
      task: { state: "checking", policy: "confidential" },
      claim: {
        claim: `s${issue}`,
        value: { engine: "workflow", claim: `s${issue}` },
        head: HEAD,
        local: false,
      },
    }));
    const turns = new Map(numbers.map((issue) => [issue, 0]));
    for (let start = 0; start < 60; start += 1) {
      const now = Date.parse("2026-12-02T10:00:00Z") + start * MINUTE;
      const capability = { policy: "confidential", records: [] };
      const { answers } = reads.answered(capability, { asks, read: { issues: [] }, now });
      assert.equal(Object.keys(answers).length, 5);
      for (const issue of Object.keys(answers)) {
        turns.set(Number(issue), turns.get(Number(issue)) + 1);
      }
    }
    assert.ok(Math.min(...turns.values()) >= 20, JSON.stringify([...turns]));
  });
});
