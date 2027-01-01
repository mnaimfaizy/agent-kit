// The sweep asking for the security evidence in two runs: what the first run
// names, what the second run does with the answers, and a whole sweep over the
// GitHub stand-in that reads for them. The core is given made-up answers, and
// nothing reaches a network.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { renderRevert } from "../cli/src/factory/labels/revert.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import {
  renderHoldRecord,
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";
import { createStandIn, parseCall, stateOfFixture } from "./factory-github-stand-in.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a".repeat(40);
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
const CALLER = [
  "name: factory-security",
  "on:",
  "  workflow_dispatch:",
  "    inputs:",
  "      issue: { required: true, type: string }",
  "      head:",
  "        required: true",
  "      base:",
  "        required: true",
  "",
].join("\n");

const freeze = (value) => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const securityClaim = (id, extra = {}, head = HEAD) => ({
  id,
  author: BOT,
  createdAt: "2026-12-02T09:00:00Z",
  body: renderSecurityClaimComment(
    {
      engine: "workflow",
      claim: `s${id}`,
      stage: "security",
      attempt: 1,
      run: "900",
      expires: "2026-12-02T11:00:00Z",
      ...extra,
    },
    head,
  ),
});
const withThird = (comment) => ({ ...comment, body: withClaimBase(comment.body, BASE) });
const releasedClaim = (id, reason, head) => {
  const comment = securityClaim(id, {}, head);
  return { ...comment, body: comment.body.replace(" -->", ` released=${reason} -->`) };
};
const otherClaim = (expires = "2026-12-02T11:00:00Z") => {
  const comment = securityClaim(50, { engine: "orchestrate", claim: "o1", expires });
  return { ...comment, author: "owner", body: withClaimBase(comment.body, BASE) };
};

/** The fixture's read, with `comments` after its own and `issue` over its one issue. */
function readOf({ comments = [], issue = {} } = {}) {
  const read = structuredClone(FIXTURE.read);
  read.issues[0].comments.push(...comments);
  Object.assign(read.issues[0], issue);
  read.writers = ["owner"];
  return read;
}

/** One run of the core. `asking` is `capabilities.securityEvidence`, or none. */
function run(read, asking, engine = "workflow", config = {}) {
  const actions = sweep({
    read: freeze(read),
    config,
    killSwitch: "true",
    now: NOW,
    ctx: {
      engine: { name: engine, identity: BOT },
      run: "1001",
      nonce: (issue, attempt) => `n${issue}a${attempt}`,
      capabilities: asking ? { securityEvidence: asking } : {},
    },
  });
  const of = (type) => actions.filter((a) => a.type === type);
  return {
    actions,
    asks: of("ask-evidence"),
    starts: of("start-stage").map((a) => a.stage),
    codes: of("notice").map((a) => a.code),
  };
}
const confidential = (answers) => ({ policy: "confidential", records: [], answers });

describe("the look before a security Stage starts", () => {
  it("is asked by the first run, which reserves nothing for security", () => {
    const got = run(readOf(), confidential(undefined));
    assert.deepEqual(got.starts, ["qa"]);
    assert.equal(got.asks.length, 1);
    assert.deepEqual([got.asks[0].look, got.asks[0].claim], [true, null]);
  });

  it("lets the second run start it once it was answered", () => {
    const got = run(readOf(), confidential({ 7: { looked: true } }));
    assert.deepEqual(got.starts, ["qa", "security"]);
    assert.deepEqual(got.asks, []);
  });

  for (const [what, answers] of [
    ["the task was not reached", {}],
    ["the look was not answered", { 7: { looked: false } }],
  ]) {
    it(`starts none when ${what}`, () => {
      const got = run(readOf(), confidential(answers));
      assert.deepEqual(got.starts, ["qa"]);
      assert.deepEqual(got.codes, ["security-evidence-wait"]);
    });
  }

  it("is not asked when the start is not in force", () => {
    for (const asking of [undefined, { policy: "private", records: [] }]) {
      const got = run(readOf(), asking);
      assert.deepEqual(got.starts, ["qa", "security"]);
      assert.deepEqual(got.asks, []);
    }
  });

  for (const [what, extra, records] of [
    ["the third line", withClaimBase, []],
    ["a Host run record", (body) => body, ["s2"]],
  ]) {
    it(`is asked under a private policy for a judged Claim with ${what}`, () => {
      const claim = releasedClaim(2, "paused");
      claim.body = extra(claim.body, BASE);
      const got = run(readOf({ comments: [claim] }), { policy: "private", records });
      assert.ok(got.asks.some((a) => a.look));
      assert.deepEqual(got.starts, ["qa"]);
    });
  }
});

