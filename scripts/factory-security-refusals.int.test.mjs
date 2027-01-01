// A refusal of a security Stage in force, in the sweep and in label
// reconciliation: it counts only where nothing was executed, or where the
// engine's own comment says that this was checked.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import {
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { noteMarker, releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { renderRefusalComment } from "../cli/src/factory/sweep/refusal-pause.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";
import { createStandIn, stateOfFixture } from "./factory-github-stand-in.mjs";
import {
  apply as write,
  tracker as heldTask,
  run as sweepAsTheShell,
} from "./factory-security-tracker-fixtures.mjs";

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
const LATER = "2026-12-02T11:00:00Z";
const OVER = "2026-12-02T09:50:00Z";

const claimOf = (engine, { id = 2, expires = LATER, released, head = HEAD, third = true } = {}) => {
  let body = renderSecurityClaimComment(
    { engine, claim: `s${id}`, stage: "security", attempt: 1, run: "900", expires },
    head,
  );
  if (third) body = withClaimBase(body, BASE);
  if (released) body = body.replace(" -->", ` released=${released} -->`);
  return { id, author: BOT, createdAt: "2026-12-02T09:00:00Z", body };
};
const check = (context, state, description, extra = {}) => ({
  context,
  state,
  description,
  creator: BOT,
  createdAt: "2026-12-02T09:30:00Z",
  ...extra,
});
const PASSED = check(SECURITY_CONTEXT, "success", "passed", {
  targetUrl: "https://github.com/o/r/issues/7#s2",
});
const QA = check("factory/qa", "success", "passed");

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
const IDLE = { state: "wait", running: false, reached: true, overdue: false };
const RUNNING = { ...IDLE, running: true };

/** A made-up tracker: the read of one task in `checking`, which `apply` writes to. */
function tracker(engine, { comments, labels, statuses = [], state, timeline } = {}) {
  const read = structuredClone(FIXTURE.read);
  const issue = read.issues[0];
  issue.comments[0].body = issue.comments[0].body.replace("engine=workflow", `engine=${engine}`);
  issue.comments.push(...structuredClone(comments ?? [claimOf(engine)]));
  if (state) issue.labels = [`factory:${state}`];
  issue.labels.push(...(labels ?? []));
  issue.writers = [OWNER];
  read.writers = [OWNER];
  read.statuses = { [HEAD]: [...statuses, QA] };
  if (timeline) {
    // A passed review is what supports `checking`.
    read.statuses[HEAD].push(check("factory/review", "success", "passed"));
    // The engine moved the task to where it is; a pause that a test adds is a person's.
    issue.timeline = issue.labels.map((label) =>
      moved("labeled", label, label === "factory:paused" ? OWNER : BOT, "08:00"),
    );
  }
  return read;
}

/** One sweep as the shell makes it; `evidence` answers for the Claim that the plan asks about. */
const run = (read, given = {}) => sweepAsTheShell(read, { evidence: IDLE, now: NOW, ...given });

const moved = (kind, label, actor = BOT, time = "10:00") => ({
  kind,
  label,
  actor,
  at: `2026-12-02T${time}:00Z`,
});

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
      issue.timeline?.push(moved("labeled", action.label));
    } else if (action.type === "set-state") {
      issue.timeline?.push(
        moved("unlabeled", `factory:${action.from}`),
        moved("labeled", `factory:${action.to}`),
      );
      issue.labels = issue.labels.map((l) =>
        l === `factory:${action.from}` ? `factory:${action.to}` : l,
      );
    } else if (action.type === "revert-label") {
      issue.labels = issue.labels.filter((l) => !action.remove.includes(l));
    } else if (action.type === "write-security-pass") {
      read.statuses[action.head].unshift(PASSED);
    } else {
      assert.ok(
        ["cancel-stage", "start-stage", "notice", "ask-evidence"].includes(action.type),
        `the made-up tracker cannot write ${action.type}`,
      );
    }
  }
  return read;
}

