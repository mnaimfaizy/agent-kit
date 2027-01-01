// What the sweep does with the answer of the security evidence for a task in
// `checking`, on both engines: every row, with a status that says anything
// else. The core is given made-up answers, and nothing reaches a network.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { evidenceReadsOf } from "../cli/src/factory/sweep/evidence-reads.mjs";
import { renderResolvedNote } from "../cli/src/factory/sweep/resolve-notes.mjs";
import {
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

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
  read.statuses = { [HEAD]: [...statuses, ...(qa ? [QA] : [])] };
  const answer = { looked, ...(evidence ? { claim, evidence } : {}) };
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

    it("writes one request when a person must decide on the last Attempt", () => {
      const spent = [3, 4].map((id) => claim({ id, released: "failed", head: OTHER_HEAD }));
      const got = run({
        engine,
        comments: [...spent, claim({ id: 5 })],
        claim: "s5",
        evidence: judged({ result: "held" }),
      });
      assert.equal(got.requests.length, 1);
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
      readComments: call("comments", [carried]),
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
      const got = reads({ tracker: { readComments: () => comments } });
      assert.equal(got.answer.carried, undefined);
      assert.equal(got.answer.failed, undefined);
      assert.deepEqual(got.inputs, []);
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
    const got = reads({ tracker: { readComments: broken } });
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
      "starts no audit after a run that was ended on purpose",
      judged({ ...LOST, ...FOREIGN, completed: false }),
      null,
    ],
  ]) {
    it(`${what} for the carried Claim`, () => {
      const claim =
        holds === null ? claimOf("workflow", { released: "paused", head: OTHER_HEAD }) : old;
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
        holds ?? [],
      );
    });
  }
});