describe("a security Claim of the other engine in `checking`", () => {
  const read = (claim = otherClaim()) => readOf({ comments: [claim] });

  it("is asked about by the first run", () => {
    assert.deepEqual(run(read(), confidential(undefined)).asks[0].authors, ["owner"]);
  });

  for (const [what, writers, starts] of [
    ["a writer's", ["owner"], ["qa"]],
    ["one whose author's access is not known", null, ["qa"]],
    ["a stranger's", [], ["qa", "security"]],
  ]) {
    it(`${starts.length === 1 ? "starts no security Stage beside" : "does not wait for"} ${what}`, () => {
      const got = run(read(), confidential({ 7: { looked: true, writers } }));
      assert.deepEqual(got.starts, starts);
      assert.equal(got.codes.includes("security-other-engine"), writers?.length === 1);
    });
  }

  it("is an Unattributed hold two hours past its expiry, and is not released", () => {
    const old = otherClaim("2026-12-02T08:00:00Z");
    const got = run(read(old), confidential({ 7: { looked: true, writers: ["owner"] } }));
    assert.deepEqual(got.starts, []);
    const written = JSON.stringify(got.actions);
    assert.match(written, /kind=unattributed claim=o1/);
    assert.ok(!got.actions.some((a) => a.type === "release" && a.commentId === 50));
  });
});

describe("older comments", () => {
  const paused = {
    labels: ["factory:checking", "factory:paused"],
    timeline: [
      {
        kind: "labeled",
        label: "factory:paused",
        actor: BOT,
        at: "2026-12-02T09:00:00Z",
      },
    ],
    commentsTruncated: true,
  };
  const removesPause = (got) =>
    got.actions.some((a) => a.type === "revert-label" && a.remove.includes("factory:paused"));

  it("leave the engine's pause alone until all are read", () => {
    const first = run(readOf({ issue: paused }), confidential(undefined));
    assert.equal(first.asks[0].older, true);
    assert.equal(removesPause(first), false);
    const failed = confidential({ 7: { looked: false, failed: true } });
    assert.equal(removesPause(run(readOf({ issue: paused }), failed)), false);
    const read = confidential({ 7: { looked: false, comments: [] } });
    assert.equal(removesPause(run(readOf({ issue: paused }), read)), true);
    const plain = { policy: "private", records: [] };
    assert.equal(removesPause(run(readOf({ issue: paused }), plain)), true);
  });

  it("count no Attempt", () => {
    // On a head that was replaced, so that only the count of Attempts could hold the start.
    const spent = [2, 3, 4].map((id) => releasedClaim(id, "error", "c".repeat(40)));
    const attempt = (got) =>
      got.actions.find((a) => a.type === "start-stage" && a.stage === "security").attempt;
    const within = run(readOf({ comments: spent }), confidential({ 7: { looked: true } }));
    const older = run(
      readOf({ issue: { commentsTruncated: true } }),
      confidential({ 7: { looked: true, comments: spent } }),
    );
    assert.deepEqual([attempt(within), attempt(older)], [3, 1]);
  });
});