const VALUES = [
  "advisories-token",
  "threat-pack",
  "reporting-eligibility",
  "credential:anthropic_api_key",
  "harness:codex",
];
const refusedStatus = (value = "advisories-token") =>
  check(SECURITY_CONTEXT, "error", refusalDescription(value), {
    targetUrl: "https://github.com/o/r/issues/7#s2",
  });
const refused = (engine, value) => ({ statuses: [refusedStatus(value)], timeline: true });
const typesOf = (actions) =>
  actions
    .filter((a) => !["notice", "ask-evidence"].includes(a.type))
    .map((a) => [a.type, a.label ?? a.reason ?? a.stage ?? ""].join(" ").trim());
const writes = (actions) => actions.filter((a) => !["notice", "ask-evidence"].includes(a.type));
const paused = (actions) => actions.some((a) => a.type === "add-label" && a.reason === "refused");
const holdsOf = (actions) =>
  actions.flatMap((a) => /^<!-- factory:hold v=1 kind=(\w+)/.exec(a.body ?? "")?.[1] ?? []);
const NEVER_RAN = judged({
  authority: "unattributed",
  delivery: "unconfirmed",
  completed: null,
  executed: false,
});

for (const engine of ["workflow", "orchestrate"]) {
  describe(`a refusal status in force, the ${engine} engine`, () => {
    const act = (evidence, given = {}) =>
      run(tracker(engine, refused(engine, given.value)), { engine, evidence });

    for (const value of VALUES) {
      it(`works as it does without confidential delivery when nothing ran: ${value}`, () => {
        const without = run(
          tracker(engine, {
            ...refused(engine, value),
            comments: [claimOf(engine, { third: false })],
          }),
          { engine, evidence: null, policy: "private" },
        );
        const got = act(NEVER_RAN, { value });
        assert.ok(paused(without), JSON.stringify(typesOf(without)));
        assert.deepEqual(typesOf(got), typesOf(without));
      });
    }

    for (const [name, evidence] of [
      ["a wait", IDLE],
      ["a run that goes on", RUNNING],
      ["a task not reached", null],
    ]) {
      it(`moves nothing on ${name}`, () => {
        assert.deepEqual(typesOf(act(evidence)), []);
      });
    }

    for (const [name, executed] of [
      ["ran", true],
      ["may have run", null],
    ]) {
      it(`is not there when the audit ${name}: the answer decides`, () => {
        const got = act(judged({ executed }));
        assert.equal(paused(got), false);
        assert.deepEqual(holdsOf(got), ["technical"]);
        assert.ok(!got.some((a) => a.type === "claim"), "no new audit");
      });
    }

    it("is finished after a stop between its comment and its label", () => {
      const read = tracker(engine, refused(engine));
      const first = writes(run(read, { engine, evidence: NEVER_RAN }));
      apply(read, first.slice(0, 1));
      const next = run(read, { engine, evidence: IDLE });
      assert.deepEqual(typesOf(next), ["add-label factory:paused", "release paused"]);
    });

    it("is finished after a stop between its label and its release", () => {
      const read = tracker(engine, refused(engine));
      const first = writes(run(read, { engine, evidence: NEVER_RAN }));
      apply(read, first.slice(0, 2));
      const next = run(read, { engine, evidence: IDLE });
      assert.deepEqual(releasesOf(next), ["paused"]);
      assert.ok(!next.some((a) => a.type === "revert-label"), JSON.stringify(typesOf(next)));
    });
  });

  describe(`the engine's pause for a refusal, the ${engine} engine`, () => {
    /** The engine paused the task, and the status says a refusal. */
    const pausedRead = (comments) => {
      const read = tracker(engine, { ...refused(engine), labels: ["factory:paused"], comments });
      read.issues[0].timeline.find((e) => e.label === "factory:paused").actor = BOT;
      return read;
    };
    const reverted = (read, evidence) =>
      run(read, { engine, evidence }).some((a) => a.type === "revert-label");

    it("stays unless an answer says that the audit ran", () => {
      const kept = [
        IDLE,
        RUNNING,
        null,
        NEVER_RAN,
        judged({ executed: null }),
        judged({ executed: false }),
      ];
      assert.deepEqual(
        kept.map((evidence) => reverted(pausedRead(), evidence)),
        kept.map(() => false),
      );
      assert.equal(reverted(pausedRead(), judged({ executed: true })), true);
    });

    it("stays on the engine's own refusal comment, whatever is answered later", () => {
      const comment = {
        id: 3,
        author: BOT,
        createdAt: "2026-12-02T09:40:00Z",
        body: `${noteMarker("refused-security-s2")}\nA made-up sentence.`,
      };
      for (const statuses of [true, false]) {
        const read = pausedRead([claimOf(engine), comment]);
        if (!statuses) read.statuses[HEAD] = read.statuses[HEAD].slice(1);
        assert.equal(reverted(read, judged({ executed: true })), false, String(statuses));
      }
    });

    it("cancels, notes and releases nothing while the refusal is not checked", () => {
      for (const evidence of [IDLE, RUNNING, null, judged({ executed: null })]) {
        assert.deepEqual(writes(run(pausedRead(), { engine, evidence })), []);
      }
    });

    it("is asked about before anything is done", () => {
      for (const read of [pausedRead(), tracker(engine, refused(engine))]) {
        const got = run(read, { engine, evidence: null });
        assert.ok(got.some((a) => a.type === "ask-evidence" && a.claim?.claim === "s2"));
      }
    });

    it("stays when no answer can be asked for", () => {
      const got = run(pausedRead(), { engine, evidence: null, policy: "unreadable" });
      assert.ok(!got.some((a) => a.type === "revert-label"));
    });
  });
}

