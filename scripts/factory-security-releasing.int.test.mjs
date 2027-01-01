// How the sweep releases a security Claim in force: every place that releases
// one, against every answer of the evidence, the notes that keep why a release
// waits, and a sweep that stops between two writes. The core is given made-up
// answers and its actions are applied to a made-up tracker.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { renderRestart } from "../cli/src/factory/labels/revert.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { evidenceRelease } from "../cli/src/factory/sweep/security-evidence.mjs";
import {
  renderHoldRecord,
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import {
  noteMarker,
  parseClaim,
  releaseClaimBody,
  renderClaimComment,
} from "../cli/src/factory/sweep/markers.mjs";
import { budgetOf, sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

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
const note = (reason, { id = 3, author = BOT, editor } = {}) => ({
  id,
  author,
  ...(editor ? { editor } : {}),
  createdAt: "2026-12-02T09:40:00Z",
  body: `${noteMarker(reason)}\nA made-up sentence.`,
});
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
const OVERDUE = { ...IDLE, overdue: true };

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

/** One run of the core; `evidence` answers for `claim`, and `null` is a task not reached. */
function run(read, given = {}) {
  const { engine = "workflow", evidence = IDLE, claim = "s2", policy = "confidential" } = given;
  const answer = { looked: true, ...(evidence ? { claim, evidence } : {}) };
  return sweep({
    read,
    config: {},
    killSwitch: "true",
    now: given.now ?? NOW,
    ctx: {
      engine: { name: engine, identity: BOT },
      run: "1001",
      nonce: (issue, attempt) => `n${issue}a${attempt}`,
      capabilities: {
        securityEvidence: { policy, records: given.records ?? [], answers: { 7: answer } },
      },
    },
  });
}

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

const releasesOf = (actions, id = 2) =>
  actions.filter((a) => a.type === "release" && a.commentId === id).map((a) => a.reason);
const cancelsOf = (actions, claim = "s2") =>
  actions.filter((a) => a.type === "cancel-stage" && a.claim === claim).length;
const notesIn = (bodies) =>
  bodies.flatMap(
    (body) =>
      /reason=(security-(?:ending|unread)-[a-z-]+-?s\d+|security-unread-s\d+)/.exec(body)?.[1] ??
      [],
  );
const notesOf = (actions) =>
  notesIn(actions.filter((a) => a.type === "comment").map((a) => a.body));
const startsOf = (actions) =>
  actions.filter((a) => a.type === "start-stage" && a.stage === "security").length;
const holdsIn = (bodies) =>
  bodies.flatMap((body) => /^<!-- factory:hold v=1 kind=(\w+)/.exec(body)?.[1] ?? []);
const holdsOf = (actions) =>
  holdsIn(actions.filter((a) => a.type === "comment").map((a) => a.body));

const stopComment = {
  id: 10,
  author: OWNER,
  createdAt: "2026-12-02T09:50:00Z",
  body: "/agent stop",
};
const totalComment = (tokens) => ({
  id: 9,
  author: BOT,
  createdAt: "2026-12-02T09:45:00Z",
  body: renderReleaseComment({
    claim: "s2",
    stage: "security",
    attempt: 1,
    outcome: "done",
    tokens,
  }),
});
const unknownTotal = totalComment("unknown");
// An expired Claim without a total is held for its usage first, so these have one.
const knownTotal = totalComment(100);

/** The places that release a Claim, and what each one's read holds. */
const PLACES = {
  "the answered result": (engine) => ({ statuses: [PASSED], comments: [claimOf(engine)] }),
  "the expiry in `checking`": (engine) => ({
    comments: [claimOf(engine, { expires: OVER }), knownTotal],
  }),
  "the expiry in another state": (engine) => ({
    state: "building",
    comments: [
      claimOf(engine, { expires: OVER }),
      knownTotal,
      {
        id: 3,
        author: BOT,
        createdAt: "2026-12-02T09:10:00Z",
        body: renderClaimComment({
          engine,
          claim: "b3",
          stage: "build",
          attempt: 2,
          run: "900",
          expires: LATER,
        }),
      },
    ],
  }),
  "a hold": (engine) => ({ comments: [claimOf(engine), unknownTotal] }),
  "a pause": (engine) => ({ comments: [claimOf(engine)], labels: ["factory:paused"] }),
  "a stop": (engine) => ({ comments: [claimOf(engine), stopComment] }),
};

// For each answer, what each place gives: the release's reason, the cancels, the note.
const LEFT = [[], 0, []];
const DONE = [["done"], 0, []];
// Nothing shows that the run has ended, so it is cancelled all the same.
const DONE_AND_CANCELLED = [["done"], 1, []];
const as = (reason) => [[reason], 1, []];
const waits = (why) => [[], 1, [`security-ending-${why}-s2`]];
const ROWS = {
  "a wait, the run not known to go on": [
    IDLE,
    [LEFT, LEFT, LEFT, LEFT, waits("paused"), waits("stopped")],
  ],
  "a wait, the run still going on": [
    RUNNING,
    [LEFT, as("expired"), as("expired"), as("held"), as("paused"), as("stopped")],
  ],
  "a completed audit": [judged(), [DONE, DONE, DONE, DONE, DONE, DONE]],
  "nothing that shows completion": [
    judged({ completed: null }),
    [
      // Its passed status alone answers nothing here, so a hold takes it.
      DONE_AND_CANCELLED,
      DONE_AND_CANCELLED,
      DONE_AND_CANCELLED,
      DONE_AND_CANCELLED,
      DONE_AND_CANCELLED,
      DONE_AND_CANCELLED,
    ],
  ],
  "a run that did not complete": [
    judged({ completed: false, delivery: "unconfirmed" }),
    [as("held"), as("held"), as("expired"), as("held"), as("paused"), as("stopped")],
  ],
  "a task not reached": [null, [LEFT, LEFT, LEFT, LEFT, waits("paused"), waits("stopped")]],
};

for (const engine of ["workflow", "orchestrate"]) {
  describe(`rule 5 at every place, on the ${engine} engine`, () => {
    for (const [row, [evidence, cells]] of Object.entries(ROWS)) {
      Object.entries(PLACES).forEach(([place, given], at) => {
        it(`${place}: ${row}`, () => {
          const actions = run(tracker(engine, given(engine)), { engine, evidence });
          assert.deepEqual([releasesOf(actions), cancelsOf(actions), notesOf(actions)], cells[at]);
          assert.equal(startsOf(actions), 0);
        });
      });
    }

    for (const state of ["planning", "planned", "resolving", "ready-to-merge", "needs-decision"]) {
      it(`releases an expired Claim by the table in \`${state}\`, once`, () => {
        for (const [evidence, expected] of [
          [IDLE, [[], 0]],
          [RUNNING, [["expired"], 1]],
          [judged(), [["done"], 0]],
        ]) {
          const read = tracker(engine, {
            state,
            comments: [claimOf(engine, { expires: OVER }), knownTotal],
          });
          const actions = run(read, { engine, evidence });
          assert.deepEqual([releasesOf(actions), cancelsOf(actions)], expected);
        }
      });
    }

    it("writes the ending note before it cancels", () => {
      const actions = run(tracker(engine, PLACES["a pause"](engine)), { engine });
      const types = actions.map((a) => a.type);
      assert.ok(types.indexOf("comment") < types.indexOf("cancel-stage"));
    });

    for (const [place, why] of [
      ["a pause", "paused"],
      ["a stop", "stopped"],
    ]) {
      it(`releases ${why} a Claim that ${place} ends without a run on the host`, () => {
        const evidence = judged({
          completed: null,
          executed: false,
          delivery: "unconfirmed",
          authority: "unattributed",
        });
        const actions = run(tracker(engine, PLACES[place](engine)), { engine, evidence });
        assert.deepEqual(releasesOf(actions), [why]);
      });
    }
  });
}

describe("a release as today", () => {
  const paused = (comments) => tracker("workflow", { comments, labels: ["factory:paused"] });

  it("without a confidential policy and without the third line", () => {
    const actions = run(paused([claimOf("workflow", { third: false })]), { policy: "private" });
    assert.deepEqual([releasesOf(actions), notesOf(actions)], [["paused"], []]);
  });

  it("of a live Claim on another head, beside the judged one", () => {
    const old = claimOf("workflow", { id: 2, head: OTHER_HEAD });
    const actions = run(paused([old, claimOf("workflow", { id: 4 })]), { claim: "s4" });
    assert.deepEqual([releasesOf(actions, 2), releasesOf(actions, 4)], [["paused"], []]);
    assert.deepEqual(notesOf(actions), ["security-ending-paused-s4"]);
  });

  it("of a Claim that someone else edited", () => {
    const edited = { ...claimOf("workflow"), editor: "stranger" };
    const actions = run(paused([edited]));
    // An edited Claim's total is unknown, so it is held.
    assert.deepEqual([releasesOf(actions), notesOf(actions)], [["held"], []]);
  });

  it("of a closed task, which nothing asks about", () => {
    const read = paused([claimOf("workflow")]);
    read.issues[0].state = "CLOSED";
    const actions = run(read, { evidence: null });
    assert.deepEqual([releasesOf(actions), notesOf(actions)], [["paused"], []]);
  });

  it("of a Claim from before a restart", () => {
    const read = paused([
      claimOf("workflow"),
      {
        id: 5,
        author: BOT,
        createdAt: "2026-12-02T09:45:00Z",
        body: renderRestart({ at: "2026-12-02T09:45:00Z", kind: "restart", actor: OWNER }),
      },
    ]);
    const actions = run(read);
    assert.deepEqual([releasesOf(actions), notesOf(actions)], [["paused"], []]);
  });
});

describe("a release beside a hold and a result", () => {
  it("asks for the judged Claim that a person's pause ends beside a held one", () => {
    const comments = [claimOf("workflow"), unknownTotal, claimOf("workflow", { id: 12 })];
    const read = tracker("workflow", { comments, labels: ["factory:paused"] });
    const actions = run(read, { claim: "s12" });
    assert.deepEqual([releasesOf(actions, 2), releasesOf(actions, 12)], [["held"], []]);
    assert.deepEqual(notesOf(actions), ["security-ending-paused-s12"]);
  });

  it("cancels nothing for a pass, with the task moving or not", () => {
    for (const statuses of [[PASSED], []]) {
      for (const qa of [true, false]) {
        const read = tracker("workflow", { statuses });
        if (!qa) read.statuses[HEAD] = [...statuses];
        const actions = run(read, { evidence: judged({ result: "pass" }) });
        assert.deepEqual([releasesOf(actions), cancelsOf(actions)], [["done"], 0]);
      }
    }
  });

  it("adds no record to a hold while the label is on", () => {
    const record = {
      id: 3,
      author: BOT,
      createdAt: "2026-12-02T09:40:00Z",
      body: renderHoldRecord({ kind: "technical", claim: "s2", head: HEAD, pull: 9 }),
    };
    const read = tracker("workflow", {
      comments: [claimOf("workflow", { released: "held" }), record],
      labels: ["factory:paused"],
    });
    const actions = run(read, { evidence: judged({ delivery: "unconfirmed" }) });
    assert.deepEqual(holdsOf(actions), []);
  });
});

describe("the table's line for a run that never was", () => {
  const never = judged({ completed: null, executed: false });

  it("releases as today a Claim that ends on purpose", () => {
    for (const why of ["paused", "stopped"]) {
      assert.deepEqual(evidenceRelease(never, { as: why }), { reason: why, cancel: true });
    }
  });

  it("releases done where nothing ended it on purpose", () => {
    for (const why of ["expired", "held", "engine-restart"]) {
      assert.deepEqual(evidenceRelease(never, { as: why }), { reason: "done", cancel: true });
    }
  });
});

describe("a run that nothing shows as completed", () => {
  const refused = judged({
    completed: null,
    executed: null,
    authority: "unattributed",
    delivery: "unconfirmed",
    reason: "approval",
  });

  for (const place of ["a pause", "a stop"]) {
    it(`is cancelled by ${place}, its Claim released done`, () => {
      const actions = run(tracker("workflow", PLACES[place]("workflow")), { evidence: refused });
      assert.deepEqual([releasesOf(actions), cancelsOf(actions)], [["done"], 1]);
      const types = actions.map((a) => a.type);
      assert.ok(types.indexOf("cancel-stage") < types.indexOf("release"));
    });
  }

  it("is cancelled on the host past the end of its wait", () => {
    const comments = [claimOf("orchestrate"), note("security-unread-s2")];
    const read = tracker("orchestrate", { comments, labels: ["factory:paused"] });
    const actions = run(read, { engine: "orchestrate", evidence: OVERDUE });
    assert.deepEqual([releasesOf(actions), cancelsOf(actions)], [["done"], 1]);
  });

  it("is released where the host says that it ran and cannot say how it ended", () => {
    const comments = [claimOf("orchestrate"), note("security-unread-s2")];
    const read = tracker("orchestrate", { comments, labels: ["factory:paused"] });
    const evidence = judged({ completed: null, executed: true, delivery: "unconfirmed" });
    const actions = run(read, { engine: "orchestrate", evidence });
    assert.deepEqual([releasesOf(actions), cancelsOf(actions)], [["done"], 1]);
  });

  it("is not cancelled where its result answered", () => {
    assert.deepEqual(evidenceRelease(refused, { as: "done" }), { reason: "done", cancel: false });
  });
});

describe("a task in `checking` without an open pull request", () => {
  const closed = (comments) => {
    const read = tracker("workflow", { comments });
    read.issues[0].pulls = [];
    return read;
  };
  const expired = () => closed([claimOf("workflow", { expires: OVER }), knownTotal]);

  it("releases its expired Claim by the table", () => {
    for (const [evidence, expected] of [
      [IDLE, [[], 0]],
      [RUNNING, [["expired"], 1]],
      [judged(), [["done"], 0]],
    ]) {
      const actions = run(expired(), { evidence });
      assert.deepEqual([releasesOf(actions), cancelsOf(actions)], expected);
    }
  });

  it("asks about an expired Claim and not about a released one", () => {
    const asked = (comments) =>
      run(closed(comments), { evidence: null }).filter((a) => a.type === "ask-evidence").length;
    assert.equal(asked([claimOf("workflow", { expires: OVER }), knownTotal]), 1);
    assert.equal(asked([claimOf("workflow", { released: "done" })]), 0);
  });
});

describe("a noted Claim that a move releases", () => {
  for (const why of ["paused", "stopped"]) {
    it(`keeps ${why}`, () => {
      const claimed = claimOf("workflow", { expires: OVER });
      const comments = [claimed, knownTotal, note(`security-ending-${why}-s2`)];
      const read = tracker("workflow", { comments });
      read.statuses[HEAD] = [check("factory/qa", "failure", "failed")];
      const actions = run(read);
      assert.ok(actions.some((a) => a.type === "set-state" && a.from === "checking"));
      assert.deepEqual(releasesOf(actions), [why]);

      // Back in `checking`, that release has used no Attempt: security is started again.
      const ended = [claimOf("workflow", { released: why }), knownTotal];
      const next = run(tracker("workflow", { comments: ended }), {
        evidence: { state: "not-in-force" },
        policy: "private",
      });
      const attempts = next
        .filter((a) => a.type === "claim" && a.claim.stage === "security")
        .map((a) => a.claim.attempt);
      assert.deepEqual(attempts, [1]);
    });
  }
});

describe("the Daily cap and a Claim that waits on a paused task", () => {
  const spent = (comments) => {
    const read = tracker("workflow", { comments, labels: ["factory:paused"] });
    read.spend = { comments: [] };
    return budgetOf({
      read,
      config: { budget: { daily_tokens: 100_000_000 } },
      engine: { name: "workflow", identity: BOT },
      now: NOW,
    }).spent;
  };

  it("charges it as a released one", () => {
    const released = spent([claimOf("workflow", { released: "paused" })]);
    const waiting = [claimOf("workflow"), note("security-ending-paused-s2")];
    assert.ok(released > spent([]));
    assert.equal(spent(waiting), released);
  });

  it("charges it once beside its release comment", () => {
    const noted = [claimOf("workflow"), note("security-ending-paused-s2"), totalComment(100)];
    const read = tracker("workflow", { comments: noted, labels: ["factory:paused"] });
    read.spend = { comments: [{ ...totalComment(100), issue: 7 }] };
    const state = budgetOf({
      read,
      config: { budget: { daily_tokens: 100_000_000 } },
      engine: { name: "workflow", identity: BOT },
      now: NOW,
    });
    assert.equal(state.spent, spent([]) + 100);
  });
});

describe("a Claim with an ending note", () => {
  const noted = (why, { claimed, state, labels, extra = [] } = {}) =>
    tracker("workflow", {
      state,
      labels,
      comments: [claimOf("workflow", claimed), note(`security-ending-${why}-s2`), ...extra],
    });
  const stoppedShort = judged({ completed: false, delivery: "unconfirmed" });

  it("is not noted again while the release waits, and is cancelled again", () => {
    for (const why of ["paused", "stopped", "engine-restart"]) {
      for (const labels of [[], ["factory:paused"]]) {
        const actions = run(noted(why, { labels }));
        assert.deepEqual(
          [releasesOf(actions), cancelsOf(actions), notesOf(actions), startsOf(actions)],
          [[], 1, [], 0],
        );
      }
    }
  });

  for (const why of ["paused", "stopped", "engine-restart"]) {
    it(`is released ${why} once the run is found not to have completed`, () => {
      for (const state of ["checking", "needs-decision", "ready-to-merge"]) {
        const actions = run(noted(why, { state }), { evidence: stoppedShort });
        assert.deepEqual(releasesOf(actions), [why], state);
      }
    });

    it(`is released done when the audit completed, whatever the note says: ${why}`, () => {
      const actions = run(noted(why), { evidence: judged() });
      assert.deepEqual(releasesOf(actions), ["done"]);
    });
  }

  it("counts nothing shown as not completed when it was ended on purpose", () => {
    const unknown = judged({ completed: null });
    assert.deepEqual(releasesOf(run(noted("paused"), { evidence: unknown })), ["paused"]);
    assert.deepEqual(releasesOf(run(noted("stopped"), { evidence: unknown })), ["stopped"]);
    assert.deepEqual(releasesOf(run(noted("engine-restart"), { evidence: unknown })), ["done"]);
  });

  it("is released with its note's reason also where a hold takes the task", () => {
    const read = noted("engine-restart", { extra: [unknownTotal] });
    const actions = run(read, { evidence: RUNNING });
    assert.deepEqual([releasesOf(actions), holdsOf(actions)], [["engine-restart"], ["usage"]]);
  });

  it("ends on purpose also when it expired: no hold and no Attempt", () => {
    for (const why of ["paused", "stopped"]) {
      const actions = run(noted(why, { claimed: { expires: OVER } }));
      assert.deepEqual([releasesOf(actions), holdsOf(actions), startsOf(actions)], [[], [], 0]);
    }
  });

  it("does not count from anyone else, or edited", () => {
    for (const other of [{ author: "stranger" }, { editor: "stranger" }]) {
      const read = tracker("workflow", {
        state: "needs-decision",
        comments: [claimOf("workflow"), note("security-ending-paused-s2", other)],
      });
      const actions = run(read, { evidence: stoppedShort });
      assert.deepEqual([releasesOf(actions), cancelsOf(actions)], [[], 0]);
    }
  });

  it("is followed by one new audit after a pause, within two sweeps", () => {
    for (const why of ["paused", "stopped"]) {
      const read = noted(why);
      let started = 0;
      for (let sweeps = 0; sweeps < 4; sweeps += 1) {
        const actions = run(read, { evidence: sweeps < 2 ? stoppedShort : IDLE, claim: "s2" });
        started += startsOf(actions);
        apply(read, actions);
        if (sweeps === 1) assert.equal(started, 1);
      }
      assert.equal(started, 1);
    }
  });
});

describe("the note that the evidence cannot be read", () => {
  const unread = (extra = {}) => tracker("workflow", extra);

  it("is written once, and the next unread sweep takes the hold", () => {
    const read = unread();
    const first = run(read, { evidence: OVERDUE });
    assert.deepEqual(
      [notesOf(first), holdsOf(first), releasesOf(first)],
      [["security-unread-s2"], [], []],
    );
    apply(read, first);
    const second = run(read, { evidence: OVERDUE });
    assert.deepEqual(
      [notesOf(second), holdsOf(second), releasesOf(second)],
      [[], ["delivery", "unattributed"], ["done"]],
    );
    apply(read, second);
    const third = run(read, { evidence: OVERDUE });
    assert.deepEqual([notesOf(third), holdsOf(third), releasesOf(third)], [[], [], []]);
  });

  it("asks about a live Claim that has the note", () => {
    const read = unread({ comments: [claimOf("workflow"), note("security-unread-s2")] });
    const actions = run(read, { evidence: null });
    assert.deepEqual(
      actions.filter((a) => a.type === "ask-evidence").map((a) => a.claim?.claim),
      ["s2"],
    );
  });

  it("does not end a wait that is not past its time", () => {
    const read = unread({ comments: [claimOf("workflow"), note("security-unread-s2")] });
    const actions = run(read);
    assert.deepEqual([holdsOf(actions), releasesOf(actions)], [[], []]);
  });

  it("does not count from anyone else, or edited", () => {
    for (const other of [{ author: "stranger" }, { editor: "stranger" }]) {
      const read = unread({
        comments: [claimOf("workflow"), note("security-unread-s2", other)],
      });
      const actions = run(read, { evidence: OVERDUE });
      assert.deepEqual([holdsOf(actions), notesOf(actions)], [[], ["security-unread-s2"]]);
    }
  });

  it("ends the wait of a release too", () => {
    const read = unread({
      labels: ["factory:paused"],
      comments: [claimOf("workflow"), note("security-unread-s2")],
    });
    const actions = run(read, { evidence: OVERDUE });
    assert.deepEqual([releasesOf(actions), cancelsOf(actions)], [["done"], 1]);
  });
});

describe("a late answer", () => {
  it("inside the two hours leads to the same result as one in time", () => {
    const pass = judged({ result: "pass" });
    const onTime = run(tracker("workflow"), { evidence: pass });
    const late = tracker("workflow");
    apply(late, run(late));
    assert.deepEqual(run(late, { evidence: pass }), onTime);
  });
});

/** Everything a sweep leaves on the tracker that must be there once. */
const left = (read) => {
  const bodies = read.issues[0].comments.map((c) => c.body);
  return {
    labels: [...read.issues[0].labels].sort(),
    claims: bodies.flatMap((b) => {
      const claim = parseClaim(b);
      return claim?.stage === "security" ? [`${claim.claim}:${claim.released ?? "live"}`] : [];
    }),
    notes: notesIn(bodies),
    holds: holdsIn(bodies),
    requests: bodies.filter((b) => b.startsWith("<!-- factory:decision-request")).length,
  };
};

describe("a sweep that stops between two writes", () => {
  const short = judged({ completed: false, delivery: "unconfirmed" });
  const SCENES = {
    "a pause that waits": [PLACES["a pause"], [IDLE, IDLE]],
    "a pause that waits and is then answered": [PLACES["a pause"], [IDLE, short]],
    "a stop that waits and is then answered": [PLACES["a stop"], [IDLE, short]],
    "a hold after a completed audit": [PLACES["the expiry in `checking`"], [judged(), judged()]],
    "a hold after a run that did not complete": [PLACES["the answered result"], [short, short]],
    "an unread note and its hold": [PLACES["the answered result"], [OVERDUE, OVERDUE]],
  };

  /** The tracker after `answers`, then two more sweeps with the last one. */
  const settle = (read, engine, answers) => {
    for (const evidence of [...answers, answers.at(-1), answers.at(-1)]) {
      apply(read, run(read, { engine, evidence }));
    }
    return left(read);
  };

  for (const engine of ["workflow", "orchestrate"]) {
    for (const [what, [given, answers]] of Object.entries(SCENES)) {
      it(`is finished by the next one: ${what}, on the ${engine} engine`, () => {
        const whole = settle(tracker(engine, given(engine)), engine, answers);
        assert.equal(new Set(whole.notes).size, whole.notes.length);
        assert.equal(new Set(whole.holds).size, whole.holds.length);
        const actions = run(tracker(engine, given(engine)), { engine, evidence: answers[0] });
        for (let done = 0; done <= actions.length; done += 1) {
          // The Decision Request and its move are no part of these writes.
          const types = actions.slice(0, done).map((a) => a.type);
          if (types.includes("post-decision-request") && !types.includes("set-state")) continue;
          const read = apply(tracker(engine, given(engine)), actions.slice(0, done));
          assert.deepEqual(settle(read, engine, answers), whole, `after ${done} actions`);
        }
      });
    }
  }
});

describe("label reconciliation", () => {
  for (const [what, place] of [
    ["a pause", "a pause"],
    ["a stop", "a stop"],
    ["a hold", "a hold"],
  ]) {
    it(`undoes no move of ${what}, with the Claim waiting or released`, () => {
      const read = tracker("workflow", { ...PLACES[place]("workflow"), timeline: true });
      apply(read, run(read));
      const labels = [...read.issues[0].labels];
      for (const evidence of [IDLE, IDLE, judged(), judged()]) {
        const actions = run(read, { evidence });
        assert.ok(!actions.some((a) => a.code === "mover-unreadable"));
        assert.deepEqual(
          actions.filter((a) => ["revert-label", "set-state", "remove-label"].includes(a.type)),
          [],
        );
        apply(read, actions);
        assert.deepEqual(read.issues[0].labels, labels);
      }
    });
  }

  it("does judge these labels: a stranger's pause is put back", () => {
    const read = tracker("workflow", { labels: ["factory:paused"], timeline: true });
    read.issues[0].timeline.at(-1).actor = "stranger";
    assert.ok(run(read).some((a) => a.type === "revert-label" && a.label === "factory:paused"));
  });
});

describe("a Claim that a new head has released", () => {
  /** A live, expired Claim on another head; the current head has only `statuses`, without QA. */
  const moved = (engine, third, statuses = []) => {
    const comments = [claimOf(engine, { head: OTHER_HEAD, expires: OVER, third }), knownTotal];
    const read = tracker(engine, { comments });
    read.statuses[HEAD] = statuses;
    return read;
  };

  for (const [name, statuses, last] of [
    ["expired", [], "expired"],
    ["left by an answered Stage", [PASSED], "done"],
  ]) {
    it(`is released as it always was where it is not in force: ${name}`, () => {
      const got = run(moved("workflow", false, statuses), { evidence: null, policy: "private" });
      assert.deepEqual(releasesOf(got), ["stopped", last]);
    });

    it(`is released once where it is in force: ${name}`, () => {
      // An answer by which the Claim can be released, so a second release would show.
      const evidence = judged({ result: "pass" });
      const got = run(moved("workflow", true, statuses), { evidence });
      assert.equal(releasesOf(got).length, 1, JSON.stringify(releasesOf(got)));
    });
  }
});

describe("a noted Claim that a move closes", () => {
  it("is cancelled once in one sweep", () => {
    const read = tracker("workflow", {
      comments: [claimOf("workflow"), note("security-ending-stopped-s2")],
    });
    read.statuses[HEAD] = [check("factory/qa", "failure", "made up")];
    const got = run(read, { evidence: IDLE });
    assert.equal(cancelsOf(got), 1, JSON.stringify(got));
    assert.deepEqual(releasesOf(got), ["stopped"]);
  });
});
