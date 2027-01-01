// How a Delivery and an Unattributed hold end: the look once a person has taken
// the label off, the ended record, and the texts. The core is given made-up
// answers and its actions are applied to a made-up tracker.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import {
  holdRecordsOf,
  parseHoldRecord,
  renderHoldRecord,
  renderSecurityClaimComment,
  standingHolds,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const OWNER = "owner";
const HEAD = "a".repeat(40);
const OTHER_HEAD = "c3".repeat(20);
const BASE = "b2".repeat(20);
const FIXTURE = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/factory/sweep/checking-with-no-checks-starts-qa-and-security.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const NOW = Date.parse(FIXTURE.now);
const PAUSED = "factory:paused";

const claimOf = (engine, { released = "held", head = HEAD, third = true } = {}) => {
  let body = renderSecurityClaimComment(
    {
      engine,
      claim: "s2",
      stage: "security",
      attempt: 1,
      run: "900",
      expires: "2026-12-02T11:00:00Z",
    },
    head,
  );
  if (third) body = withClaimBase(body, BASE);
  if (released) body = releaseClaimBody(body, released);
  return { id: 2, author: BOT, createdAt: "2026-12-02T09:00:00Z", body };
};
// A known total, so that no Usage hold is taken beside the ones under test.
const total = {
  id: 3,
  author: BOT,
  createdAt: "2026-12-02T09:10:00Z",
  body: renderReleaseComment({
    claim: "s2",
    stage: "security",
    attempt: 1,
    outcome: "done",
    tokens: 100,
  }),
};
const record = (kind, { id, engine = "workflow", head = HEAD, ended } = {}) => ({
  id: id ?? { delivery: 4, unattributed: 5, technical: 6 }[kind],
  author: BOT,
  createdAt: "2026-12-02T09:20:00Z",
  body: renderHoldRecord({ kind, claim: "s2", head, pull: 9, engine, ended }),
});
const stopComment = {
  id: 10,
  author: OWNER,
  createdAt: "2026-12-02T09:50:00Z",
  body: "/agent stop",
};
const qa = (state = "success") => ({
  context: "factory/qa",
  state,
  description: state === "success" ? "passed" : "failed",
  creator: BOT,
  createdAt: "2026-12-02T09:30:00Z",
});

const judged = (given = {}) => ({
  state: "judged",
  authority: "attributed",
  delivery: "confirmed",
  completed: true,
  executed: true,
  result: "no-pass",
  reason: "made-up",
  ...given,
});
const PASS = judged({ result: "pass" });
const HELD = judged({ result: "held" });
const NO_RECEIPT = judged({ delivery: "unconfirmed", reason: "no-receipt" });
const FOREIGN = judged({ authority: "unattributed", reason: "chain" });
const NEITHER = judged({ delivery: "unconfirmed", authority: "unattributed", reason: "jobs" });
const WAIT = { state: "wait", running: false, reached: true, overdue: false };
const OVERDUE = { ...WAIT, overdue: true };
const NOT_IN_FORCE = { state: "not-in-force" };

/** A made-up tracker: one held task in `checking`, its label taken off. */
function tracker(engine, given = {}) {
  const { kinds = ["delivery", "unattributed"], claimed, extra = [], labels = [] } = given;
  const read = structuredClone(FIXTURE.read);
  const issue = read.issues[0];
  issue.comments[0].body = issue.comments[0].body.replace("engine=workflow", `engine=${engine}`);
  issue.comments.push(
    claimOf(engine, claimed),
    total,
    ...kinds.map((kind) => record(kind, { engine })),
    ...structuredClone(extra),
  );
  if (given.state) issue.labels = [`factory:${given.state}`];
  issue.labels.push(...labels);
  issue.writers = [OWNER];
  read.writers = [OWNER];
  read.statuses = { [HEAD]: [qa()] };
  return read;
}