describe("what the core tells of a task", () => {
  const live = () => securityClaim(2);
  const moved = (kind, actor) => ({
    kind,
    label: "factory:paused",
    actor,
    at: "2026-12-02T09:30:00Z",
  });
  const pausedBy = (actor) => ({
    labels: ["factory:checking", "factory:paused"],
    timeline: [moved("labeled", actor)],
  });
  const factsOf = ({ comments = [live()], issue = {}, answers } = {}) =>
    run(readOf({ comments, issue }), confidential(answers)).asks.find((a) => a.claim)?.task;

  it("asks nothing of a closed issue", () => {
    const done = [releasedClaim(2, "done")];
    assert.ok(factsOf({ comments: done }));
    assert.equal(factsOf({ comments: done, issue: { state: "CLOSED" } }), undefined);
  });

  it("says who paused it, and what supports the pause", () => {
    assert.deepEqual(
      [factsOf({ issue: pausedBy(BOT) }), factsOf({ issue: pausedBy("owner") })].map((t) => [
        t.paused,
        t.pausedByEngine,
        t.unsupported,
      ]),
      [
        [true, true, true],
        [true, false, true],
      ],
    );
    const hold = {
      id: 3,
      author: BOT,
      createdAt: "2026-12-02T09:20:00Z",
      body: renderHoldRecord({ kind: "technical", claim: "s2", head: HEAD, pull: 9 }),
    };
    assert.equal(factsOf({ comments: [live(), hold], issue: pausedBy(BOT) }).unsupported, false);
  });

  it("says that a writer told it to stop", () => {
    const stop = { id: 3, author: "owner", createdAt: FIXTURE.now, body: "/agent stop" };
    const issue = { writers: ["owner"] };
    assert.equal(factsOf({ comments: [live(), stop], issue }).stopped, true);
    assert.equal(factsOf({ comments: [live(), stop] }), undefined);
  });

  it("is truncated only until all comments are read", () => {
    const issue = { commentsTruncated: true };
    assert.equal(factsOf({ issue: { ...issue, ...pausedBy(BOT) } }).truncated, true);
    const answers = { 7: { looked: false, comments: [] } };
    assert.equal(factsOf({ issue: { ...issue, ...pausedBy("owner") }, answers }).truncated, false);
  });

  it("judges a Claim that only the older comments hold", () => {
    const issue = { commentsTruncated: true };
    const answers = { 7: { looked: true, comments: [releasedClaim(2, "done")] } };
    assert.equal(factsOf({ comments: [], issue }), undefined);
    assert.equal(factsOf({ comments: [], issue, answers }).number, 7);
  });
});

describe("a Claim of the other engine beside the engine's own result", () => {
  const statusOf = (state, description) => ({
    [HEAD]: [
      {
        context: SECURITY_CONTEXT,
        state,
        description,
        creator: BOT,
        createdAt: "2026-12-02T09:10:00Z",
        targetUrl: "https://example.invalid/r#s2",
      },
    ],
  });
  const ANSWERS = { 7: { looked: true, writers: ["owner"] } };
  const planOf = ({ status, asking, others }) => {
    const read = readOf({ comments: [withThird(securityClaim(2)), ...others] });
    read.statuses = status;
    // The two things that the other Claim may change: its line, and a security start.
    return run(read, asking).actions.filter(
      (a) =>
        a.code !== "security-other-engine" &&
        a.type !== "ask-evidence" &&
        !(
          a.stage === "security" &&
          ["claim", "start-stage"].includes(a.type) &&
          !a.claim.startsWith?.("s")
        ),
    );
  };

  for (const [what, status] of [
    ["an own pass", statusOf("success", "passed")],
    ["an own refusal", statusOf("error", refusalDescription("advisories-token"))],
    ["an own `held for a maintainer`", statusOf("failure", "held for a maintainer")],
  ]) {
    for (const [policy, asking] of [
      ["a confidential", confidential(ANSWERS)],
      ["a private", { policy: "private", records: [], answers: ANSWERS }],
    ]) {
      it(`leaves ${what} as it was, under ${policy} policy`, () => {
        const alone = planOf({ status, asking, others: [] });
        assert.ok(alone.length > 0);
        assert.deepEqual(planOf({ status, asking, others: [otherClaim()] }), alone);
        const overdue = [otherClaim("2026-12-02T07:00:00Z")];
        assert.deepEqual(planOf({ status, asking, others: overdue }), alone);
      });
    }
  }

  it("takes no hold under an unreadable policy, however old it is", () => {
    const theirs = securityClaim(50, { claim: "w1", expires: "2026-12-02T07:00:00Z" });
    const read = () => {
      const made = readOf({ comments: [withThird(theirs)] });
      const [build] = made.issues[0].comments;
      build.body = build.body.replace("engine=workflow", "engine=orchestrate");
      return made;
    };
    const held = (policy) =>
      JSON.stringify(run(read(), { policy, records: [] }, "orchestrate").actions).includes(
        "kind=unattributed",
      );
    assert.deepEqual([held("private"), held("unreadable")], [true, false]);
  });
});

