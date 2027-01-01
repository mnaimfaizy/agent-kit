// How a Delivery and an Unattributed hold end: the look once a person has taken
// the label off, the ended record, and the texts. The core is given made-up
// answers and its actions are applied to a made-up tracker.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  holdRecordsOf,
  parseHoldRecord,
  renderHoldRecord,
  standingHolds,
} from "../cli/src/factory/sweep/security-hold.mjs";
import {
  BOT,
  HEAD,
  OTHER_HEAD,
  PAUSED,
  total,
  record,
  stopComment,
  qa,
  judged,
  PASS,
  HELD,
  NO_RECEIPT,
  FOREIGN,
  NEITHER,
  WAIT,
  OVERDUE,
  NOT_IN_FORCE,
  claimOf,
  tracker,
  run,
  apply,
} from "./factory-security-tracker-fixtures.mjs";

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

    it("attributes no run that did not complete, whatever the answer says", () => {
      const read = tracker(engine);
      const actions = sweepOf(read, judged({ completed: false }));
      assert.ok(labelled(actions));
      assert.deepEqual(recordsIn(apply(read, actions)).slice(0, 2), [
        ["delivery", true],
        ["unattributed", false],
      ]);
    });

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
      for (const [evidence, extra] of [
        [PASS, []],
        [HELD, []],
        [FOREIGN, []],
        [judged(), []],
        [PASS, [stopComment]],
      ]) {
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
        const whole = end(tracker(engine, { extra }));
        const actions = sweepOf(tracker(engine, { extra }), evidence);
        for (let done = 0; done <= actions.length; done += 1) {
          // The answer to a stop.
          const last = actions[done - 1];
          if (extra.length && last?.type === "post-decision-request") continue;
          const read = apply(tracker(engine, { extra }), actions.slice(0, done));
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
          const kinds = kind === "usage" ? [] : [kind];
          // The engine's label stands only with a record; the sweep writes that of a Usage hold.
          const labels = kinds.length ? [PAUSED] : [];
          const read = tracker(engine, { kinds, timeline: true, labels });
          if (kind === "usage") {
            read.issues[0].comments = read.issues[0].comments.map((c) =>
              c.id === total.id ? { ...c, body: c.body.replace("100", "unknown") } : c,
            );
          }
          // While the evidence of a hold that is looked at is waited for, the label stays off.
          const waits = evidence === WAIT && (kind === "delivery" || kind === "unattributed");
          const all = [];
          let removed = 0;
          for (let sweeps = 0; sweeps < 10; sweeps += 1) {
            if (sweeps === 3 || sweeps === 7) {
              if (read.issues[0].labels.includes(PAUSED)) {
                takeLabelOff(read);
                removed += 1;
              }
            }
            const actions = run(read, { engine, evidence });
            all.push(...actions);
            apply(read, actions);
            const returns = !(waits && sweeps >= 3);
            assert.equal(read.issues[0].labels.includes(PAUSED), returns, `sweep ${sweeps}`);
          }
          assert.deepEqual(startsIn(all), []);
          assert.deepEqual(movesOf(all), []);
          assert.deepEqual(
            recordsIn(read).filter(([k]) => k === kind),
            [[kind, false]],
          );
          assert.equal(removed, waits ? 1 : 2);
          const [readds] = holdRecordsOf(read.issues[0].comments, (l) => l === BOT)
            .filter((r) => r.kind === kind)
            .map((r) => r.readds);
          assert.equal(readds, waits ? 0 : 2);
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
    assert.match(
      text("delivery", "workflow"),
      /A receipt that was already there, but could not be read, counts when the label is taken off/,
    );
    assert.match(text("delivery", "workflow"), /Unless the hold has then ended/);
    assert.doesNotMatch(text("delivery", "workflow"), /alone does not end it/);
  });

  it("are the same for every result that was withheld, and name no reader's reason", () => {
    const held = (evidence) => {
      const read = tracker("workflow", { kinds: [], claimed: { released: null } });
      // The audit has ended: its status says no result.
      read.statuses[HEAD].unshift({
        context: "factory/security",
        state: "failure",
        description: "no audit result",
        creator: BOT,
        createdAt: "2026-12-02T09:30:00Z",
        targetUrl: "https://github.com/o/r/issues/7#s2",
      });
      return run(read, { evidence })
        .filter((a) => a.type === "comment" && a.body.startsWith("<!-- factory:hold "))
        .map((a) => a.body);
    };
    const both = [judged({ result: "pass" }), judged({ result: "held" }), judged()].map((e) =>
      held({ ...e, delivery: "unconfirmed", authority: "unattributed", reason: "second-run" }),
    );
    assert.equal(both[0].length, 2);
    assert.deepEqual(both[1], both[0]);
    assert.deepEqual(both[2], both[0]);
    assert.doesNotMatch(both[0].join("\n"), /second-run|no-receipt|chain|foreign/);
  });
});