/** One run of the core; `evidence` answers for the Claim, and `null` is a task not reached. */
function run(read, { engine = "workflow", evidence = WAIT, policy = "confidential" } = {}) {
  const answer = { looked: true, ...(evidence ? { claim: "s2", evidence } : {}) };
  return sweep({
    read,
    config: {},
    killSwitch: "true",
    now: NOW,
    ctx: {
      engine: { name: engine, identity: BOT },
      run: "1001",
      nonce: (issue, attempt) => `n${issue}a${attempt}`,
      capabilities: { securityEvidence: { policy, records: [], answers: { 7: answer } } },
    },
  });
}

/** Writes what the shell would write for each action. */
function apply(read, actions) {
  const issue = read.issues[0];
  let next = Math.max(100, ...issue.comments.map((c) => c.id));
  for (const action of actions) {
    if (["comment", "post-decision-request", "claim"].includes(action.type)) {
      issue.comments.push({
        id: ++next,
        author: BOT,
        createdAt: "2026-12-02T10:00:00Z",
        body: action.body,
      });
    } else if (action.type === "release") {
      const comment = issue.comments.find((c) => c.id === action.commentId);
      comment.body = releaseClaimBody(comment.body, action.reason);
    } else if (action.type === "edit-comment") {
      issue.comments.find((c) => c.id === action.commentId).body = action.body;
    } else if (action.type === "add-label") {
      issue.labels.push(action.label);
    } else if (action.type === "set-state") {
      issue.labels = issue.labels.map((l) =>
        l === `factory:${action.from}` ? `factory:${action.to}` : l,
      );
    } else if (action.type === "write-security-pass") {
      read.statuses[action.head].unshift({
        context: SECURITY_CONTEXT,
        state: "success",
        description: "passed",
        creator: BOT,
        createdAt: "2026-12-02T10:00:00Z",
        targetUrl: "https://github.com/o/r/issues/7#s2",
      });
    } else {
      assert.ok(
        ["cancel-stage", "notice", "ask-evidence"].includes(action.type),
        `the made-up tracker cannot write ${action.type}`,
      );
    }
  }
  return read;
}

const recordsIn = (read) =>
  holdRecordsOf(read.issues[0].comments, (login) => login === BOT).map((r) => [
    r.kind,
    Boolean(r.ended),
  ]);
const movesOf = (actions) => actions.filter((a) => a.type === "set-state").map((a) => a.to);
const labelled = (actions) => actions.some((a) => a.type === "add-label" && a.label === PAUSED);
/** Anything that starts work by itself. */
const startsIn = (actions) => actions.filter((a) => ["claim", "start-stage"].includes(a.type));
const ENDED = [
  ["delivery", true],
  ["unattributed", true],
];
const STANDING = [
  ["delivery", false],
  ["unattributed", false],
];

describe("an ended hold record", () => {
  const H = HEAD;
  const ended = renderHoldRecord({ kind: "delivery", claim: "s2", head: H, pull: 9, ended: true });

  it("carries one more field, last in its marker, and one sentence for the ways out", () => {
    const [marker, ...rest] = ended.split("\n");
    assert.match(marker, / readds=0 ended=1 -->$/);
    assert.match(marker, /^<!-- factory:hold v=1 /);
    assert.match(rest.at(-1), /^The hold has ended[^.]*\.$/);
    assert.deepEqual(parseHoldRecord(ended), {
      kind: "delivery",
      claim: "s2",
      head: H,
      readds: 0,
      ended: true,
    });
    assert.deepEqual(parseHoldRecord(ended.replace(" ended=1", "")), {
      kind: "delivery",
      claim: "s2",
      head: H,
      readds: 0,
    });
  });

  it("is no record for a release that does not know the form", () => {
    // The marker pattern as the releases before this one have it.
    const older =
      /^<!-- factory:hold(?: v=\d+)? kind=(technical|delivery|unattributed|usage) claim=([A-Za-z0-9._:+-]+) head=([0-9a-f]{40}|none) readds=(0|[1-9][0-9]*) -->/;
    assert.equal(older.test(ended), false);
    assert.equal(older.test(ended.replace(" ended=1", "")), true);
  });

  it("is no standing hold", () => {
    const records = [parseHoldRecord(ended), parseHoldRecord(ended.replace(" ended=1", ""))];
    assert.equal(standingHolds(records, { head: H, paused: false }).length, 1);
  });

  it("is no evidence for the engine's label", () => {
    const pausedAgain = (kinds) => {
      const read = tracker("workflow", { kinds: [], extra: kinds, labels: [PAUSED] });
      read.issues[0].timeline = [
        { kind: "labeled", label: "factory:checking", actor: BOT, at: "2026-12-02T08:00:00Z" },
        { kind: "labeled", label: PAUSED, actor: BOT, at: "2026-12-02T09:45:00Z" },
      ];
      return run(read, { evidence: null }).some(
        (a) => a.type === "revert-label" && a.label === PAUSED,
      );
    };
    assert.equal(pausedAgain([record("delivery")]), false);
    assert.equal(pausedAgain([record("delivery", { ended: true })]), true);
  });
});