const saidFor = (id, value = "advisories-token", engine = "workflow") => ({
  id: 60 + id,
  author: BOT,
  createdAt: "2026-12-02T09:40:00Z",
  body: renderRefusalComment({ stage: "security", claim: `s${id}`, value, engine }),
});

/** The paused label as the engine's own, not one that a person set. */
const ownLabel = (read) => {
  const [issue] = read.issues;
  issue.timeline = issue.timeline.map((e) =>
    e.label === "factory:paused" ? { ...e, actor: BOT } : e,
  );
};

describe("a refusal status for a live Claim on another head", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    it(`pauses nothing and releases it once, the ${engine} engine`, () => {
      // The refused audit of this head, then a live one of a head that the branch left again.
      const comments = [
        claimOf(engine, { released: "paused" }),
        saidFor(2, "advisories-token", engine),
        claimOf(engine, { id: 5, head: OTHER_HEAD }),
      ];
      const read = tracker(engine, { ...refused(engine), comments });
      const got = writes(run(read, { engine, evidence: NEVER_RAN }));
      assert.ok(!paused(got), JSON.stringify(typesOf(got)));
      assert.deepEqual(
        got.filter((x) => x.type === "release").map((x) => [x.commentId, x.reason]),
        [[5, "stopped"]],
      );
    });
  }
});

describe("the engine's refusal comment for a live Claim, without its status", () => {
  const pending = check(SECURITY_CONTEXT, "pending", "running", {
    createdAt: "2026-12-02T09:45:00Z",
  });
  const moves = {
    "after a push": { head: OTHER_HEAD, statuses: [] },
    "under a newer pending status": { head: HEAD, statuses: [pending] },
  };
  for (const engine of ["workflow", "orchestrate"]) {
    for (const [move, { head, statuses }] of Object.entries(moves)) {
      for (const labels of [["factory:paused"], []]) {
        const label = labels.length ? "with the label on" : "with the label off";
        it(`finishes the pause ${move}, ${label}, the ${engine} engine`, () => {
          const comments = [claimOf(engine), saidFor(2, "advisories-token", engine)];
          const read = tracker(engine, { comments, labels, statuses, timeline: true });
          ownLabel(read);
          read.issues[0].pulls[0].head = head;
          read.statuses[head] = [...statuses, ...read.statuses[HEAD].slice(statuses.length)];
          const got = writes(run(read, { engine, evidence: IDLE }));
          assert.deepEqual(holdsOf(got), [], JSON.stringify(typesOf(got)));
          assert.equal(paused(got), labels.length === 0, JSON.stringify(typesOf(got)));
          assert.ok(!got.some((x) => x.type === "start-stage" || x.type === "claim"));
          apply(read, got);
          assert.ok(read.issues[0].labels.includes("factory:paused"));
          assert.match(read.issues[0].comments[1].body, /released=paused/);
        });
      }
    }
  }
});