describe("which own Claim stands beside the other engine's", () => {
  const ANSWERS = { 7: { looked: true, writers: ["owner"] } };
  const old = () => [otherClaim("2026-12-02T07:00:00Z")];
  const held = (comments, statuses = {}, evidence = {}) => {
    const read = readOf({ comments: [...comments, ...old()] });
    read.statuses = statuses;
    return run(read, confidential({ 7: { ...ANSWERS[7], ...evidence } })).actions;
  };
  const isUnattributed = (actions) =>
    JSON.stringify(actions).includes("kind=unattributed claim=o1");

  it("is the one on the current head, also when a newer one is on another", () => {
    const statuses = {
      [HEAD]: [
        {
          context: SECURITY_CONTEXT,
          state: "success",
          description: "passed",
          creator: BOT,
          createdAt: "2026-12-02T09:10:00Z",
          targetUrl: "https://example.invalid/r#s2",
        },
        { context: "factory/qa", state: "success", description: "passed", creator: BOT },
      ],
    };
    const claims = [releasedClaim(2, "done"), releasedClaim(3, "stopped", "c".repeat(40))];
    const passed = {
      state: "judged",
      authority: "attributed",
      delivery: "confirmed",
      completed: true,
      executed: true,
      result: "pass",
      reason: "made-up",
    };
    for (const [result, expected] of [
      ["pass", (a) => a.type === "set-state" && a.to === "ready-to-merge"],
      ["held", (a) => a.type === "post-decision-request"],
    ]) {
      const got = held(claims, statuses, { claim: "s2", evidence: { ...passed, result } });
      assert.equal(isUnattributed(got), false);
      assert.ok(!got.some((a) => a.type === "claim" && a.claim.stage === "security"));
      assert.ok(got.some(expected), JSON.stringify(got));
    }
  });

  for (const reason of ["paused", "stopped", "question"]) {
    it(`does not keep the overdue hold away once it was ended: ${reason}`, () => {
      assert.equal(isUnattributed(held([releasedClaim(2, reason)])), true);
    });
  }
});

describe("a release comment that another account edited", () => {
  it("is asked about before the Usage hold that it brings", () => {
    const release = {
      id: 3,
      author: BOT,
      editor: "stranger",
      createdAt: "2026-12-02T09:30:00Z",
      body: renderReleaseComment({
        claim: "s2",
        stage: "security",
        attempt: 1,
        outcome: "done",
        tokens: 5,
      }),
    };
    const got = run(readOf({ comments: [securityClaim(2), release] }), confidential(undefined));
    assert.ok(JSON.stringify(got.actions).includes("kind=usage claim=s2"));
    assert.ok(got.asks.some((a) => a.claim?.claim === "s2"));
  });
});

describe("a writer's pause on the Orchestrate engine", () => {
  it("is not the engine's, though the login is the same", () => {
    const issue = {
      labels: ["factory:checking", "factory:paused"],
      timeline: [
        { kind: "labeled", label: "factory:paused", actor: BOT, at: "2026-12-02T09:00:00Z" },
      ],
    };
    const byEngine = (writers) => {
      const read = readOf({ comments: [securityClaim(2)], issue });
      read.writers = writers;
      return run(read, confidential(undefined)).asks[0].task.pausedByEngine;
    };
    assert.deepEqual([byEngine(["owner"]), byEngine([BOT])], [true, false]);
  });
});