for (const engine of ["workflow", "orchestrate"]) {
  const sweepOf = (read, evidence, more) => run(read, { engine, evidence, ...more });

  describe(`looking again on the ${engine} engine`, () => {
    it("ends both holds and moves the task on a pass, in the same sweep", () => {
      const read = tracker(engine);
      const actions = sweepOf(read, PASS);
      assert.deepEqual(movesOf(actions), ["ready-to-merge"]);
      assert.ok(actions.some((a) => a.type === "write-security-pass"));
      assert.ok(!labelled(actions));
      assert.deepEqual(startsIn(actions), []);
      assert.deepEqual(recordsIn(apply(read, actions)), ENDED);
      const types = actions.map((a) => a.type);
      assert.ok(types.lastIndexOf("edit-comment") < types.indexOf("set-state"));
    });

    it("gives a held report to a person", () => {
      const read = tracker(engine);
      const actions = sweepOf(read, HELD);
      assert.deepEqual(movesOf(actions), ["needs-decision"]);
      assert.ok(actions.some((a) => a.type === "post-decision-request"));
      assert.deepEqual(recordsIn(apply(read, actions)), ENDED);
    });

    it("takes a Technical hold where the result by rule 6 is one", () => {
      const read = tracker(engine);
      const actions = sweepOf(read, judged());
      assert.ok(labelled(actions));
      assert.deepEqual(movesOf(actions), []);
      assert.deepEqual(recordsIn(apply(read, actions)), [...ENDED, ["technical", false]]);
    });

    it("ends the hold whose own fact is confirmed, and puts the label back for the other", () => {
      for (const [evidence, records] of [
        [
          FOREIGN,
          [
            ["delivery", true],
            ["unattributed", false],
          ],
        ],
        [
          NO_RECEIPT,
          [
            ["delivery", false],
            ["unattributed", true],
          ],
        ],
        [NEITHER, STANDING],
      ]) {
        const read = tracker(engine);
        const actions = sweepOf(read, evidence);
        assert.ok(labelled(actions), evidence.reason);
        assert.deepEqual([movesOf(actions), startsIn(actions)], [[], []]);
        const types = actions.map((a) => a.type);
        assert.ok(types.lastIndexOf("edit-comment") < types.indexOf("add-label"));
        assert.deepEqual(recordsIn(apply(read, actions)), records, evidence.reason);
      }
    });

    for (const [what, evidence] of [
      ["the evidence says wait", WAIT],
      ["the task is not reached", null],
    ]) {
      it(`leaves the label off and moves nothing while ${what}`, () => {
        const read = tracker(engine);
        for (let sweeps = 0; sweeps < 3; sweeps += 1) {
          const actions = sweepOf(read, evidence);
          assert.deepEqual(
            actions.filter((a) => a.type !== "ask-evidence" && a.type !== "notice"),
            [],
          );
          apply(read, actions);
        }
        assert.deepEqual(recordsIn(read), STANDING);
      });
    }

    it("writes the unread note past the wait, and puts the label back in the next sweep", () => {
      const read = tracker(engine);
      const first = sweepOf(read, OVERDUE);
      assert.ok(!labelled(first));
      assert.equal(first.filter((a) => a.type === "comment").length, 1);
      apply(read, first);
      const second = sweepOf(read, OVERDUE);
      assert.ok(labelled(second));
      assert.deepEqual(recordsIn(apply(read, second)), STANDING);
    });

    it("puts the label back at once under a stop that is not answered", () => {
      const read = tracker(engine, { extra: [stopComment] });
      const actions = sweepOf(read, WAIT);
      assert.ok(labelled(actions));
      assert.deepEqual(movesOf(actions), []);
    });

    it("ends the holds under a stop and then answers the stop", () => {
      const read = tracker(engine, { extra: [stopComment] });
      const actions = sweepOf(read, PASS);
      assert.deepEqual(movesOf(actions), ["needs-decision"]);
      assert.deepEqual(recordsIn(apply(read, actions)), ENDED);
    });

    for (const [what, given, evidence] of [
      ["the answer is that nothing is in force", {}, NOT_IN_FORCE],
      ["the pull request has a new head", { claimed: { head: OTHER_HEAD } }, PASS],
      ["the task is in another state", { state: "needs-decision" }, PASS],
    ]) {
      it(`ends no hold and puts the label back where ${what}`, () => {
        const read = tracker(engine, given);
        if (given.claimed) {
          read.issues[0].comments = read.issues[0].comments.map((c) =>
            c.body.startsWith("<!-- factory:hold ")
              ? {
                  ...c,
                  body: c.body.replace(`head=${HEAD}`, `head=${OTHER_HEAD}`),
                }
              : c,
          );
        }
        const actions = sweepOf(read, evidence);
        assert.ok(labelled(actions));
        assert.deepEqual([movesOf(actions), startsIn(actions)], [[], []]);
        assert.deepEqual(recordsIn(apply(read, actions)), STANDING);
      });
    }

    it("ends no hold where the task has no open pull request", () => {
      const read = tracker(engine);
      read.issues[0].pulls = [];
      const actions = sweepOf(read, PASS);
      assert.ok(labelled(actions));
      assert.deepEqual(recordsIn(apply(read, actions)), STANDING);
    });

    it("waits for no evidence where none is in force", () => {
      const read = tracker(engine, { claimed: { third: false } });
      const actions = sweepOf(read, null, { policy: "private" });
      assert.ok(labelled(actions));
      assert.deepEqual(recordsIn(apply(read, actions)), STANDING);
    });

    it("asks nothing and changes no record while the label is on", () => {
      const read = tracker(engine, { labels: [PAUSED] });
      const actions = sweepOf(read, PASS);
      assert.deepEqual(movesOf(actions), []);
      assert.deepEqual(recordsIn(apply(read, actions)), STANDING);
    });

    it("does not look again at a Technical hold that stands beside them", () => {
      const read = tracker(engine, { kinds: ["technical", "delivery", "unattributed"] });
      const actions = sweepOf(read, PASS);
      assert.ok(labelled(actions));
      assert.deepEqual(movesOf(actions), []);
      assert.deepEqual(recordsIn(apply(read, actions)), [["technical", false], ...ENDED]);
    });

    it("takes an ended hold again in the same comment, before the label", () => {
      const read = tracker(engine);
      apply(read, sweepOf(read, PASS));
      read.issues[0].labels = ["factory:checking"];
      read.statuses[HEAD] = [qa()];
      const actions = sweepOf(read, NEITHER);
      assert.ok(labelled(actions));
      assert.deepEqual(
        actions.filter((a) => a.type === "comment"),
        [],
      );
      const types = actions.map((a) => a.type);
      assert.ok(types.lastIndexOf("edit-comment") < types.indexOf("add-label"));
      assert.deepEqual(recordsIn(apply(read, actions)), STANDING);
    });

    it("is finished by the next sweep when it stops after any action", () => {
      for (const evidence of [PASS, HELD, FOREIGN, judged()]) {
        const end = (read) => {
          for (let sweeps = 0; sweeps < 3; sweeps += 1)
            apply(read, run(read, { engine, evidence }));
          const bodies = read.issues[0].comments.map((c) => c.body);
          return {
            labels: [...read.issues[0].labels].sort(),
            records: recordsIn(read),
            requests: bodies.filter((b) => b.startsWith("<!-- factory:decision-request")).length,
            notes: bodies.filter((b) => b.startsWith("<!-- factory:note")).length,
          };
        };
        const whole = end(tracker(engine));
        const actions = sweepOf(tracker(engine), evidence);
        for (let done = 0; done <= actions.length; done += 1) {
          // The Decision Request and its move are no part of these writes.
          const types = actions.slice(0, done).map((a) => a.type);
          if (types.includes("post-decision-request") && !types.includes("set-state")) continue;
          const read = apply(tracker(engine), actions.slice(0, done));
          assert.deepEqual(end(read), whole, `after ${done} actions`);
        }
      }
    });
  });

  describe(`ten sweeps on the ${engine} engine`, () => {
    for (const kind of ["technical", "delivery", "unattributed", "usage"]) {
      it(`a ${kind} hold starts nothing by itself, with the label on, off and off again`, () => {
        const answers = {
          technical: [judged()],
          delivery: [NO_RECEIPT, WAIT],
          unattributed: [FOREIGN, WAIT],
          usage: [PASS, WAIT],
        }[kind];
        for (const evidence of answers) {
          const read = tracker(engine, { kinds: kind === "usage" ? [] : [kind] });
          if (kind === "usage") {
            read.issues[0].comments = read.issues[0].comments.map((c) =>
              c.id === total.id ? { ...c, body: c.body.replace("100", "unknown") } : c,
            );
          }
          const all = [];
          for (let sweeps = 0; sweeps < 10; sweeps += 1) {
            if (sweeps === 3 || sweeps === 7) {
              read.issues[0].labels = read.issues[0].labels.filter((l) => l !== PAUSED);
            }
            const actions = run(read, { engine, evidence });
            all.push(...actions);
            apply(read, actions);
          }
          assert.deepEqual(startsIn(all), []);
          assert.deepEqual(movesOf(all), []);
          assert.deepEqual(
            recordsIn(read).filter(([k]) => k === kind),
            [[kind, false]],
          );
        }
      });
    }
  });
}