describe("a writer's removal of the label, through the shell", () => {
  it("leaves only the release of the refused Claim", () => {
    const comments = [claimOf("workflow"), saidFor(2)];
    const read = tracker("workflow", { comments, timeline: true });
    // After the comment, a writer takes the label off.
    read.issues[0].timeline.push(
      moved("labeled", "factory:paused", BOT, "09:41"),
      moved("unlabeled", "factory:paused", OWNER, "09:45"),
    );
    const standIn = createStandIn(stateOfFixture({ ...FIXTURE, read }));
    const capability = { policy: "confidential", records: [] };
    const answers = { 7: { looked: true, claim: "s2", evidence: NEVER_RAN } };
    runSweep({
      tracker: createGithubTracker({ gh: standIn.gh, repo: "o/r" }),
      engine: { name: "workflow", identity: BOT, startStage: () => {}, cancelStage: () => {} },
      config: {},
      killSwitch: "true",
      capabilities: {},
      clock: () => NOW,
      run: "1001",
      nonce: () => "n1",
      repo: "o/r",
      evidenceReads: {
        capability: () => capability,
        answered: () => ({ ...capability, answers }),
      },
    });
    const [issue] = standIn.issues;
    assert.ok(!issue.labels.includes("factory:paused"), issue.labels.join());
    assert.match(standIn.commentsOf(7).find((c) => c.id === 2).body, /released=paused/);
  });
});

describe("the engine's pause for a refusal", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    it(`stays over a new head: only a person takes it off, the ${engine} engine`, () => {
      const comments = [
        claimOf(engine, { released: "paused" }),
        saidFor(2, "advisories-token", engine),
      ];
      const labels = ["factory:paused"];
      const read = tracker(engine, { comments, labels, timeline: true });
      read.issues[0].pulls[0].head = OTHER_HEAD;
      // The review passed there too, so an audit could start on it.
      read.statuses[OTHER_HEAD] = [QA, check("factory/review", "success", "passed")];
      ownLabel(read);
      const got = writes(run(read, { engine, evidence: null }));
      apply(read, got);
      assert.ok(read.issues[0].labels.includes("factory:paused"), JSON.stringify(typesOf(got)));
      assert.ok(!got.some((x) => x.type === "start-stage" || x.type === "claim"));
    });
  }
});

describe("a genuine refusal beside a Usage hold", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    it(`gains no other hold once the label is off, the ${engine} engine`, () => {
      const total = {
        id: 9,
        author: BOT,
        createdAt: "2026-12-02T09:45:00Z",
        body: renderReleaseComment({
          claim: "s2",
          stage: "security",
          attempt: 1,
          outcome: "failed",
          tokens: "unknown",
        }),
      };
      const read = tracker(engine, { ...refused(engine), comments: [claimOf(engine), total] });
      const first = writes(run(read, { engine, evidence: NEVER_RAN }));
      assert.deepEqual(holdsOf(first), ["usage"]);
      apply(read, first);
      read.issues[0].labels = read.issues[0].labels.filter((l) => l !== "factory:paused");
      const second = run(read, { engine, evidence: NEVER_RAN });
      assert.deepEqual(holdsOf(second), []);
      // The engine's comment is enough where the status is gone.
      read.issues[0].comments.push(saidFor(2, "advisories-token", engine));
      const status = read.statuses[HEAD].shift();
      assert.deepEqual(holdsOf(run(read, { engine, evidence: NEVER_RAN })), []);
      read.statuses[HEAD].unshift(status);
      read.issues[0].comments.pop();
      // Where the audit did run, the status is no refusal, and rule 6 names its holds.
      const ran = { ...NEVER_RAN, executed: true };
      assert.ok(holdsOf(run(read, { engine, evidence: ran })).includes("delivery"));
    });
  }
});