const holdTexts = (actions) =>
  actions.filter((a) => a.body?.startsWith("<!-- factory:hold ")).map((a) => a.body);
/** What a record says where nothing will look at its hold again. */
const assertNoLook = (bodies, kinds) => {
  assert.deepEqual(
    bodies.map((b) => /kind=(\w+)/.exec(b)[1]),
    kinds,
  );
  for (const body of bodies) {
    assert.doesNotMatch(body, /when the label is taken off|Unless the hold has then ended/);
    assert.match(body, /restarts or withdraws/);
    assert.match(body, /Removing the label alone does not end it/);
  }
};
/** A person takes the label off, as the timeline shows it. */
const takeLabelOff = (read) => {
  const [issue] = read.issues;
  issue.labels = issue.labels.filter((l) => l !== PAUSED);
  issue.timeline.push({
    kind: "unlabeled",
    label: PAUSED,
    actor: "owner",
    at: "2026-12-02T10:30:00Z",
  });
};

for (const engine of ["workflow", "orchestrate"]) {
  describe(`a hold that nothing looks at again, on the ${engine} engine`, () => {
    it("puts the label back for a record with no head, on a task without a pull request", () => {
      const extra = [record("delivery", { engine, head: null })];
      const read = tracker(engine, { kinds: [], extra });
      read.issues[0].pulls = [];
      const actions = run(read, { engine, evidence: WAIT });
      assert.ok(labelled(actions), JSON.stringify(actions));
      assert.deepEqual(startsIn(actions), []);
    });

    it("promises no look where the Claim is on another head, and keeps that text", () => {
      const read = tracker(engine, { kinds: [], timeline: true });
      read.issues[0].pulls[0].head = OTHER_HEAD;
      read.statuses[OTHER_HEAD] = read.statuses[HEAD];
      const answer = { claim: "s2", carried: "s2", evidence: NEITHER };
      const first = run(read, { engine, answer });
      assertNoLook(holdTexts(first), ["delivery", "unattributed"]);
      apply(read, first);
      takeLabelOff(read);
      const second = run(read, { engine, answer });
      assertNoLook(holdTexts(second), ["delivery", "unattributed"]);
    });

    it("promises no look for the other engine's Claim", () => {
      const other = engine === "workflow" ? "orchestrate" : "workflow";
      const read = tracker(engine, { kinds: [], timeline: true });
      const claimed = claimOf(other, { released: null });
      claimed.body = claimed.body.replaceAll("2026-12-02T11:00:00Z", "2026-12-02T06:00:00Z");
      read.issues[0].comments = [read.issues[0].comments[0], claimed];
      const first = run(read, { engine, answer: { writers: [BOT] } });
      assertNoLook(holdTexts(first), ["unattributed"]);
      apply(read, first);
      takeLabelOff(read);
      assertNoLook(holdTexts(run(read, { engine, answer: { writers: [BOT] } })), ["unattributed"]);
    });
  });

  describe(`a security Claim that is no longer read, on the ${engine} engine`, () => {
    it("gets the label back and starts nothing", () => {
      const read = tracker(engine, { timeline: true, labels: [PAUSED] });
      takeLabelOff(read);
      const before = read.issues[0].comments.length;
      read.issues[0].comments = read.issues[0].comments.filter(
        (c) => !/^<!-- factory:claim [^>]*stage=security /.test(c.body),
      );
      assert.equal(read.issues[0].comments.length, before - 1);
      const actions = run(read, { engine, evidence: PASS });
      assert.ok(labelled(actions), JSON.stringify(actions.map((a) => a.type)));
      assert.deepEqual([movesOf(actions), startsIn(actions)], [[], []]);
      // The records still say what they said when they were written.
      const bodies = holdTexts(actions);
      assert.equal(bodies.length, 2);
      for (const body of bodies) assert.match(body, /when the label is taken off/);
    });
  });
}