describe("one failed look", () => {
  it("is not said again by the core", () => {
    const failed = run(readOf(), confidential({ 7: { looked: true, failed: true } }));
    assert.deepEqual([failed.starts, failed.codes], [["qa"], []]);
    const claims = { comments: [otherClaim()] };
    const unknown = run(readOf(claims), confidential({ 7: { looked: true, writers: null } }));
    assert.deepEqual([unknown.starts, unknown.codes], [["qa"], []]);
    const both = run(readOf(claims), confidential({ 7: { looked: true, failed: true } }));
    assert.deepEqual([both.starts, both.codes], [["qa"], []]);
  });
});

describe("the engine's pause on a task that nothing can be asked about", () => {
  const issue = {
    commentsTruncated: true,
    timeline: [
      { kind: "labeled", label: "factory:paused", actor: BOT, at: "2026-12-02T09:00:00Z" },
    ],
  };
  const removes = (over) =>
    run(readOf({ issue: { ...issue, ...over } }), confidential(undefined)).actions.some(
      (a) => a.type === "revert-label" && a.remove.includes("factory:paused"),
    );

  it("is judged as before when the task is closed or `merged`", () => {
    assert.equal(removes({ labels: ["factory:checking", "factory:paused"] }), false);
    assert.equal(removes({ labels: ["factory:merged", "factory:paused"] }), true);
    assert.equal(
      removes({ labels: ["factory:checking", "factory:paused"], state: "CLOSED" }),
      true,
    );
  });
});

describe("whose pause it is", () => {
  const event = (kind, actor, at) => ({ kind, label: "factory:paused", actor, at });
  const putBack = {
    labels: ["factory:checking", "factory:paused"],
    timeline: [
      event("labeled", "owner", "2026-12-02T09:00:00Z"),
      event("unlabeled", "stranger", "2026-12-02T09:10:00Z"),
      event("labeled", BOT, "2026-12-02T09:11:00Z"),
    ],
  };
  const revert = {
    id: 3,
    author: BOT,
    createdAt: "2026-12-02T09:11:00Z",
    body: renderRevert({
      label: "factory:paused",
      count: 1,
      actor: "stranger",
      at: "2026-12-02T09:10:00Z",
      target: "factory:paused",
    }),
  };

  it("stays the person's when the engine put the label back", () => {
    const got = run(
      readOf({ comments: [securityClaim(2), revert], issue: putBack }),
      confidential(),
    );
    assert.equal(got.asks[0].task.pausedByEngine, false);
  });

  it("is not asked about when who moved the labels cannot be read", () => {
    const read = readOf({ comments: [releasedClaim(2, "done")], issue: { timeline: [] } });
    delete read.writers;
    assert.deepEqual(run(read, confidential()).asks, []);
  });
});

/** One whole sweep over the stand-in under a reporting policy of `delivery`. */
function wholeSweep({ delivery = "confidential", comments = [], dryRun = false } = {}) {
  const fixture = structuredClone(FIXTURE);
  fixture.read.issues[0].comments.push(...comments);
  const standIn = createStandIn(stateOfFixture(fixture));
  const out = [];
  let nonces = 0;
  const env = {
    GITHUB_REPOSITORY: "o/r",
    GITHUB_RUN_ID: "1001",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: "o/r/.github/workflows/factory-dispatcher.yml@refs/heads/main",
    GITHUB_OUTPUT: "/the/output/file",
    AGENT_KIT_START_RECORDS: "1",
    AGENT_KIT_FACTORY_ENABLED: "true",
    AGENT_KIT_FACTORY_DAILY_TOKENS: "",
  };
  runFromEnvironment({
    gh: standIn.gh,
    env,
    dryRun,
    clock: () => NOW,
    nonce: (issue, attempt) => `${issue}-${attempt}-${++nonces}`,
    out: (line) => out.push(line),
    err: (line) => out.push(line),
    reporting: { delivery: () => delivery, caller: () => CALLER, append: () => {} },
  });
  const repository = standIn.calls.filter((args) => args.includes("{default_branch, id}"));
  return { standIn, out, nonces: () => nonces, repository };
}