const releasesOf = (actions, id = 2) =>
  actions.filter((a) => a.type === "release" && a.commentId === id).map((a) => a.reason);

describe("an expired Claim with the engine's refusal comment", () => {
  const restartNote = {
    id: 70,
    author: BOT,
    createdAt: "2026-12-02T09:45:00Z",
    body: `${noteMarker("security-ending-engine-restart-s2")}\nA made-up sentence.`,
  };
  const variants = { "with no note": [], "noted at a restart": [restartNote] };
  for (const engine of ["workflow", "orchestrate"]) {
    for (const [what, notes] of Object.entries(variants)) {
      for (const pull of ["with", "without"]) {
        const title = `is paused for, ${what}, ${pull} a pull request, the ${engine} engine`;
        it(title, () => {
          const comments = [
            claimOf(engine, { expires: OVER }),
            saidFor(2, "advisories-token", engine),
            ...notes,
          ];
          const pausedRead = () => {
            // Without a pull request nothing in a timeline would support `checking`.
            const read = tracker(engine, { comments, timeline: pull === "with" });
            if (pull === "without") read.issues[0].pulls = [];
            return read;
          };
          const act = (read) => writes(run(read, { engine, evidence: NEVER_RAN }));
          const got = act(pausedRead());
          assert.deepEqual(typesOf(got), ["add-label factory:paused", "release paused"]);
          assert.ok(paused(got));

          // The next sweep keeps the label and starts nothing.
          const done = apply(pausedRead(), got);
          if (pull === "with") ownLabel(done);
          const next = act(done);
          assert.ok(!next.some((x) => ["revert-label", "claim", "start-stage"].includes(x.type)));

          // A sweep that stopped after the label: the release is all that is left.
          const cut = apply(pausedRead(), got.slice(0, 1));
          if (pull === "with") ownLabel(cut);
          assert.deepEqual(typesOf(act(cut)), ["release paused"]);
        });
      }
    }

    it(`stays with the evidence without the comment, the ${engine} engine`, () => {
      const comments = [claimOf(engine, { expires: OVER })];
      const got = writes(run(tracker(engine, { comments }), { engine, evidence: IDLE }));
      assert.ok(!paused(got), JSON.stringify(typesOf(got)));
    });
  }
});

describe("a new audit after a genuine refusal", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    it(`is one, once the label is off with the status still there, the ${engine} engine`, () => {
      const read = heldTask(engine, {
        kinds: [],
        claimed: { released: "paused" },
        extra: [saidFor(2, "advisories-token", engine)],
        timeline: true,
      });
      read.statuses[HEAD].unshift(
        check(SECURITY_CONTEXT, "error", refusalDescription("advisories-token"), {
          targetUrl: "https://github.com/o/r/issues/7#s2",
        }),
      );
      const audits = [0, 1, 2].map(() => {
        const actions = sweepAsTheShell(read, { engine, evidence: NEVER_RAN });
        write(read, actions);
        return actions.filter((a) => a.type === "claim" && a.claim.stage === "security").length;
      });
      assert.equal(audits[0] + audits[1] + audits[2], 1, String(audits));
      assert.equal(audits[0] + audits[1], 1, String(audits));
    });
  }
});

const addsRefused = (actions) =>
  actions.filter((a) => a.type === "add-label" && a.reason === "refused").length;
