// What the sweep asks of the security evidence for one task, and what the
// shell's reads answer: each condition on its own, over made-up comments, with
// the tracker and the function given as plain functions. It reaches nothing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { renderRestart } from "../cli/src/factory/labels/revert.mjs";
import { securityEvidence } from "../cli/src/factory/security/evidence.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { evidenceReadsOf } from "../cli/src/factory/sweep/evidence-reads.mjs";
import {
  noteMarker,
  releaseClaimBody,
  renderClaimComment,
} from "../cli/src/factory/sweep/markers.mjs";
import {
  evidenceQuestion,
  judgedSecurityClaim,
  otherEngineClaims,
  securityEndingNote,
  waitedOtherClaim,
  withSecurityComments,
} from "../cli/src/factory/sweep/security-evidence.mjs";
import {
  renderHoldRecord,
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";
import { claimsOf } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a1".repeat(20);
const OLD_HEAD = "c3".repeat(20);
const BASE = "b2".repeat(20);
const NOW = Date.parse("2026-12-02T10:00:00Z");
const LATER = "2026-12-02T11:00:00Z";
const isEngine = (login) => String(login).replace("[bot]", "") === "github-actions";
const WORKFLOW = { name: "workflow", identity: BOT };

/** A security Claim comment, of the engine and on HEAD unless `given` says otherwise. */
function claimComment(id, given = {}) {
  const { head = HEAD, third, released, author = BOT, editor, ...extra } = given;
  const claim = {
    engine: "workflow",
    claim: `c${id}`,
    stage: "security",
    attempt: 1,
    run: "900",
    expires: LATER,
    ...extra,
  };
  let body = head ? renderSecurityClaimComment(claim, head) : renderClaimComment(claim);
  // The third line stands under the head line; a Claim without a head has a line of text there.
  if (third) {
    body = head
      ? withClaimBase(body, BASE)
      : `${body}\n<!-- factory:claim-delivery v=1 confidential base=${BASE} -->`;
  }
  if (released) body = releaseClaimBody(body, released);
  return { id, author, editor, body, createdAt: "2026-12-02T09:00:00Z" };
}

const engineSays = (id, body) => ({ id, author: BOT, body, createdAt: "2026-12-02T09:30:00Z" });
const holdOf = (id, kind, claim, head = HEAD) =>
  engineSays(id, renderHoldRecord({ kind, claim, head, pull: 5 }));
const statusOf = (state, description = "passed") => ({
  [HEAD]: [
    {
      context: SECURITY_CONTEXT,
      state,
      description,
      creator: BOT,
      createdAt: "2026-12-02T09:10:00Z",
    },
  ],
});
const REFUSED = statusOf("error", refusalDescription("advisories-token"));

const taskOf = (given = {}) => ({
  number: 7,
  state: "checking",
  open: true,
  paused: false,
  pausedByEngine: false,
  stopped: false,
  truncated: false,
  unsupported: false,
  head: HEAD,
  floor: 0,
  nowMs: NOW,
  policy: "confidential",
  records: [],
  statuses: {},
  engine: WORKFLOW,
  ...given,
});

const question = (comments, given = {}) =>
  evidenceQuestion({
    task: taskOf(given),
    comments,
    claims: claimsOf({ comments }, given.engine ?? WORKFLOW),
    isEngine,
  });
const asks = (comments, given) => Boolean(question(comments, given)?.claim);

describe("when a Claim's evidence is asked", () => {
  const live = [claimComment(1)];

  it("asks for no live Claim that nothing ends", () => {
    assert.equal(question(live), null);
    assert.equal(question(live, { statuses: statusOf("pending") }), null);
  });

  for (const [what, given] of [
    ["a success status", { statuses: statusOf("success") }],
    ["a failure status", { statuses: statusOf("failure") }],
    ["an error status", { statuses: statusOf("error") }],
    ["a passed expiry", { nowMs: Date.parse(LATER) }],
    ["a pause", { paused: true }],
    ["a stop", { stopped: true }],
  ]) {
    it(`asks for a live Claim after ${what}`, () => assert.equal(asks(live, given), true));
  }

  it("asks for a live Claim with its own hold, and not with another's", () => {
    assert.equal(asks([...live, holdOf(2, "technical", "c1")], { paused: true }), true);
    assert.equal(asks([...live, holdOf(2, "technical", "c1")]), true);
    assert.equal(asks([...live, holdOf(2, "technical", "zz")]), false);
  });

  for (const why of ["paused", "stopped", "engine-restart"]) {
    it(`asks for a live Claim with an ending note: ${why}`, () => {
      const note = engineSays(2, noteMarker(`security-ending-${why}-c1`));
      assert.equal(asks([...live, note]), true);
      assert.equal(asks([...live, { ...note, author: "stranger" }]), false);
      assert.equal(securityEndingNote([note], isEngine, "c1"), why);
      assert.equal(securityEndingNote([note], isEngine, "c2"), null);
    });
  }

  it("asks for a released Claim in `checking` with the label off", () => {
    const released = [claimComment(1, { released: "done" })];
    assert.equal(asks(released), true);
    assert.equal(asks(released, { paused: true }), false);
    assert.equal(asks(released, { state: "queued" }), false);
  });

  for (const kind of ["delivery", "unattributed", "technical", "usage"]) {
    it(`asks for a released Claim with a ${kind} hold in \`checking\` alone`, () => {
      const comments = [claimComment(1, { released: "held" }), holdOf(2, kind, "c1")];
      assert.equal(asks(comments), true);
      assert.equal(asks(comments, { state: "queued" }), false);
      assert.equal(asks(comments, { paused: true }), false);
    });
  }

  for (const [what, outcome, tokens] of [
    ["an unknown token total", "done", "unknown"],
    ["a limit stop", "stopped:turns", 12],
  ]) {
    it(`asks for a live Claim that a release comment with ${what} will hold`, () => {
      const release = renderReleaseComment({
        claim: "c1",
        stage: "security",
        attempt: 1,
        outcome,
        tokens,
      });
      assert.equal(asks([...live, engineSays(2, release)]), true);
      assert.equal(asks([...live, { ...engineSays(2, release), author: "stranger" }]), false);
    });
  }

  it("asks under the engine's pause for a refusal that no comment says", () => {
    const comments = [claimComment(1, { released: "paused" })];
    const paused = { paused: true, pausedByEngine: true, statuses: REFUSED };
    assert.equal(asks(comments, paused), true);
    assert.equal(asks(comments, { ...paused, pausedByEngine: false }), false);
    assert.equal(asks(comments, { ...paused, statuses: statusOf("error") }), false);
    const said = engineSays(2, noteMarker("refused-security-c1"));
    assert.equal(asks([...comments, said], paused), false);
    assert.equal(asks([...comments, holdOf(2, "technical", "c1")], paused), false);
  });

  it("asks only when the Claim is in force", () => {
    const given = { statuses: statusOf("success") };
    for (const policy of ["absent", "private"]) {
      assert.equal(question(live, { ...given, policy }), null);
      assert.equal(asks([claimComment(1, { third: true })], { ...given, policy }), true);
      assert.equal(asks(live, { ...given, policy, records: ["c1"] }), true);
    }
    assert.equal(
      question([claimComment(1, { third: true })], { ...given, policy: "unreadable" }),
      null,
    );
    assert.equal(question(live, { ...given, open: false }), null);
  });

  it("takes no read for a Claim whose body answers alone", () => {
    const given = { statuses: statusOf("success") };
    assert.equal(question([claimComment(1, { third: true })], given).claim.local, false);
    assert.equal(question([claimComment(1)], given).claim.local, true);
    assert.equal(question([claimComment(1, { third: true, head: null })], given).claim.local, true);
  });
});

describe("which Claim is judged", () => {
  const judged = (comments, given = {}) =>
    judgedSecurityClaim({
      claims: claimsOf({ comments }, WORKFLOW),
      comments,
      holds: [],
      floor: 0,
      head: HEAD,
      ...given,
    })?.claim ?? null;

  it("is the newest on the current head", () => {
    assert.equal(judged([claimComment(1), claimComment(2)]), "c2");
    assert.equal(judged([claimComment(1), claimComment(2, { head: OLD_HEAD })]), "c1");
    assert.equal(
      judged([claimComment(1), claimComment(2, { head: OLD_HEAD })], { head: undefined }),
      "c2",
    );
  });

  it("is not one that lost its race, nor one before a restart", () => {
    assert.equal(judged([claimComment(1), claimComment(2, { released: "lost-race" })]), "c1");
    assert.equal(judged([claimComment(1)], { floor: 1 }), null);
    const restart = engineSays(2, renderRestart({ at: LATER, kind: "unpause", actor: "owner" }));
    assert.equal(question([claimComment(1), restart], { statuses: statusOf("success") }), null);
  });

  it("takes the head from its hold record without a head line", () => {
    const comments = [claimComment(1, { head: null })];
    assert.equal(judged(comments), "c1");
    assert.equal(judged(comments, { holds: [{ claim: "c1", head: OLD_HEAD }] }), null);
  });
});

describe("the look before a start", () => {
  const look = (comments, given) => Boolean(question(comments, given)?.look);

  it("follows a Claim that was ended on purpose, in `checking`", () => {
    for (const released of ["paused", "stopped", "question"]) {
      assert.equal(look([claimComment(1, { released })]), true);
    }
    assert.equal(look([claimComment(1, { released: "done" })]), false);
    const live = claimComment(1);
    const note = (why) => engineSays(2, noteMarker(`security-ending-${why}-c1`));
    assert.equal(look([live, note("paused")]), true);
    assert.equal(look([live, note("stopped")]), true);
    assert.equal(look([live, note("engine-restart")]), false);
    assert.equal(look([live, note("paused")], { state: "queued" }), false);
  });

  it("follows a refused Claim", () => {
    assert.equal(look([claimComment(1)], { statuses: REFUSED }), true);
  });

  it("asks for older comments only under a confidential policy with more than 100", () => {
    const ended = [claimComment(1, { released: "paused" })];
    assert.equal(question(ended, { truncated: true }).older, true);
    assert.equal(question(ended).older, false);
    const third = [claimComment(1, { released: "paused", third: true })];
    assert.equal(question(third, { truncated: true, policy: "private" }).older, false);
  });

  it("asks for older comments under the engine's pause that nothing supports", () => {
    const paused = { paused: true, pausedByEngine: true, truncated: true, unsupported: true };
    assert.equal(question([], paused).older, true);
    assert.equal(question([], { ...paused, paused: false }), null);
    assert.equal(question([], { ...paused, pausedByEngine: false }), null);
    assert.equal(question([], { ...paused, unsupported: false }), null);
    assert.equal(question([], { ...paused, truncated: false }), null);
  });
});

describe("a task that is paused, stopped or held", () => {
  const theirs = claimComment(3, { engine: "orchestrate", author: "Dev" });
  const ended = claimComment(1, { released: "paused" });

  for (const [what, given, extra] of [
    ["paused", { paused: true }, []],
    ["stopped", { stopped: true }, []],
    ["held", {}, [holdOf(4, "delivery", "c9")]],
  ]) {
    it(`asks nothing that only serves a start when ${what}`, () => {
      const got = question([ended, theirs, ...extra], { truncated: true, ...given });
      assert.deepEqual([got?.look ?? false, got?.authors ?? []], [false, []]);
      assert.equal(got?.older ?? false, false);
    });
  }
});

describe("a security Claim of the other engine", () => {
  const other = (given = {}) => claimComment(3, { engine: "orchestrate", author: "Dev", ...given });
  const found = (comment, given = {}) =>
    otherEngineClaims({
      comments: [comment],
      engine: WORKFLOW,
      head: HEAD,
      holds: [],
      floor: 0,
      confidential: true,
      ...given,
    }).length;

  it("stands on this head unless something says it does not", () => {
    assert.equal(found(other()), 1);
    assert.equal(found(other({ released: "done" })), 1);
    assert.equal(found(other({ engine: "workflow" })), 0);
    assert.equal(found(other({ stage: "qa" })), 0);
    assert.equal(found(other({ head: OLD_HEAD })), 0);
    assert.equal(found(other(), { floor: 3 }), 0);
    for (const released of ["lost-race", "paused", "stopped", "question"]) {
      assert.equal(found(other({ released })), 0, released);
    }
  });

  it("counts without a confidential policy only with the third line", () => {
    assert.equal(found(other(), { confidential: false }), 0);
    assert.equal(found(other({ third: true }), { confidential: false }), 1);
  });

  it("does not count when someone else edited it", () => {
    assert.equal(found(other({ editor: "stranger" })), 0);
    assert.equal(found(other({ editor: "dev" })), 1);
  });

  it("needs the Workflow identity on the Orchestrate engine", () => {
    const engine = { name: "orchestrate", identity: "dev" };
    const theirs = (author) => found(other({ engine: "workflow", author }), { engine });
    assert.equal(theirs("github-actions"), 1);
    assert.equal(theirs("owner"), 0);
  });

  it("needs a writer elsewhere, and is waited for until two hours past its expiry", () => {
    const candidates = [{ claim: "c3", author: "Dev", expires: LATER }];
    const waited = (writers, nowMs = NOW) =>
      waitedOtherClaim(candidates, { engine: WORKFLOW, writers, nowMs });
    assert.equal(waited(undefined).unknown, true);
    assert.equal(waited(null).unknown, true);
    assert.deepEqual(waited([]), { unknown: false, claim: null, overdue: false });
    assert.equal(waited(["dev"]).claim.claim, "c3");
    const due = Date.parse(LATER) + 2 * 3_600_000;
    assert.equal(waited(["dev"], due - 1).overdue, false);
    assert.equal(waited(["dev"], due).overdue, true);
    const orchestrate = { engine: { name: "orchestrate" }, nowMs: NOW };
    assert.equal(waitedOtherClaim(candidates, orchestrate).claim.claim, "c3");
  });

  it("is looked for in `checking` only, and its author asked about", () => {
    assert.deepEqual(question([other()]).authors, ["Dev"]);
    assert.equal(question([other()]).look, true);
    assert.equal(question([other()], { state: "queued" }), null);
    assert.equal(question([other()], { head: undefined }), null);
  });
});

describe("the older comments that are added", () => {
  it("are those a security judgement rests on, and no other", () => {
    const full = [
      claimComment(1),
      engineSays(2, renderHoldRecord({ kind: "technical", claim: "c1", head: HEAD, pull: 5 })),
      engineSays(3, renderRestart({ at: LATER, kind: "unpause", actor: "owner" })),
      engineSays(4, noteMarker("refused-security-c1")),
      engineSays(5, noteMarker("security-ending-paused-c1")),
      engineSays(6, noteMarker("security-unread-c1")),
      engineSays(7, noteMarker("refused-plan-c1")),
      claimComment(8, { stage: "plan" }),
      { ...engineSays(9, noteMarker("security-unread-c1")), author: "stranger" },
      claimComment(10),
    ];
    const got = withSecurityComments([full[9]], full, isEngine);
    assert.deepEqual(
      got.comments.map((c) => c.id),
      [1, 2, 3, 4, 5, 6, 10],
    );
    assert.deepEqual([...got.older].sort(), ["1", "2", "3", "4", "5", "6"]);
  });
});

/** The shell's reads over made-up answers, and what they were asked. */
function reads({ tracker = {}, evidence, host, policy = "confidential" } = {}) {
  const seen = { repository: 0, comments: [], writers: [], evidence: [], lines: [] };
  const made = evidenceReadsOf({
    policy,
    gh: () => assert.fail("no request is made here"),
    wait: () => {},
    slug: "o/r",
    engine: WORKFLOW,
    host,
    log: (line) => seen.lines.push(line),
    evidence: (deps, input) => {
      seen.evidence.push({ deps, input });
      return evidence ? evidence(deps, input) : { state: "judged" };
    },
    tracker: {
      repository: () => {
        seen.repository += 1;
        return (tracker.repository ?? (() => ({ id: 1, defaultBranch: "main" })))();
      },
      readIssueComments: (issue) => {
        seen.comments.push(issue);
        return (tracker.readIssueComments ?? (() => []))(issue);
      },
      readWriters: (logins) => {
        seen.writers.push(logins);
        return (tracker.readWriters ?? ((all) => all))(logins);
      },
    },
  });
  const answered = (list, now = NOW, issues = []) =>
    made.answered(made.capability({ issues }), { asks: list, read: { issues }, now });
  return { made, seen, answered };
}

const claimAsk = (issue, given = {}) => ({
  issue,
  task: taskOf({ number: issue }),
  claim: {
    value: { claim: `c${issue}`, stage: "security" },
    claim: `c${issue}`,
    body: "body",
    head: HEAD,
    status: null,
    local: false,
    ...given,
  },
  look: false,
  older: false,
  authors: [],
});
const lookAsk = (issue) => ({ ...claimAsk(issue), claim: null, look: true });

describe("the shell's reads", () => {
  it("hand the function what the sweep holds", () => {
    const host = { recorded: () => false };
    const { seen, answered } = reads({ host, policy: "private" });
    const got = answered([claimAsk(7), claimAsk(8)]);
    assert.deepEqual(got.answers[7], { looked: false, claim: "c7", evidence: { state: "judged" } });
    const { deps, input } = seen.evidence.find((e) => e.input.issue === 7);
    assert.deepEqual(input, {
      repository: "o/r",
      source: 1,
      branch: "main",
      issue: 7,
      claim: { claim: "c7", stage: "security" },
      body: "body",
      head: HEAD,
      status: null,
      policy: { state: "private" },
      carry: null,
    });
    assert.equal(deps.host.recorded, host.recorded);
    assert.equal(deps.now, NOW);
    assert.equal(seen.evidence[0].deps.reads, seen.evidence[1].deps.reads);
    assert.equal(seen.repository, 1);
  });

  it("read for five tasks at most, and each task gets its turn", () => {
    const list = Array.from({ length: 8 }, (_, i) => claimAsk(i + 1));
    const reached = new Set();
    for (let minute = 0; minute < 60; minute++) {
      const { answered } = reads();
      const numbers = Object.keys(answered(list, NOW + minute * 60_000).answers);
      assert.equal(numbers.length, 5);
      for (const n of numbers) reached.add(n);
    }
    assert.equal(reached.size, 8);
  });

  it("choose by the hash of the start time and the issue", () => {
    const list = Array.from({ length: 8 }, (_, i) => claimAsk(i + 1));
    const order = (numbers) =>
      numbers
        .map((n) => [createHash("sha256").update(`2026-12-02T10:00:00.000Z#${n}`).digest("hex"), n])
        .sort()
        .map(([, n]) => n);
    const { answered } = reads();
    assert.deepEqual(
      Object.keys(answered(list).answers).map(Number).sort(),
      order(list.map((a) => a.issue))
        .slice(0, 5)
        .sort(),
    );
  });

  it("count a task whose older comments are read among the five", () => {
    const readIssueComments = () => [];
    const { answered } = reads({ tracker: { readIssueComments } });
    const list = Array.from({ length: 6 }, (_, i) => ({ ...lookAsk(i + 1), older: true }));
    assert.equal(Object.keys(answered(list).answers).length, 5);
  });

  it("count no task that takes no read among the five", () => {
    const list = [
      ...Array.from({ length: 5 }, (_, i) => claimAsk(i + 1)),
      claimAsk(6, { local: true }),
      lookAsk(7),
    ];
    const { answered } = reads();
    assert.equal(Object.keys(answered(list).answers).length, 7);
  });

  it("make one answer of two questions about a task, in either order", () => {
    for (const list of [
      [claimAsk(7), lookAsk(7)],
      [lookAsk(7), claimAsk(7)],
    ]) {
      const got = reads().answered(list).answers[7];
      assert.deepEqual([got.looked, got.claim], [true, "c7"]);
    }
  });

  it("ask for no repository when no Claim is asked about", () => {
    const { seen, answered } = reads();
    assert.deepEqual(answered([lookAsk(7)]).answers, { 7: { looked: true } });
    assert.equal(seen.repository, 0);
  });

  for (const [what, repository] of [
    ["without an id", () => ({ defaultBranch: "main" })],
    ["without a default branch", () => ({ id: 1 })],
    [
      "that cannot be read",
      () => {
        throw new Error("boom");
      },
    ],
  ]) {
    it(`reach nothing with a repository ${what}`, () => {
      const { seen, answered } = reads({ tracker: { repository } });
      const got = answered([claimAsk(7), claimAsk(8)]);
      assert.equal(got.answers[7].evidence.reached, false);
      assert.equal(got.answers[8].evidence.state, "wait");
      assert.equal(seen.repository, 1);
      assert.equal(seen.evidence.length, 0);
      assert.deepEqual(seen.lines, [
        "notice: the repository could not be read: the security evidence waits",
      ]);
    });
  }

  it("say one fixed line for an error of the function", () => {
    const { seen, answered } = reads({
      evidence: () => {
        throw new Error("SECRET-VALUE");
      },
    });
    assert.equal(answered([claimAsk(7)]).answers[7].evidence.reached, false);
    assert.deepEqual(seen.lines, [
      "notice #7: the security evidence could not be judged: the task waits",
    ]);
  });

  it("say that the comments could not be read, and answer no more for the task", () => {
    const readIssueComments = () => {
      throw new Error("boom");
    };
    const { seen, answered } = reads({ tracker: { readIssueComments } });
    const got = answered([{ ...claimAsk(7), look: true, older: true, authors: ["dev"] }]);
    assert.deepEqual(got.answers[7], { looked: true, failed: true });
    assert.equal(seen.writers.length + seen.evidence.length, 0);
    assert.equal(seen.lines.length, 1);
  });

  it("ask for each author's access at most once in a sweep", () => {
    const { seen, answered } = reads({ tracker: { readWriters: () => ["dev"] } });
    const got = answered([
      { ...lookAsk(7), authors: ["dev", "stranger"] },
      { ...lookAsk(8), authors: ["dev", "stranger", "new"] },
    ]);
    assert.deepEqual(seen.writers.flat().sort(), ["dev", "new", "stranger"]);
    assert.deepEqual([got.answers[7].writers, got.answers[8].writers], [["dev"], ["dev"]]);
    const again = reads({
      tracker: {
        readWriters: () => {
          throw new Error("boom");
        },
      },
    });
    const failed = again.answered([
      { ...lookAsk(7), authors: ["dev"] },
      { ...lookAsk(8), authors: ["dev"] },
    ]);
    assert.deepEqual([failed.answers[7].writers, failed.answers[8].writers], [null, null]);
    assert.equal(again.seen.writers.length, 1);
  });

  it("answer null when write access cannot be read", () => {
    const readWriters = () => {
      throw new Error("boom");
    };
    const { seen, answered } = reads({ tracker: { readWriters } });
    const got = answered([{ ...lookAsk(7), authors: ["dev"] }]);
    assert.equal(got.answers[7].writers, null);
    assert.equal(seen.lines.length, 1);
  });

  it("judge the Claim that only the older comments show, with its record", () => {
    const full = [claimComment(1, { released: "done" })];
    const recorded = new Set(["c1"]);
    const { seen, answered } = reads({
      policy: "private",
      host: { recorded: (claim) => recorded.has(claim) },
      tracker: { readIssueComments: () => full },
    });
    const task = taskOf({ policy: "private", truncated: true });
    const ask = { issue: 7, task, claim: null, look: true, older: true, authors: [] };
    const got = answered([ask], NOW, [{ number: 7, comments: [] }]);
    assert.deepEqual(got.records, ["c1"]);
    assert.equal(got.answers[7].comments, full);
    assert.equal(got.answers[7].claim, "c1");
    assert.equal(seen.evidence.length, 1);
  });

  it("take the records of the engine's own security Claims", () => {
    const { made } = reads({ host: { recorded: () => true } });
    const issues = [
      {
        number: 7,
        comments: [
          claimComment(1),
          claimComment(2, { stage: "plan" }),
          claimComment(3, { engine: "orchestrate" }),
        ],
      },
    ];
    assert.deepEqual(made.capability({ issues }), { policy: "confidential", records: ["c1"] });
    assert.deepEqual(reads().made.capability({ issues }).records, []);
  });
});

describe("a run on this computer that never started", () => {
  const claim = { claim: "c1", engine: "orchestrate", stage: "security", expires: LATER };
  const judge = ({ recorded, running }) =>
    securityEvidence(
      {
        gh: () => assert.fail("no request is made here"),
        wait: () => {},
        reads: {},
        now: NOW,
        log: () => {},
        host: { recorded: () => recorded, running: () => running },
      },
      {
        repository: "o/r",
        source: 1,
        branch: "main",
        issue: 7,
        claim,
        body: claimComment(1, { engine: "orchestrate", claim: "c1", third: true }).body,
        head: HEAD,
        status: null,
        policy: { state: "confidential" },
        carry: null,
      },
    );

  it("is judged at once, as one that never executed", () => {
    const got = judge({ recorded: false, running: false });
    assert.deepEqual([got.state, got.reason, got.executed], ["judged", "record-missing", false]);
  });
});

describe("a run on this computer that still runs", () => {
  it("counts as executed without a record", () => {
    const claim = { claim: "c1", engine: "orchestrate", stage: "security", expires: LATER };
    const got = securityEvidence(
      {
        gh: () => assert.fail("no request is made here"),
        wait: () => {},
        reads: {},
        now: NOW,
        log: () => {},
        host: { recorded: () => false, running: () => true },
      },
      {
        repository: "o/r",
        source: 1,
        branch: "main",
        issue: 7,
        claim,
        body: claimComment(1, { engine: "orchestrate", claim: "c1" }).body,
        head: HEAD,
        status: null,
        policy: { state: "confidential" },
        carry: null,
      },
    );
    assert.deepEqual([got.reason, got.executed], ["claim-lines", true]);
  });
});

describe("a void Claim on this computer", () => {
  const judge = (recorded, running) =>
    securityEvidence(
      {
        gh: () => assert.fail("no request is made here"),
        wait: () => {},
        reads: {},
        now: NOW,
        log: () => {},
        host: { recorded: () => recorded, running: () => running },
      },
      {
        repository: "o/r",
        source: 1,
        branch: "main",
        issue: 7,
        claim: { claim: "c1", engine: "orchestrate", stage: "security", voided: true },
        body: "",
        head: HEAD,
        status: null,
        policy: { state: "confidential" },
        carry: null,
      },
    );

  it("was executed when a record or a run shows it, and else is not known", () => {
    assert.deepEqual(
      [judge(true, false), judge(false, true), judge(false, false)].map((g) => [
        g.reason,
        g.executed,
      ]),
      [
        ["claim-void", true],
        ["claim-void", true],
        ["claim-void", null],
      ],
    );
  });
});

describe("the host's settings in one sweep", () => {
  for (const [what, settings] of [
    ["read", () => ({})],
    [
      "refused",
      () => {
        throw new Error("boom");
      },
    ],
  ]) {
    it(`are ${what} at most once, and only when needed`, () => {
      let read = 0;
      const host = {
        recorded: () => true,
        running: () => false,
        get settings() {
          read += 1;
          return settings();
        },
      };
      const { answered } = reads({ host, evidence: (deps) => deps.host.settings });
      answered([lookAsk(9)]);
      assert.equal(read, 0);
      answered([claimAsk(7), claimAsk(8)]);
      assert.equal(read, 1);
    });
  }

  it("leaves a run that never started out of the five", () => {
    const host = { recorded: () => false, running: () => false };
    const { answered } = reads({ host });
    const value = (i) => ({ claim: `c${i}`, stage: "security", engine: "orchestrate" });
    const list = Array.from({ length: 7 }, (_, i) => claimAsk(i + 1, { value: value(i + 1) }));
    assert.equal(Object.keys(answered(list).answers).length, 7);
  });
});

describe("the read of all comments of one issue", () => {
  const node = (id) => ({
    databaseId: id,
    author: { login: "dev" },
    editor: id === 2 ? { login: "other" } : null,
    body: `b${id}`,
    createdAt: LATER,
  });
  const trackerOver = (pages) => {
    const asked = [];
    const gh = (args) => {
      asked.push(args);
      const comments = pages[asked.length - 1];
      const data = { repository: { issue: { comments } } };
      return comments
        ? { status: 0, stdout: JSON.stringify({ data }), stderr: "" }
        : { status: 1, stdout: "", stderr: "boom" };
    };
    return { asked, tracker: createGithubTracker({ gh, repo: "o/r" }) };
  };
  const page = (ids, endCursor) => ({
    pageInfo: { hasNextPage: endCursor !== undefined, endCursor },
    nodes: ids.map(node),
  });

  it("reads every page, with who last edited each comment", () => {
    const { asked, tracker } = trackerOver([page([1, 2], "next"), page([3])]);
    const got = tracker.readIssueComments(7);
    assert.deepEqual(
      got.map((c) => [c.id, c.editor]),
      [
        [1, null],
        [2, "other"],
        [3, null],
      ],
    );
    assert.ok(asked[0].includes("number=7"));
    assert.ok(asked[1].includes("after=next"));
  });

  it("throws rather than give a part", () => {
    for (const pages of [[page([1], "next")], [{ nodes: [node(1)] }]]) {
      assert.throws(() => trackerOver(pages).tracker.readIssueComments(7));
    }
  });
});