describe("a whole sweep", () => {
  it("gives the second run the nonces of the first", () => {
    const got = wholeSweep();
    const bodies = got.standIn.commentsOf(7).map((c) => c.body);
    assert.ok(
      bodies.some((b) => b.includes("claim=7-1-1 stage=qa")),
      got.out.join("\n"),
    );
    // The second run starts security after the look, and QA keeps the nonce of the first.
    assert.ok(
      got.standIn.commentsOf(7).some((c) => c.body.includes("stage=security")),
      got.out.join("\n"),
    );
    assert.equal(got.nonces(), 2);
  });

  it("asks the same in a dry run, and writes nothing", () => {
    const live = withThird(securityClaim(2, { expires: "2026-12-02T08:00:00Z" }));
    const got = wholeSweep({ dryRun: true, comments: [live] });
    assert.ok(
      got.out.some((line) => line.startsWith("security evidence: issue #7:")),
      got.out.join("\n"),
    );
    const written = got.standIn.calls
      .map((args) => parseCall(args))
      .filter((call) =>
        call.path === "graphql"
          ? /^\s*mutation\b/.test(String(call.fields.query).replace(/^query=/, ""))
          : call.method !== "GET",
      );
    assert.deepEqual(written, []);
  });

  it("asks for the repository only when a Claim is asked about", () => {
    const none = wholeSweep();
    const live = securityClaim(2);
    const claim = { ...live, body: withClaimBase(live.body, BASE) };
    const one = wholeSweep({
      comments: [
        { ...claim, body: claim.body.replace("expires=2026-12-02T11", "expires=2026-12-02T08") },
      ],
    });
    assert.deepEqual([none.repository.length, one.repository.length], [0, 1]);
    assert.deepEqual(one.standIn.unknown, []);
  });
});

describe("a restart that the same sweep takes", () => {
  const event = (kind, label, actor, at) => ({ kind, label, actor, at });
  const restarted = [
    event("labeled", "factory:checking", BOT, "2026-12-02T08:00:00Z"),
    event("unlabeled", "factory:checking", "owner", "2026-12-02T09:30:00Z"),
    event("labeled", "factory:queued", "owner", "2026-12-02T09:30:00Z"),
  ];
  const claimsAsked = (before) => {
    const read = readOf({
      comments: [releasedClaim(2, "paused")],
      issue: {
        labels: ["factory:queued", "factory:paused"],
        timeline: [...before, event("labeled", "factory:paused", BOT, "2026-12-02T09:40:00Z")],
      },
    });
    read.statuses = {
      [HEAD]: [
        {
          context: SECURITY_CONTEXT,
          state: "error",
          description: refusalDescription("advisories-token"),
          creator: BOT,
          createdAt: "2026-12-02T09:10:00Z",
        },
      ],
    };
    return run(read, confidential(undefined)).asks.map((a) => a.claim?.claim);
  };

  it("asks nothing of a Claim from before it", () => {
    assert.deepEqual([claimsAsked([]), claimsAsked(restarted)], [["s2"], []]);
  });
});

describe("the day's budget", () => {
  it("lets no look be asked when it has no room for the audit", () => {
    const got = (daily_tokens) => {
      const read = readOf();
      read.spend = { comments: [] };
      const made = run(read, confidential(undefined), "workflow", { budget: { daily_tokens } });
      return made.asks.length;
    };
    assert.deepEqual([got(1_000_000_000), got(1)], [1, 0]);
  });
});

describe("the read that the sweep was given", () => {
  const folder = new URL("./fixtures/factory/sweep/", import.meta.url);

  it("is as it was for every sweep fixture, frozen", () => {
    for (const name of readdirSync(folder)) {
      const fixture = JSON.parse(readFileSync(new URL(name, folder), "utf8"));
      for (const policy of ["private", "confidential"]) {
        const read = structuredClone(fixture.read);
        assert.doesNotThrow(
          () =>
            sweep({
              read: freeze(read),
              config: fixture.config ?? {},
              killSwitch: fixture.killSwitch,
              now: Date.parse(fixture.now),
              ctx: {
                engine: { name: "workflow", identity: BOT },
                run: "1001",
                nonce: (issue, attempt) => `n${issue}a${attempt}`,
                capabilities: { securityEvidence: { policy, records: [] } },
              },
            }),
          `${name} under a ${policy} policy`,
        );
        assert.deepEqual(read, fixture.read, name);
      }
    }
  });
});