/** Takes the paused label off, and says in the timeline who did. */
const takeOff = (read, actor = OWNER, time = "09:55") => {
  const [issue] = read.issues;
  issue.labels = issue.labels.filter((l) => l !== "factory:paused");
  issue.timeline?.push(moved("unlabeled", "factory:paused", actor, time));
};

describe("an edited Claim of an old refusal", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    for (const [what, newer] of [
      ["alone", []],
      ["beside a newer audit", [claimOf(engine, { id: 5 })]],
    ]) {
      it(`is not paused for again, ${what}, the ${engine} engine`, () => {
        const old = { ...claimOf(engine, { released: "paused" }), editor: "somebody" };
        const comments = [old, saidFor(2, "advisories-token", engine), ...newer];
        const read = tracker(engine, { comments });
        const all = [];
        for (let sweeps = 0; sweeps < 3; sweeps += 1) {
          const got = writes(run(read, { engine }));
          all.push(...got);
          apply(read, got);
          takeOff(read);
        }
        assert.equal(addsRefused(all), 0, JSON.stringify(typesOf(all)));
        // The Usage hold of an edited Claim is taken, once.
        assert.deepEqual(holdsOf(all), ["usage"]);
      });
    }
  }
});

describe("a person who takes the refusal's label off before the release", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    for (const [what, expires] of [
      ["a live", LATER],
      ["an expired", OVER],
    ]) {
      const cut = (removal) => {
        const comments = [claimOf(engine, { expires }), saidFor(2, "advisories-token", engine)];
        const read = tracker(engine, { comments, timeline: true });
        read.issues[0].timeline.push(moved("labeled", "factory:paused", BOT, "09:41"));
        if (removal) takeOff(read, ...removal);
        return writes(run(read, { engine }));
      };

      it(`finishes the release alone for ${what} Claim, the ${engine} engine`, () => {
        assert.deepEqual(typesOf(cut([OWNER, "09:55"])), ["release paused"]);
      });

      it(`adds the label otherwise for ${what} Claim, the ${engine} engine`, () => {
        // Removed before the comment, or never.
        for (const removal of [[OWNER, "09:00"], null]) {
          assert.equal(addsRefused(cut(removal)), 1, String(removal));
        }
        // Somebody who may not write takes nothing off: the label is moved back.
        assert.deepEqual(typesOf(cut(["stranger", "09:55"])), [
          "comment",
          "revert-label factory:paused",
        ]);
      });
    }
  }
});

describe("an expired, refused Claim beside a stop or a pause", () => {
  const stop = { id: 71, author: OWNER, createdAt: "2026-12-02T09:50:00Z", body: "/agent stop" };
  for (const engine of ["workflow", "orchestrate"]) {
    const refusedClaims = (expires) => [
      claimOf(engine, { expires }),
      saidFor(2, "advisories-token", engine),
    ];

    it(`answers the stop first, as for a live one, the ${engine} engine`, () => {
      for (const expires of [LATER, OVER]) {
        const comments = [...refusedClaims(expires), stop];
        const got = writes(run(tracker(engine, { comments }), { engine }));
        assert.equal(addsRefused(got), 0, expires);
        assert.ok(
          got.some((a) => a.type === "set-state" && a.to === "needs-decision"),
          `${expires}: ${typesOf(got)}`,
        );
        assert.deepEqual(releasesOf(got), ["stopped"], expires);
      }
    });

    it(`releases the other live Claim while the label is on, the ${engine} engine`, () => {
      const beside = claimOf(engine, { id: 5 });
      beside.body = beside.body.replace("stage=security", "stage=qa").split("\n")[0];
      const comments = [...refusedClaims(OVER), beside];
      const read = tracker(engine, { comments, labels: ["factory:paused"] });
      const got = writes(run(read, { engine }));
      assert.deepEqual([releasesOf(got), releasesOf(got, 5)], [["paused"], ["paused"]]);
      assert.equal(addsRefused(got), 0);
    });
  }
});