describe("the texts of the two holds", () => {
  const text = (kind, engine) =>
    renderHoldRecord({ kind, claim: "s2", head: HEAD, pull: 9, engine })
      .split("\n")
      .slice(1)
      .join("\n");

  it("name their ways out, and a new commit as none", () => {
    for (const [kind, engine] of [
      ["delivery", "orchestrate"],
      ["unattributed", "orchestrate"],
      ["unattributed", "workflow"],
    ]) {
      assert.match(text(kind, engine), /looks again/, `${kind} ${engine}`);
      assert.match(text(kind, engine), /A new commit does not end it/, `${kind} ${engine}`);
      assert.match(text(kind, engine), /restarts or withdraws/, `${kind} ${engine}`);
    }
    assert.match(
      text("delivery", "workflow"),
      /No delivery receipt can be added to this run later/,
    );
    assert.match(text("delivery", "workflow"), /restarts or withdraws/);
    assert.doesNotMatch(text("delivery", "workflow"), /looks again/);
  });

  it("are the same for every result that was withheld, and name no reader's reason", () => {
    const held = (evidence) =>
      run(
        tracker("workflow", {
          kinds: [],
          claimed: { released: undefined },
        }),
        { evidence },
      )
        .filter((a) => a.type === "comment" && a.body.startsWith("<!-- factory:hold "))
        .map((a) => a.body);
    const both = [judged({ result: "pass" }), judged({ result: "held" }), judged()].map((e) =>
      held({ ...e, delivery: "unconfirmed", authority: "unattributed", reason: "second-run" }),
    );
    assert.deepEqual(both[1], both[0]);
    assert.deepEqual(both[2], both[0]);
    assert.doesNotMatch(both[0].join("\n"), /second-run|no-receipt|chain|foreign/);
  });
});