for (const engine of ["workflow", "orchestrate"]) {
  describe(`a standing record written again, on the ${engine} engine`, () => {
    for (const kind of ["technical", "delivery", "unattributed", "usage"]) {
      it(`keeps the text of a ${kind} hold, but for the count`, () => {
        const read = tracker(engine, { kinds: [kind], timeline: true, labels: [PAUSED] });
        const written = read.issues[0].comments.at(-1);
        takeLabelOff(read);
        // The Claim is no longer in the read.
        read.issues[0].comments = read.issues[0].comments.filter(
          (c) => !/^<!-- factory:claim [^>]*stage=security /.test(c.body),
        );
        const edits = run(read, { engine }).filter(
          (a) => a.type === "edit-comment" && a.commentId === written.id,
        );
        const expected = written.body
          .replace("readds=0", "readds=1")
          .replace("Added back: 0.", "Added back: 1.");
        assert.deepEqual(
          edits.map((a) => a.body),
          [expected],
        );
      });
    }
  });
}

for (const engine of ["workflow", "orchestrate"]) {
  describe(`a record of a task whose pull request was closed, the ${engine} engine`, () => {
    for (const kind of ["technical", "usage"]) {
      it(`writes a ${kind} record anew, as it always did`, () => {
        const read = tracker(engine, { kinds: [kind], labels: [PAUSED] });
        const written = read.issues[0].comments.at(-1);
        // The label was taken off and is on again, and the record's count is behind.
        read.issues[0].timeline = [
          { kind: "unlabeled", label: PAUSED, actor: "owner", at: "2026-12-02T10:30:00Z" },
        ];
        read.issues[0].pulls[0].state = "CLOSED";
        const edits = run(read, { engine }).filter(
          (a) => a.type === "edit-comment" && a.commentId === written.id,
        );
        assert.deepEqual(
          edits.map((a) => a.body),
          [renderHoldRecord({ kind, claim: "s2", head: HEAD, readds: 1 })],
        );
      });
    }
  });
}

for (const engine of ["workflow", "orchestrate"]) {
  describe(`a policy that cannot be read and a task that waits, the ${engine} engine`, () => {
    const notices = (actions) =>
      actions.filter((a) => a.code === "security-start-stop").map((a) => a.message);
    const waiting = { policy: "unreadable", evidence: { ...WAIT, reached: false } };

    it("says today's notice for an audit that has ended", () => {
      const read = tracker(engine, { kinds: [], claimed: { released: "done" } });
      assert.deepEqual(notices(run(read, { engine, ...waiting })), ["made up"]);
    });

    it("says it for a hold that is looked at again", () => {
      const read = tracker(engine, { kinds: ["delivery"], timeline: true, labels: [PAUSED] });
      takeLabelOff(read);
      assert.deepEqual(notices(run(read, { engine, ...waiting })), ["made up"]);
    });
  });
}
