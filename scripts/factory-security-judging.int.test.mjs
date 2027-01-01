// What the sweep does with the answer of the security evidence for a task in
// `checking`, on both engines: every row, with a status that says anything
// else. The core is given made-up answers, and nothing reaches a network.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { SECURITY_CONTEXT, securityFixMarker } from "../cli/src/factory/checks/security.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { evidenceReadsOf } from "../cli/src/factory/sweep/evidence-reads.mjs";
import { carriedHead } from "../cli/src/factory/sweep/security-evidence.mjs";
import { renderResolvedNote } from "../cli/src/factory/sweep/resolve-notes.mjs";
import {
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { noteMarker, renderClaimComment } from "../cli/src/factory/sweep/markers.mjs";
import { refusalReason } from "../cli/src/factory/sweep/refusal-pause.mjs";
import { liveClaimsOf, sweep } from "../cli/src/factory/sweep/sweep-core.mjs";
import { renderDecisionRequest } from "../cli/src/factory/decision/request.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";
import { createStandIn, parseCall, stateOfFixture } from "./factory-github-stand-in.mjs";

const BOT = "github-actions[bot]";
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

const claimOf = (engine, { id = 2, released, head = HEAD, third = true, ...extra } = {}) => {
  let body = renderSecurityClaimComment(
    {
      engine,
      claim: `s${id}`,
      stage: "security",
      attempt: 1,
      run: "900",
      expires: "2026-12-02T11:00:00Z",
      ...extra,
    },
    head,
  );
  if (third) body = withClaimBase(body, BASE);
  if (released) body = body.replace(" -->", ` released=${released} -->`);
  return { id, author: BOT, createdAt: "2026-12-02T09:00:00Z", body };
};
const says = (state, description, claim = "s2") => ({
  context: SECURITY_CONTEXT,
  state,
  description,
  creator: BOT,
  createdAt: "2026-12-02T09:30:00Z",
  targetUrl: `https://github.com/o/r/issues/7#${claim}`,
});
const PASSED = says("success", "passed");
const QA = {
  context: "factory/qa",
  state: "success",
  description: "passed",
  creator: BOT,
  createdAt: "2026-12-02T09:30:00Z",
};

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
const WAIT = { state: "wait", running: false, reached: true, overdue: false };
const LOST = { delivery: "unconfirmed" };
const FOREIGN = { authority: "unattributed" };

/** One run of the core. `evidence` is the answer for `claim`; `policy` the reporting policy. */
function run(given) {
  const { engine = "workflow", comments = [], statuses = [], policy = "confidential" } = given;
  const { evidence, claim = "s2", looked = true, records = [], qa = true } = given;
  const read = structuredClone(FIXTURE.read);
  const [build] = read.issues[0].comments;
  build.body = build.body.replace("engine=workflow", `engine=${engine}`);
  read.issues[0].comments.push(...comments);
  Object.assign(read.issues[0], given.issue);
  read.writers = ["owner"];
  read.statuses = { [HEAD]: [...statuses, ...(qa ? [QA] : [])], ...given.statusesAt };
  const answer = { looked, ...(evidence ? { claim, evidence } : {}), ...given.answer };
  const actions = sweep({
    read,
    config: {},
    killSwitch: "true",
    now: NOW,
    ctx: {
      engine: { name: engine, identity: BOT },
      run: "1001",
      nonce: (issue, attempt) => `n${issue}a${attempt}`,
      capabilities: { securityEvidence: { policy, records, answers: { 7: answer } } },
    },
  });
  const of = (type) => actions.filter((a) => a.type === type);
  return {
    actions,
    moves: of("set-state").map((a) => a.to),
    starts: of("start-stage").map((a) => a.stage),
    holds: of("comment").flatMap(
      (a) => /^<!-- factory:hold v=1 kind=(\w+)/.exec(a.body)?.[1] ?? [],
    ),
    notes: of("comment").filter((a) => a.body.includes("factory:check-failed")),
    requests: of("post-decision-request"),
    passes: of("write-security-pass"),
    releases: of("release"),
  };
}

for (const engine of ["workflow", "orchestrate"]) {
  const claim = (given) => claimOf(engine, given);
  const on = (given) => run({ engine, comments: [claim(given?.claimed)], ...given });
  const quiet = (got) => {
    assert.deepEqual([got.moves, got.starts, got.holds, got.requests], [[], [], [], []]);
  };

  describe(`rule 6 on the ${engine} engine`, () => {
    for (const status of [
      PASSED,
      says("failure", "no audit result"),
      says("failure", "held for a maintainer"),
    ]) {
      it(`waits, whatever the status says: ${status.description}`, () => {
        quiet(on({ evidence: WAIT, statuses: [status] }));
        quiet(on({ statuses: [status] }));
      });
    }

    it("moves the task on a pass", () => {
      const got = on({ evidence: judged({ result: "pass" }), statuses: [PASSED] });
      assert.deepEqual(got.moves, ["ready-to-merge"]);
      assert.deepEqual([got.holds, got.passes], [[], []]);
    });

    for (const [what, status] of [
      ["no audit result", says("failure", "no audit result")],
      ["a passed of another Claim", says("success", "passed", "s9")],
      ["none", null],
    ]) {
      it(`writes the pass first when the status of this Claim says ${what}`, () => {
        const got = on({ evidence: judged({ result: "pass" }), statuses: status ? [status] : [] });
        assert.deepEqual(got.passes, [
          { type: "write-security-pass", issue: 7, head: HEAD, claim: "s2" },
        ]);
        assert.deepEqual(got.moves, ["ready-to-merge"]);
        const types = got.actions.map((a) => a.type);
        assert.ok(types.indexOf("write-security-pass") < types.indexOf("set-state"));
      });
    }

    it("writes a pass while QA is open, and moves in the next sweep", () => {
      const first = on({ evidence: judged({ result: "pass" }), qa: false, statuses: [] });
      assert.deepEqual([first.passes.length, first.moves], [1, []]);
      assert.ok(!first.starts.includes("security"));
      const next = on({
        claimed: { released: "done" },
        evidence: judged({ result: "pass" }),
        statuses: [PASSED],
      });
      assert.deepEqual([next.passes, next.moves], [[], ["ready-to-merge"]]);
    });

    for (const [what, answer, holds] of [
      ["a completed audit without a receipt", judged(LOST), ["delivery"]],
      ["a foreign result", judged(FOREIGN), ["unattributed"]],
      [
        "nothing that shows completion",
        judged({ ...LOST, ...FOREIGN, completed: null }),
        ["delivery", "unattributed"],
      ],
      [
        "a run that did not complete",
        judged({ ...LOST, completed: false }),
        ["technical", "delivery", "unattributed"],
      ],
      ["a receipt but no completion", judged({ completed: false }), ["technical", "unattributed"]],
      ["any other result", judged(), ["technical"]],
    ]) {
      it(`holds for ${what}, also under a forged passed`, () => {
        for (const released of [undefined, "done"]) {
          const got = on({ claimed: { released }, evidence: answer, statuses: [PASSED] });
          assert.deepEqual(got.holds, holds);
          assert.deepEqual([got.moves, got.starts, got.passes], [[], [], []]);
        }
      });
    }

    for (const [what, answer, status] of [
      ["a held report", judged({ result: "held" }), PASSED],
      ["a status that says held", judged(), says("failure", "held for a maintainer")],
    ]) {
      it(`asks a person once for ${what}`, () => {
        const first = on({ evidence: answer, statuses: [status] });
        assert.deepEqual(first.moves, ["needs-decision"]);
        assert.deepEqual([first.notes.length, first.requests.length], [1, 1]);
        assert.match(first.notes[0].body, /stage=security head=a{40}/);
        assert.match(first.requests[0].body, /security/);
        assert.doesNotMatch(`${first.notes[0].body}${first.requests[0].body}`, /found|finding/i);
        const at = (action) => first.actions.indexOf(action);
        assert.ok(at(first.notes[0]) < at(first.requests[0]));
        assert.ok(first.actions.some((a) => a.type === "release" && a.reason === "done"));
        // Stopped after the note and the request: the next sweep only moves.
        const written = [
          { id: 3, author: BOT, body: first.notes[0].body },
          { id: 4, author: BOT, body: first.requests[0].body },
        ];
        const next = on({ comments: [claim(), ...written], evidence: answer, statuses: [status] });
        assert.deepEqual([next.notes, next.requests, next.moves], [[], [], ["needs-decision"]]);
      });
    }

    it("asks for a delivered report though a newer request asks something else", () => {
      const other = renderDecisionRequest({
        attempt: 1,
        plan: 1,
        kinds: ["questions"],
        title: "made up",
        intro: "made up",
        questions: [{ question: "made up", options: ["a", "b"] }],
      });
      const got = on({
        comments: [claim(), { id: 3, author: BOT, body: other }],
        evidence: judged({ result: "held" }),
        statuses: [PASSED],
      });
      assert.equal(got.requests.length, 1);
    });

    it("writes one request when a person must decide on the last Attempt", () => {
      // Two builds of the three have failed, so this result is the last Attempt.
      const spent = [3, 4].map((id) => ({
        id,
        author: BOT,
        createdAt: "2026-12-02T08:00:00Z",
        body: renderClaimComment({
          engine,
          claim: `b${id}`,
          stage: "build",
          attempt: id - 2,
          run: "900",
          expires: "2026-12-02T09:00:00Z",
          released: "failed",
        }),
      }));
      const [pull] = FIXTURE.read.issues[0].pulls;
      const got = run({
        engine,
        issue: { pulls: [{ ...pull, branch: "factory/7/attempt-2" }] },
        comments: [...spent, claim({ id: 5 })],
        claim: "s5",
        evidence: judged({ result: "held" }),
      });
      assert.equal(got.requests.length, 1);
      assert.match(got.requests[0].body, /decision-context v=1 plan=\d+ kinds=security /);
      assert.deepEqual(got.moves, ["needs-decision"]);
    });

    it("posts a request although one was posted before this Claim", () => {
      const first = on({ evidence: judged({ result: "held" }) });
      const earlier = { id: 1.5, author: BOT, body: first.requests[0].body };
      const got = on({ comments: [earlier, claim()], evidence: judged({ result: "held" }) });
      assert.equal(got.requests.length, 1);
    });

    it("writes the pass when the passed status names no Claim", () => {
      const unnamed = { ...PASSED, targetUrl: undefined };
      const got = on({ evidence: judged({ result: "pass" }), statuses: [unnamed] });
      assert.equal(got.passes.length, 1);
    });

    it("does not take a status that names another Claim as held", () => {
      const got = on({
        evidence: judged(),
        statuses: [says("failure", "held for a maintainer", "s9")],
      });
      assert.deepEqual([got.holds, got.requests], [["technical"], []]);
    });

    it("starts a new audit after a run that was paused before it completed", () => {
      const got = on({
        claimed: { released: "paused" },
        evidence: judged({ ...LOST, ...FOREIGN, completed: null }),
      });
      assert.deepEqual(got.starts, ["security"]);
      assert.deepEqual(got.holds, []);
    });

    for (const released of ["done", "expired", "held", "error"]) {
      it(`starts none beside a Claim released ${released} whose answer is not there`, () => {
        quiet(on({ claimed: { released } }));
        quiet(on({ claimed: { released }, evidence: WAIT, statuses: [PASSED] }));
      });
    }

    it("counts a status without a Claim as none, and starts the Stage", () => {
      for (const status of [PASSED, says("failure", "held for a maintainer")]) {
        const got = run({ engine, statuses: [status] });
        assert.deepEqual([got.moves, got.starts, got.holds], [[], ["security"], []]);
        const unreadable = run({ engine, statuses: [status], policy: "unreadable" });
        assert.deepEqual(unreadable.moves, []);
      }
    });

    it("judges a Claim with the third line after the policy was made private", () => {
      const got = on({ policy: "private", evidence: judged(LOST), statuses: [PASSED] });
      assert.deepEqual([got.holds, got.moves], [["delivery"], []]);
    });

    it("judges a Claim with a Host run record and no third line", () => {
      const given = { claimed: { third: false }, policy: "absent", records: ["s2"] };
      assert.deepEqual(on({ ...given, evidence: judged(LOST) }).holds, ["delivery"]);
    });

    it("trusts the status as today where no evidence is needed", () => {
      const given = { claimed: { third: false }, statuses: [PASSED] };
      for (const policy of ["private", "absent"]) {
        assert.deepEqual(on({ ...given, policy }).moves, ["ready-to-merge"]);
      }
    });

    it("keeps its old answer for a head that comes back", () => {
      const other = claim({ id: 3, head: OTHER_HEAD });
      const got = run({
        engine,
        comments: [claim({ released: "done" }), other],
        evidence: judged(LOST),
      });
      assert.deepEqual(got.holds, ["delivery"]);
      assert.ok(got.actions.some((a) => a.type === "release" && a.commentId === 3));
    });

    for (const [what, answer, kinds] of [
      [
        "a run that did not complete",
        judged({ completed: false }),
        ["technical", "unattributed", "usage"],
      ],
      ["a completed audit without a receipt", judged(LOST), ["delivery", "usage"]],
      ["a wait", WAIT, ["usage"]],
    ]) {
      it(`gives the evidence of ${what} beside a Usage hold`, () => {
        const release = {
          id: 3,
          author: BOT,
          body: renderReleaseComment({
            claim: "s2",
            stage: "security",
            attempt: 1,
            outcome: "failed",
            tokens: "unknown",
          }),
        };
        const got = run({
          engine,
          comments: [claim({ released: "done" }), release],
          evidence: answer,
        });
        assert.deepEqual(got.holds.toSorted(), kinds.toSorted());
      });
    }
  });
}

describe("a head that the gate's comment shows as carried", () => {
  const gate = (marker) => ({ id: 90, author: BOT, body: `<!-- factory:gate v=1 ${marker} -->` });
  const carried = gate(`head=${HEAD} carried-from=${OTHER_HEAD}`);
  const old = claimOf("workflow", { released: "done", head: OTHER_HEAD });

  /** The shell's reads for the look before a start, with `tracker` over the made-up one. */
  function reads({ comments = [old], tracker = {}, policy = "confidential" } = {}) {
    const read = structuredClone(FIXTURE.read);
    read.issues[0].comments.push(...comments);
    const asked = { inputs: [], lines: [], calls: [] };
    const call = (name, value) => () => {
      asked.calls.push(name);
      return typeof value === "function" ? value() : value;
    };
    const made = {
      repository: () => ({ id: 1, defaultBranch: "main" }),
      readIssueComments: call("comments", [carried]),
      readCompare: call("compare", { aheadBy: 1, behindBy: 0, files: ["base.txt"] }),
      readPull: call("pull", { head: HEAD, files: ["own.txt"] }),
      ...tracker,
    };
    const shell = evidenceReadsOf({
      policy,
      gh: () => assert.fail("no request of its own"),
      wait: () => {},
      slug: "o/r",
      tracker: made,
      engine: { name: "workflow", identity: BOT },
      evidence: (deps, input) => {
        asked.inputs.push(input);
        return judged({ ...LOST, ...FOREIGN });
      },
      log: (line) => asked.lines.push(line),
    });
    const actions = sweep({
      read,
      config: {},
      killSwitch: "true",
      now: NOW,
      ctx: {
        engine: { name: "workflow", identity: BOT },
        run: "1001",
        nonce: () => "n1",
        capabilities: { securityEvidence: { policy, records: [] } },
      },
    });
    const asks = actions.filter((a) => a.type === "ask-evidence");
    const capability = { policy, records: [] };
    asked.answer = shell.answered(capability, { asks, read, now: NOW }).answers[7];
    return asked;
  }

  it("judges the Claim of the head it was carried from, with a new comparison", () => {
    const got = reads();
    assert.equal(got.answer.carried, "s2");
    assert.equal(got.inputs.length, 1);
    assert.deepEqual([got.inputs[0].head, got.inputs[0].claim.claim], [HEAD, "s2"]);
    assert.deepEqual(got.inputs[0].carry, {
      to: HEAD,
      recorded: OTHER_HEAD,
      carried: null,
      delivered: null,
      descends: true,
      overlap: false,
      resolved: false,
    });
  });

  it("says that the update overlaps, does not descend or resolved a conflict", () => {
    const note = {
      id: 3,
      author: BOT,
      body: renderResolvedNote({ claim: "r1", from: OTHER_HEAD, head: HEAD, base: BASE, pull: 9 }),
    };
    const got = reads({
      comments: [old, note],
      tracker: { readCompare: () => ({ aheadBy: 0, behindBy: 1, files: ["own.txt"] }) },
    });
    const { descends, overlap, resolved } = got.inputs[0].carry;
    assert.deepEqual([descends, overlap, resolved], [false, true, true]);
  });

  for (const [what, comments] of [
    ["no gate comment", []],
    ["a gate comment of another head", [gate(`head=${"e".repeat(40)} carried-from=${OTHER_HEAD}`)]],
    ["a head that was not carried", [gate(`head=${HEAD} updating=1`)]],
    ["a stranger's comment", [{ ...carried, author: "stranger" }]],
    ["a head no security Claim was on", [gate(`head=${HEAD} carried-from=${"d".repeat(40)}`)]],
  ]) {
    it(`judges nothing for ${what}`, () => {
      const got = reads({ tracker: { readIssueComments: () => comments } });
      assert.equal(got.answer.carried, undefined);
      assert.equal(got.answer.failed, undefined);
      assert.deepEqual(got.inputs, []);
    });
  }

  for (const [what, edited] of [
    ["its marker kept", { ...carried, editor: "stranger" }],
    ["its marker taken away", { ...carried, body: "made up", editor: "stranger" }],
  ]) {
    it(`starts nothing when someone else edited the gate's comment, ${what}`, () => {
      const got = reads({ tracker: { readIssueComments: () => [edited] } });
      assert.deepEqual([got.answer.failed, got.answer.carried], [true, undefined]);
      assert.deepEqual([got.inputs.length, got.lines.length], [0, 1]);
      assert.match(
        got.lines[0],
        /edited by someone else.*Delete that comment, or restart the task/,
      );
    });
  }

  it("reads no gate comment under a private policy", () => {
    const third = claimOf("workflow", { released: "paused", head: OTHER_HEAD });
    // A Claim of the other engine asks for the look even here.
    const other = { ...claimOf("orchestrate", { id: 50 }), author: "owner" };
    const got = reads({
      comments: [third, other],
      policy: "private",
      tracker: { readWriters: () => [] },
    });
    assert.deepEqual([got.calls, got.answer?.carried], [[], undefined]);
  });

  it("reads no gate comment when no security Claim was on another head", () => {
    const got = reads({ comments: [] });
    assert.deepEqual([got.calls, got.answer.carried], [[], undefined]);
  });

  const broken = () => {
    throw new Error("made up");
  };

  it("starts nothing when the gate's comment cannot be read", () => {
    const got = reads({ tracker: { readIssueComments: broken } });
    assert.equal(got.answer.failed, true);
    assert.equal(got.lines.length, 1);
  });

  for (const part of ["readCompare", "readPull"]) {
    it(`waits when ${part} fails`, () => {
      const got = reads({ tracker: { [part]: broken } });
      assert.equal(got.answer.carried, "s2");
      assert.equal(got.answer.evidence.state, "wait");
      assert.deepEqual(got.inputs, []);
      assert.equal(got.lines.length, 1);
    });
  }

  for (const [what, evidence, holds] of [
    ["holds what the evidence says", judged({ ...LOST, ...FOREIGN }), ["delivery", "unattributed"]],
    ["waits", WAIT, []],
    [
      "holds although the source was ended on purpose",
      judged({ ...LOST, ...FOREIGN, completed: false }),
      ["technical", "delivery", "unattributed"],
    ],
  ]) {
    it(`${what} for the carried Claim`, () => {
      const claim = what.includes("ended on purpose")
        ? claimOf("workflow", { released: "paused", head: OTHER_HEAD })
        : old;
      const read = structuredClone(FIXTURE.read);
      read.issues[0].comments.push(claim);
      read.statuses = { [HEAD]: [QA, PASSED] };
      const answers = { 7: { looked: true, claim: "s2", carried: "s2", evidence } };
      const actions = sweep({
        read,
        config: {},
        killSwitch: "true",
        now: NOW,
        ctx: {
          engine: { name: "workflow", identity: BOT },
          run: "1001",
          nonce: () => "n1",
          capabilities: {
            securityEvidence: { policy: "confidential", records: [], answers },
          },
        },
      });
      const of = (type) => actions.filter((a) => a.type === type);
      assert.deepEqual([of("start-stage"), of("set-state")], [[], []]);
      assert.deepEqual(
        of("comment").flatMap((a) => /kind=(\w+) /.exec(a.body)?.[1] ?? []),
        holds,
      );
    });
  }
});

describe("no move on a status alone", () => {
  const refused = (id, claim = "s2") => ({
    id,
    author: BOT,
    body: noteMarker(refusalReason("security", claim)),
  });
  const claim = (given) => claimOf("workflow", given);
  const ANSWERS = [
    ["waits", WAIT],
    ["was not reached", undefined],
    ["says it is not attributed", judged(FOREIGN)],
  ];

  for (const [what, evidence] of ANSWERS) {
    it(`takes no pass beside the engine's refusal comment when the answer ${what}`, () => {
      for (const given of [
        { comments: [claim(), refused(3)] },
        {
          comments: [claim({ released: "paused" }), refused(3), claim({ id: 4, head: OTHER_HEAD })],
        },
        { comments: [claim({ released: "done" }), refused(3)] },
      ]) {
        const got = run({ ...given, evidence, statuses: [PASSED] });
        assert.deepEqual([got.moves, got.passes], [[], []]);
      }
    });
  }

  for (const [what, tokens, holds] of [
    ["a known token total", 5, ["delivery"]],
    ["no release comment", undefined, ["delivery", "usage"]],
  ]) {
    it(`lets the answer decide for an expired Claim with a refusal status and ${what}`, () => {
      const status = says("error", refusalDescription("advisories-token"));
      const old = claim({ expires: "2026-12-02T09:30:00Z" });
      const release = {
        id: 3,
        author: BOT,
        body: renderReleaseComment({
          claim: "s2",
          stage: "security",
          attempt: 1,
          outcome: "failed",
          tokens: tokens ?? 5,
        }),
      };
      const comments = tokens === undefined ? [old] : [old, release];
      const got = run({ comments, statuses: [status], evidence: judged(LOST) });
      assert.deepEqual([got.starts, got.holds.toSorted()], [[], holds]);
    });
  }

  it("writes the request again when a Claim is newer than the last one", () => {
    const first = run({ comments: [claim()], evidence: judged({ result: "held" }) });
    const earlier = { id: 3, author: BOT, body: first.requests[0].body };
    const got = run({
      comments: [claim(), earlier, claim({ id: 5, head: OTHER_HEAD, released: "stopped" })],
      evidence: judged({ result: "held" }),
    });
    assert.equal(got.requests.length, 1);
    assert.doesNotMatch(first.requests[0].body, /advisory/i);
  });

  it("passes nothing by a status while the other engine is waited for and the own Claim ended", () => {
    const other = { ...claimOf("orchestrate", { id: 50 }), author: "owner" };
    const got = run({
      policy: "private",
      comments: [
        claim({ released: "paused", third: false }),
        claim({ id: 3, head: OTHER_HEAD, released: "done", third: false }),
        other,
      ],
      statuses: [{ ...PASSED, targetUrl: undefined }],
    });
    assert.deepEqual(got.moves, []);
  });
});

describe("the Orchestrate engine with more comments than one read holds", () => {
  const overdue = claimOf("workflow", { id: 50, expires: "2026-12-02T07:00:00Z" });
  const given = {
    engine: "orchestrate",
    comments: [overdue],
    issue: { commentsTruncated: true },
  };

  it("reads the older comments before it holds for the other engine", () => {
    const got = run(given);
    assert.deepEqual(got.holds, []);
    assert.ok(got.actions.some((a) => a.type === "ask-evidence" && a.older));
  });
});

describe("the pull request's comments for a carried head", () => {
  it("are read with their editors from the pull request", () => {
    const calls = [];
    const tracker = createGithubTracker({
      repo: "o/r",
      gh: (args) => {
        calls.push(args.join(" "));
        const comments = { pageInfo: { hasNextPage: false }, nodes: [] };
        const data = { data: { repository: { pullRequest: { comments } } } };
        return { status: 0, stdout: JSON.stringify(data), stderr: "" };
      },
    });
    assert.deepEqual(tracker.readIssueComments(9, "pullRequest"), []);
    assert.match(calls[0], /pullRequest\(number: \$number\)/);
    assert.match(calls[0], /editor/);
  });
});

describe("who has write access", () => {
  it("is not spoiled for one login by another that cannot be read", () => {
    const turn = (issue) =>
      createHash("sha256")
        .update(`${new Date(NOW).toISOString()}#${issue}`)
        .digest("hex");
    const [first, second] = [7, 8].sort((a, b) => turn(a).localeCompare(turn(b)));
    const lines = [];
    const shell = evidenceReadsOf({
      policy: "confidential",
      gh: () => assert.fail("no request"),
      wait: () => {},
      slug: "o/r",
      tracker: {
        readWriters: (logins) => {
          if (logins.includes("bad")) throw new Error("made up");
          return logins;
        },
      },
      engine: { name: "workflow", identity: BOT },
      evidence: () => assert.fail("no Claim is named"),
      log: (line) => lines.push(line),
    });
    const ask = (issue, authors) => ({ issue, task: {}, claim: null, look: false, authors });
    const { answers } = shell.answered(
      { policy: "confidential", records: [] },
      {
        asks: [ask(first, ["good", "bad"]), ask(second, ["good"])],
        read: { issues: [] },
        now: NOW,
      },
    );
    assert.equal(answers[first].writers, null);
    assert.deepEqual(answers[second].writers, ["good"]);
    assert.equal(lines.length, 1);
  });
});

describe("the older comments' way to an edited release comment", () => {
  it("asks about a Claim among them whose release comment another edited", () => {
    const old = claimOf("workflow");
    const release = {
      id: 120,
      author: BOT,
      editor: "stranger",
      body: renderReleaseComment({
        claim: "s2",
        stage: "security",
        attempt: 1,
        outcome: "failed",
        tokens: 5,
      }),
    };
    const read = structuredClone(FIXTURE.read);
    read.issues[0].comments.push(release);
    const shell = evidenceReadsOf({
      policy: "confidential",
      gh: () => assert.fail("no request"),
      wait: () => {},
      slug: "o/r",
      tracker: {
        repository: () => ({ id: 1, defaultBranch: "main" }),
        readIssueComments: () => [old, ...read.issues[0].comments],
      },
      engine: { name: "workflow", identity: BOT },
      evidence: () => WAIT,
      log: () => {},
    });
    const task = {
      number: 7,
      state: "checking",
      open: true,
      paused: false,
      pausedByEngine: false,
      stopped: false,
      truncated: true,
      unsupported: true,
      head: HEAD,
      pull: 9,
      floor: 0,
      nowMs: NOW,
      policy: "confidential",
      records: [],
      statuses: {},
      engine: { name: "workflow", identity: BOT },
    };
    const ask = { issue: 7, task, claim: null, look: false, older: true, authors: [] };
    const { answers } = shell.answered(
      { policy: "confidential", records: [] },
      { asks: [ask], read, now: NOW },
    );
    assert.equal(answers[7].claim, "s2");
  });
});

describe("the pending check of a confidential audit", () => {
  it("is overdue by its Claim's expiry, as the Claim", () => {
    const pending = { ...says("pending", "running"), createdAt: "2026-12-02T08:00:00Z" };
    const comment = claimOf("workflow", { expires: "2026-12-02T11:00:00Z" });
    const read = structuredClone(FIXTURE.read);
    read.issues[0].comments.push(comment);
    read.statuses = { [HEAD]: [pending] };
    const live = () =>
      liveClaimsOf({ read, config: {}, now: NOW, engine: { name: "workflow", identity: BOT } });
    assert.equal(live().checks[0].overdue, false);
  });
});

describe("the pass, written through the tracker", () => {
  it("names the context, the head, the state and the link, and is written once", () => {
    const statuses = [says("failure", "no audit result")];
    const sweepOnce = () => {
      const read = structuredClone(FIXTURE.read);
      read.issues[0].comments.push(claimOf("workflow"));
      read.statuses = { [HEAD]: [...statuses] };
      const standIn = createStandIn(stateOfFixture({ ...FIXTURE, read }));
      const capability = { policy: "confidential", records: [] };
      const answers = { 7: { looked: true, claim: "s2", evidence: judged({ result: "pass" }) } };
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
      return standIn.calls.map(parseCall).filter((c) => /\/statuses\//.test(c.path));
    };
    const [write, ...more] = sweepOnce().filter((c) => c.method === "POST");
    assert.deepEqual(more, []);
    assert.equal(write.path, `repos/o/r/statuses/${HEAD}`);
    assert.deepEqual(write.fields, {
      context: SECURITY_CONTEXT,
      state: "success",
      description: "passed",
      target_url: "https://github.com/o/r/issues/7#s2",
    });
    statuses.unshift({ ...PASSED, createdAt: "2026-12-02T09:45:00Z" });
    assert.deepEqual(
      sweepOnce().filter((c) => c.method === "POST"),
      [],
    );
  });
});

describe("a status alone fails nothing", () => {
  const claim = (given) => claimOf("workflow", given);
  const refused = {
    id: 3,
    author: BOT,
    body: noteMarker(refusalReason("security", "s2")),
  };

  it("starts a new audit on a head that comes back after its refusal, whatever it says", () => {
    const got = run({
      comments: [claim({ released: "paused" }), refused, claim({ id: 4, head: OTHER_HEAD })],
      statuses: [says("failure", "no audit result")],
      evidence: undefined,
    });
    assert.deepEqual([got.notes, got.moves, got.starts], [[], [], ["security"]]);
  });
});

describe("a refusal beside a Usage hold", () => {
  const release = {
    id: 3,
    author: BOT,
    body: renderReleaseComment({
      claim: "s2",
      stage: "security",
      attempt: 1,
      outcome: "failed",
      tokens: "unknown",
    }),
  };

  const holdsWith = (executed) =>
    run({
      comments: [claimOf("workflow"), release],
      statuses: [says("error", refusalDescription("advisories-token"))],
      evidence: judged({ ...LOST, ...FOREIGN, executed }),
    }).holds;

  it("stays a refusal while its Claim is live and unexpired and nothing ran", () => {
    assert.deepEqual(holdsWith(false), ["usage"]);
  });

  it("is none where the audit ran", () => {
    assert.deepEqual(holdsWith(true), ["delivery", "unattributed", "usage"]);
  });
});

describe("a fix on a head whose Claim is in force", () => {
  const failed = [3, 4].map((id) => ({
    id,
    author: BOT,
    createdAt: "2026-12-02T08:00:00Z",
    body: renderClaimComment({
      engine: "workflow",
      claim: `b${id}`,
      stage: "build",
      attempt: 1,
      run: "900",
      expires: "2026-12-02T08:30:00Z",
    }).replace(" -->", " released=failed -->"),
  }));
  const fix = { id: 6, author: BOT, body: securityFixMarker(OTHER_HEAD, HEAD) };
  const given = (claimed) => ({
    comments: [claimOf("workflow", { ...claimed, id: 5, head: OTHER_HEAD }), ...failed, fix],
    statusesAt: { [OTHER_HEAD]: [says("failure", "fixed on next head", "s5")] },
    evidence: undefined,
  });

  it("counts no Attempt from its status and note", () => {
    const got = run(given({ released: "done" }));
    assert.deepEqual([got.moves, got.requests], [[], []]);
    assert.ok(got.starts.includes("security"));
  });

  it("counts one where no evidence is needed", () => {
    const got = run({ ...given({ released: "done", third: false }), policy: "private" });
    assert.deepEqual(got.moves, ["needs-decision"]);
  });
});

describe("a carried head whose source Claim is still live", () => {
  const release = {
    id: 3,
    author: BOT,
    body: renderReleaseComment({
      claim: "s2",
      stage: "security",
      attempt: 1,
      outcome: "done",
      tokens: 5,
    }),
  };

  for (const [what, expires, evidence] of [
    ["held", "2026-12-02T11:00:00Z", judged(LOST)],
    ["expired", "2026-12-02T09:30:00Z", WAIT],
  ]) {
    it(`releases it once, ${what}`, () => {
      const got = run({
        comments: [claimOf("workflow", { head: OTHER_HEAD, expires }), release],
        evidence,
        answer: { carried: "s2" },
      });
      assert.deepEqual(
        got.releases.map((a) => a.reason),
        ["stopped"],
      );
    });
  }

  it("holds it also where the engine said it was refused", () => {
    const got = run({
      comments: [
        claimOf("workflow", { head: OTHER_HEAD, released: "paused" }),
        { id: 3, author: BOT, body: noteMarker(refusalReason("security", "s2")) },
      ],
      statuses: [says("error", refusalDescription("advisories-token"))],
      evidence: judged({ ...LOST, ...FOREIGN }),
      answer: { carried: "s2" },
    });
    assert.deepEqual([got.holds, got.starts, got.moves], [["delivery", "unattributed"], [], []]);
  });
});

describe("a pending check after its Claim's expiry", () => {
  it("is overdue", () => {
    const read = structuredClone(FIXTURE.read);
    // The check is a minute old, so its age alone does not make it overdue.
    const at = (ms) => new Date(NOW + ms).toISOString().replace(/\.\d+/, "");
    read.issues[0].comments.push(claimOf("workflow", { expires: at(-30_000) }));
    read.statuses = { [HEAD]: [{ ...says("pending", "running"), createdAt: at(-60_000) }] };
    const live = liveClaimsOf({
      read,
      config: {},
      now: NOW,
      engine: { name: "workflow", identity: BOT },
    });
    assert.equal(live.checks[0].overdue, true);
  });
});

describe("an own pass among the older comments on the Orchestrate engine", () => {
  it("moves the task on beside an overdue Claim of the other engine", () => {
    const other = claimOf("workflow", { id: 50, expires: "2026-12-02T07:00:00Z" });
    const own = claimOf("orchestrate", { released: "done" });
    const build = structuredClone(FIXTURE.read.issues[0].comments[0]);
    build.body = build.body.replace("engine=workflow", "engine=orchestrate");
    const got = run({
      engine: "orchestrate",
      comments: [other],
      issue: { commentsTruncated: true },
      statuses: [PASSED],
      evidence: judged({ result: "pass" }),
      answer: { comments: [build, own, other] },
    });
    assert.deepEqual([got.holds, got.moves], [[], ["ready-to-merge"]]);
  });
});

describe("an edited comment of the engine's on the pull request", () => {
  const gate = {
    id: 90,
    author: BOT,
    body: `<!-- factory:gate v=1 head=${HEAD} carried-from=${OTHER_HEAD} -->`,
  };
  const isEngine = (login) => login === BOT;
  const edited = (body) => ({ id: 91, author: BOT, editor: "stranger", body });

  it("is passed over where it still shows another form of the engine's", () => {
    for (const body of [
      "**Agent-kit review report**\nmade up",
      "<!-- factory:note v=1 reason=superseded-by-12 -->\nmade up",
      "<!-- qa-report -->\nmade up",
    ]) {
      assert.equal(carriedHead([gate, edited(body)], isEngine, HEAD), OTHER_HEAD);
    }
  });

  it("stops where it may have been the gate's", () => {
    for (const body of [
      "made up",
      `${gate.body}\nmade up`,
      "<!-- factory:gate broken",
      "<!-- factory:made-up v=1 -->\nmade up",
    ]) {
      assert.throws(() => carriedHead([gate, edited(body)], isEngine, HEAD), { edited: true });
    }
  });
});
