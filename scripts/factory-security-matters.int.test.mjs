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
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";
import { renderRefusalComment } from "../cli/src/factory/sweep/refusal-pause.mjs";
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
  NOW,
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
const BETWEEN_SWEEPS = 30 * 60_000;
/**
 * Runs `sweeps` sweeps, half an hour apart, and writes what each one does; returns all their
 * actions. A Claim with no answered status is judged once it has expired.
 */
const settle = (read, engine, evidence, sweeps = 3) => {
  const all = [];
  for (let done = 0; done < sweeps; done += 1) {
    const now = NOW + done * BETWEEN_SWEEPS;
    const actions = run(read, { engine, evidence, now });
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

/** What the sweeps leave on the tracker, but for when a Claim expires. */
const left = (read) => {
  const bodies = read.issues[0].comments.map((c) =>
    c.body.replace(/expires=[0-9T:.-]+Z/, "expires=<time>"),
  );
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
      // Each of the first two sweeps is cut after each of its actions: the second takes the
      // hold that follows an unread note.
      for (const sweeps of [0, 1]) {
        const before = () => {
          const read = task(engine, { released });
          settle(read, engine, evidence, sweeps);
          return read;
        };
        const now = NOW + sweeps * BETWEEN_SWEEPS;
        const actions = run(before(), { engine, evidence, now });
        for (let done = 0; done < actions.length; done += 1) {
          const read = apply(before(), actions.slice(0, done));
          assert.deepEqual(end(read), whole, `sweep ${sweeps}, after ${done} actions`);
        }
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
      const read = task(engine, { found: STATUSES["no audit result"] });
      settle(read, engine, WAIT);
      assert.deepEqual(moves(settle(read, engine, PASS)), ["ready-to-merge"]);
      assert.deepEqual(left(read).records, []);
    });

    it(`past the time, it ends the holds once the label is off, on the ${engine} engine`, () => {
      const read = task(engine, { found: STATUSES["no audit result"] });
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
            read.statuses[HEAD].push({ ...status("success", "passed"), context: "factory/review" });
            const all = [];
            const steps = [
              [first, HEAD],
              [second, OTHER_HEAD],
              [second, HEAD],
              [first, HEAD],
            ];
            // The evidence is waited for until the last step, so no label freezes the task
            // before each change of the policy has reached the judgement.
            for (const [at, [policy, head]] of steps.entries()) {
              read.issues[0].pulls[0].head = head;
              read.statuses[head] ??= read.statuses[HEAD].filter(
                (s) => s.context !== SECURITY_CONTEXT,
              );
              for (let sweeps = 0; sweeps < 2; sweeps += 1) {
                const evidence = at === steps.length - 1 ? NEITHER : WAIT;
                const actions = run(read, { engine, evidence, policy });
                if (policy === "unreadable") assert.deepEqual(starts(actions), []);
                all.push(...actions);
                apply(read, actions);
              }
            }
            // The Claim is in force by its third line, whatever the policy says now.
            assert.ok(!moves(all).includes("ready-to-merge"));
            const audits = all.filter((a) => a.type === "claim" && a.claim.stage === "security");
            const on = (head) => audits.filter((a) => a.body.includes(head)).length;
            assert.deepEqual([on(OTHER_HEAD), on(HEAD)], [second === "unreadable" ? 0 : 1, 0]);
            const held = all.flatMap(
              (a) => /^<!-- factory:hold v=1 kind=(\w+) .*head=a/.exec(a.body ?? "")?.[1] ?? [],
            );
            assert.deepEqual(held, first === "unreadable" ? [] : ["delivery", "unattributed"]);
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
  "a refusal comment": (engine) =>
    renderRefusalComment({ stage: "security", claim: "s2", value: "advisories-token", engine }),
  "an unread note": () => `${noteMarker("security-unread-s2")}\nMade up.`,
  "a standing hold record": () =>
    renderHoldRecord({ kind: "unattributed", claim: "s2", head: HEAD, pull: 9 }),
  "an ended hold record": () =>
    renderHoldRecord({ kind: "delivery", claim: "s2", head: HEAD, pull: 9, ended: true }),
  "a Claim of the other engine": (engine) =>
    claimOf(other(engine), { released: null }).body.replace("claim=s2", "claim=x9"),
};
const BY_ANYONE_ELSE = { "a stranger": { author: STRANGER }, "an editor": { editor: STRANGER } };
/** Who the other engine's Claim is written by: its Workflow engine is one fixed identity. */
const writerFor = (engine) => (engine === "workflow" ? "owner" : BOT);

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
              // An edited Claim is one that a writer wrote.
              const author = what === "a Claim of the other engine" ? writerFor(engine) : BOT;
              assert.deepEqual(
                under([comment(body(engine), { author, ...by })]),
                under([]),
                evidence.state,
              );
            }
          }
        });
      }
    }

    const audits = (actions) =>
      actions.filter((a) => a.type === "claim" && a.claim.stage === "security");
    const bare = (extra = []) =>
      tracker(engine, { kinds: [], claimed: null, extra, reviewed: true });

    it(`the engine's own refusal comment changes the plan, on the ${engine} engine`, () => {
      const under = (extra) =>
        writes(run(tracker(engine, { kinds: [], claimed: { released: null }, extra }), { engine }));
      const own = comment(FORGED["a refusal comment"](engine));
      assert.notDeepEqual(under([own]), under([]));
    });

    for (const [who, by] of Object.entries(BY_ANYONE_ELSE)) {
      it(`the other engine's Claim alone, by ${who}, on the ${engine} engine`, () => {
        const claimed = claimOf(other(engine), { released: null });
        const plan = (extra) => writes(run(bare(extra), { engine }));
        const written = { ...claimed, id: 50, author: writerFor(engine) };
        // The unedited one, by a writer, stops the start.
        assert.equal(audits(plan([written])).length, 0);
        const got = plan([{ ...written, ...by }]);
        assert.deepEqual(got, plan([]));
        assert.equal(audits(got).length, 1);
      });
    }

    it(`a passed on a head without a Claim starts one audit, on the ${engine} engine`, () => {
      for (const creator of [BOT, STRANGER]) {
        const read = bare();
        read.statuses[HEAD].unshift(status("success", "passed", { creator }));
        const all = settle(read, engine, WAIT);
        assert.deepEqual([moves(all), audits(all).length], [[], 1], creator);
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

describe("seven tasks in one whole sweep", () => {
  const numbers = [11, 12, 13, 14, 15, 16, 17];
  /** Seven held-for-evidence tasks in `checking`, each with its own build and security Claim. */
  const seven = () => {
    const read = tracker("workflow", { kinds: [], claimed: { released: "done" } });
    const [one] = read.issues;
    read.issues = numbers.map((number) => {
      const issue = structuredClone(one);
      issue.number = number;
      issue.comments = issue.comments.map((c) => ({
        ...c,
        id: number * 100 + c.id,
        body: c.body.replaceAll("claim=s2", `claim=s${number}`).replaceAll("b7", `b${number}`),
      }));
      issue.pulls = issue.pulls.map((p) => ({
        ...p,
        number: number + 100,
        branch: p.branch.replace("/7/", `/${number}/`),
      }));
      return issue;
    });
    read.statuses[HEAD].push({ ...read.statuses[HEAD][0], context: "factory/review" });
    read.statuses[HEAD].unshift(status("failure", "no audit result", { targetUrl: undefined }));
    return read;
  };
  /** One sweep as the shell makes it, over the shell's own choice of whom to read. */
  const sweepAll = (read, now) => {
    const engine = { name: "workflow", identity: BOT };
    const ctx = (answers) => ({
      engine,
      run: "1001",
      nonce: (issue, attempt) => `n${issue}a${attempt}`,
      capabilities: {
        securityEvidence: { policy: "confidential", records: [], ...(answers && { answers }) },
      },
    });
    const given = { read, config: { max_running: 20 }, killSwitch: "true", now };
    const first = sweep({ ...given, ctx: ctx() });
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
    const asks = first.filter((a) => a.type === "ask-evidence");
    assert.equal(asks.length, 7);
    const capability = { policy: "confidential", records: [] };
    const { answers } = reads.answered(capability, { asks, read, now });
    return { answers, actions: sweep({ ...given, ctx: ctx(answers) }) };
  };

  it("judges five and writes nothing that depends on the evidence for the other two", () => {
    const turns = new Map(numbers.map((issue) => [issue, 0]));
    for (let start = 0; start < 30; start += 1) {
      const { answers, actions } = sweepAll(seven(), NOW + start * MINUTE);
      const judgedNow = Object.keys(answers).map(Number);
      assert.equal(judgedNow.length, 5);
      for (const issue of numbers) {
        const moved = actions.filter(
          (a) => a.issue === issue && !["notice", "ask-evidence"].includes(a.type),
        );
        const types = moved.map((a) => a.type);
        if (judgedNow.includes(issue)) {
          turns.set(issue, turns.get(issue) + 1);
          assert.ok(types.includes("set-state"), `${issue}: ${types}`);
        } else {
          assert.deepEqual(types, [], String(issue));
        }
      }
    }
    assert.ok(Math.min(...turns.values()) >= 10, JSON.stringify([...turns]));
  });
});
