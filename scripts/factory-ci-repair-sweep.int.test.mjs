// The red build head, end to end through one `sweep()` over inline reads: off by default,
// a handoff when opted in and supported, and every crash point of the handoff resumed by identifier.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseHandoffNote,
  parseRepairLink,
  renderHandoffNote,
  renderRepairLink,
} from "../cli/src/factory/sweep/markers.mjs";
import { repairSupport, repairSupportOf } from "../cli/src/factory/sweep/repair-support.mjs";
import { decideGate } from "../cli/src/factory/gate/gate-core.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a".repeat(40);
const LIVE = "2026-12-02T11:00:00Z";
const PLAN =
  '<!-- agent-kit-plan plan=1 claim=c7 -->**Plan 1**\n```agent-kit-plan\n{\n  "plan_version": 1,\n  "risk": "low",\n  "risk_reason": "Docs only.",\n  "allowed_paths": ["docs/**"],\n  "size": "s",\n  "qa": "none",\n  "test_plan": [{ "criterion": "The page exists", "check": "manual", "how": "Open it." }]\n}\n```\n\n## Agent plan\n\nDo it.';
const marker = (c, stage, attempt, expires, released) =>
  `<!-- factory:claim v=1 engine=workflow claim=${c} stage=${stage} attempt=${attempt} run=9 expires=${expires}${released ? ` released=${released}` : ""} -->`;
const comment = (id, body) => ({ id, author: BOT, body, createdAt: "2026-12-02T08:00:00Z" });
const link = renderRepairLink({ origin: "b1", head: HEAD });
const repairBody = `${marker("r1", "ci-repair", 1, LIVE)}\n${link}\nFactory claim: ci-repair`;

const task = (labels, comments, ci = "FAILURE") => ({
  number: 7,
  title: "Issue 7",
  labels,
  comments: [
    comment(1, marker("c7", "plan", 1, "2026-12-02T07:00:00Z", "done")),
    comment(2, PLAN),
    ...comments,
  ],
  pulls: [{ number: 12, state: "OPEN", branch: "factory/7/attempt-1", ci, head: HEAD }],
});
const run = (issue, { config = {}, capabilities } = {}) =>
  sweep({
    read: { issues: [issue] },
    config,
    killSwitch: "true",
    now: "2026-12-02T10:00:00Z",
    ctx: {
      engine: { name: "workflow", identity: BOT },
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
      capabilities,
    },
  });
const kinds = (actions) =>
  actions.filter((a) => a.type !== "notice").map((a) => a.type + (a.reason ? `:${a.reason}` : ""));
const building = (...more) =>
  task(["factory:building"], [comment(3, marker("b1", "build", 1, LIVE)), ...more]);
const ON = { config: { ci_repair: { enabled: true } }, capabilities: { ciRepair: true } };

test("with nothing configured a red head still costs one Attempt and goes back to planned", () => {
  const k = kinds(run(building()));
  assert.ok(k.includes("set-state:ci-failed"));
  assert.ok(!k.includes("claim") && !k.includes("set-state:repair-handoff"));
});

test("opted in but the engine cannot run the Stage: the same bounded rebuild", () => {
  const k = kinds(run(building(), { ...ON, capabilities: {} }));
  assert.ok(k.includes("set-state:ci-failed"));
});

test("opted in and supported: repair Claim, note, deferred release, then the move", () => {
  const k = kinds(run(building(), ON));
  assert.deepEqual(k, [
    "comment",
    "claim",
    "comment",
    "release:deferred",
    "set-state:repair-handoff",
    "start-stage",
  ]);
});

test("crash after the repair Claim: the next sweep writes the rest and no second Claim", () => {
  const k = kinds(run(building(comment(4, repairBody)), ON));
  assert.deepEqual(k, [
    "comment",
    "comment",
    "release:deferred",
    "set-state:repair-handoff",
    "start-stage",
  ]);
});

test("crash after the note: the release and the move", () => {
  const k = kinds(
    run(
      building(
        comment(4, repairBody),
        comment(5, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
      ),
      ON,
    ),
  );
  assert.deepEqual(k, ["comment", "release:deferred", "set-state:repair-handoff", "start-stage"]);
});

test("crash after the deferred release: the label is moved, nothing rebuilds", () => {
  const issue = task(
    ["factory:building"],
    [
      comment(3, marker("b1", "build", 1, LIVE, "deferred")),
      comment(4, repairBody),
      comment(5, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
    ],
  );
  assert.deepEqual(kinds(run(issue, ON)), ["set-state:repair-handoff", "start-stage"]);
  assert.deepEqual(
    kinds(run(issue)),
    ["set-state:repair-handoff", "start-stage"],
    "even once the switch is off",
  );
});

test("a green head is never handed off", () => {
  const k = kinds(
    run(task(["factory:building"], [comment(3, marker("b1", "build", 1, LIVE))], "SUCCESS"), ON),
  );
  assert.ok(!k.includes("claim"));
});

// Opted in, but an installation without the Caller or the label (or an engine that lists its Stages
// without this one) must write no repair Claim, note or deferred release.

const facts = ({ caller = "name: x\n", label = true, stages } = {}) =>
  repairSupport({
    enabled: true,
    engine: { stages },
    readCaller: () => caller,
    labelExists: () => label,
  });

test("capability facts: every missing or unreadable one is unsupported with its reason", () => {
  assert.equal(facts().ciRepair, true);
  for (const [name, input] of [
    ["no Caller", { caller: null }],
    ["empty Caller", { caller: "  " }],
    ["no label", { label: false }],
    ["a non-boolean label read", { label: "yes" }],
    ["an engine whose list lacks the Stage", { stages: ["build"] }],
  ]) {
    const got = facts(input);
    assert.equal(got.ciRepair, false, name);
    assert.ok(got.why, name);
  }
  const throws = () => {
    throw new Error("boom");
  };
  assert.equal(
    repairSupport({ enabled: true, engine: {}, readCaller: throws, labelExists: () => true })
      .ciRepair,
    false,
  );
  assert.equal(
    repairSupport({ enabled: true, engine: {}, readCaller: () => "x", labelExists: throws })
      .ciRepair,
    false,
  );
});

test("an engine that declares it needs no Caller skips that check alone, and only for a literal false", () => {
  const noCaller = (repairCaller, over = {}) =>
    repairSupport({
      enabled: true,
      engine: { stages: ["ci-repair"], repairCaller },
      readCaller: () => {
        throw new Error("the Caller was read");
      },
      labelExists: () => true,
      ...over,
    });
  assert.equal(noCaller(false).ciRepair, true);
  // The label check stays, and so does the Stage list.
  assert.equal(noCaller(false, { labelExists: () => false }).ciRepair, false);
  assert.equal(
    noCaller(false, { engine: { stages: ["build"], repairCaller: false } }).ciRepair,
    false,
  );
  for (const value of [undefined, true, null, 0, "", "false", [], {}]) {
    assert.equal(noCaller(value).ciRepair, false, `${JSON.stringify(value)} is still checked`);
    assert.match(String(noCaller(value).why), /factory-ci-repair\.yml/, JSON.stringify(value));
  }
  const workflow = { stages: ["ci-repair"], repairCaller: undefined };
  assert.equal(
    repairSupport({
      enabled: true,
      engine: workflow,
      readCaller: () => null,
      labelExists: () => true,
    }).ciRepair,
    false,
  );
});

test("an installation that has not opted in reads nothing", () => {
  const throws = () => assert.fail("read");
  for (const enabled of [undefined, false, "true", 1])
    assert.deepEqual(
      repairSupport({ enabled, engine: {}, readCaller: throws, labelExists: throws }),
      { ciRepair: false, why: null },
    );
});

test("the tracker and gh wiring asks for the Caller on the default branch and the label by name", () => {
  const seen = [];
  const tracker = {
    defaultBranch: () => "main",
    readFile: (path, ref) => (seen.push(["file", path, ref]), "name: x\n"),
  };
  const gh = (args) => (seen.push(["gh", args[1]]), { status: 0 });
  const got = repairSupportOf({ enabled: true, engine: {}, tracker, gh, slug: "o/r" });
  assert.equal(got.ciRepair, true);
  assert.deepEqual(seen, [
    ["file", ".github/workflows/factory-ci-repair.yml", "main"],
    ["gh", "repos/o/r/labels/factory%3Arepairing-ci"],
  ]);
  const missing = repairSupportOf({
    enabled: true,
    engine: {},
    tracker: { ...tracker, readFile: () => null },
    gh,
    slug: "o/r",
  });
  assert.equal(missing.ciRepair, false);
});

test("opted in without the Caller or the label: no repair Claim, note or deferred release, and today's rebuild", () => {
  const today = kinds(run(building()));
  for (const input of [{ caller: null }, { label: false }]) {
    const support = facts(input);
    const got = run(building(), {
      config: { ci_repair: { enabled: true } },
      capabilities: { ciRepair: support.ciRepair },
    });
    assert.deepEqual(kinds(got), today);
    assert.ok(!got.some((a) => a.type === "claim" || a.reason === "deferred"));
    assert.ok(!got.some((a) => a.type === "comment" && /factory:handoff/.test(a.body)));
  }
});

const handedOff = (release, ci) =>
  task(
    ["factory:repairing-ci"],
    [
      comment(3, marker("b1", "build", 1, LIVE, "deferred")),
      comment(4, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
      comment(
        5,
        `${marker("r1", "ci-repair", 1, LIVE, release)}\n${link}\nFactory claim: ci-repair`,
      ),
    ],
    ci,
  );

test("a repair that ended done on the unchanged head with fresh green CI returns the task to review", () => {
  assert.deepEqual(kinds(run(handedOff("done", "SUCCESS"), ON)), ["set-state:repair-verified"]);
});

test("a repair that ended done while CI is still red is charged once and the task is rebuilt", () => {
  const k = kinds(run(handedOff("done", "FAILURE"), ON));
  assert.deepEqual(k, ["comment", "comment", "set-state:repair-failed"]);
});

test("a failed repair moves the task back once; a Stage infrastructure error does the same without a note", () => {
  assert.deepEqual(kinds(run(handedOff("failed", "FAILURE"), ON)), [
    "comment",
    "set-state:repair-failed",
  ]);
  assert.deepEqual(kinds(run(handedOff("error", "FAILURE"), ON)), [
    "comment",
    "set-state:repair-error",
  ]);
});

// The failed checks are never lost: one `ci-failed` note per head, on every path.

const ciNotes = (actions) =>
  actions.filter((a) => a.type === "comment" && /factory:ci-failed/.test(a.body));
const failedPull = (issue) => {
  issue.pulls[0].failedChecks = ["Tests", "Lint"];
  return issue;
};

test("the handoff writes the ci-failed note first, once per head", () => {
  const got = run(failedPull(building()), ON);
  assert.equal(kinds(got)[0], "comment");
  assert.match(ciNotes(got)[0].body, /`Tests`, `Lint`/);
  assert.equal(ciNotes(got).length, 1);
  const noted = failedPull(building(comment(4, ciNotes(got)[0].body)));
  assert.equal(ciNotes(run(noted, ON)).length, 0, "a crash after the note never writes a second");
  assert.deepEqual(kinds(run(noted, ON)).slice(0, 2), ["claim", "comment"]);
});

test("a failed repair leaves the failed checks for the rebuild when no note exists", () => {
  const issue = failedPull(handedOff("failed", "FAILURE"));
  assert.equal(ciNotes(run(issue, ON)).length, 1);
  const noted = failedPull(handedOff("failed", "FAILURE"));
  noted.comments.push(comment(9, ciNotes(run(issue, ON))[0].body));
  assert.equal(ciNotes(run(noted, ON)).length, 0);
});

// A handoff begun and abandoned leaves a live repair Claim that ran nothing: it is released
// `lost-race`, which is no round and no Attempt, whichever way the task goes on.

const strayRelease = (actions) =>
  actions.filter((a) => a.type === "release" && a.commentId === 4 && a.reason === "lost-race");
const halfHandoff = (ci = "FAILURE", labels = ["factory:building"], ...more) =>
  task(labels, [comment(3, marker("b1", "build", 1, LIVE)), comment(4, repairBody), ...more], ci);

test("an abandoned handoff is released free when CI turns green, with or without the note", () => {
  const note = comment(5, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD }));
  for (const issue of [
    halfHandoff("SUCCESS"),
    halfHandoff("SUCCESS", ["factory:building"], note),
  ]) {
    const got = run(issue, ON);
    assert.equal(strayRelease(got).length, 1);
    assert.deepEqual(kinds(got), [
      "cancel-stage",
      "release:lost-race",
      "set-state:head-verified",
      "release:done",
    ]);
  }
});

test("an abandoned handoff is released free when the switch goes off or the capability goes", () => {
  for (const opts of [{}, { ...ON, capabilities: {} }]) {
    const got = run(halfHandoff(), opts);
    assert.equal(strayRelease(got).length, 1);
    assert.ok(kinds(got).includes("set-state:ci-failed"));
  }
});

test("a pause releases the repair Claim with the build Claim, with no round and no Attempt", () => {
  const got = run(halfHandoff("FAILURE", ["factory:building", "factory:paused"]), ON);
  assert.deepEqual(
    got.filter((a) => a.type === "release").map((a) => [a.commentId, a.reason]),
    [
      [3, "paused"],
      [4, "paused"],
    ],
  );
  // The pause is lifted: both Claims are released `paused`, and the red head hands off again.
  const resumed = task(
    ["factory:building"],
    [
      comment(3, marker("b1", "build", 1, LIVE, "paused")),
      comment(4, repairBody.replace(`expires=${LIVE}`, `expires=${LIVE} released=paused`)),
    ],
  );
  assert.ok(kinds(run(resumed, ON)).includes("set-state:repair-handoff") === false);
  const again = task(
    ["factory:building"],
    [
      comment(3, marker("b1", "build", 1, "2026-12-02T09:00:00Z", "paused")),
      comment(4, repairBody.replace(`expires=${LIVE}`, `expires=${LIVE} released=paused`)),
      comment(6, marker("b2", "build", 2, LIVE)),
    ],
  );
  again.pulls[0].branch = "factory/7/attempt-2";
  const oneRound = { ...ON, config: { ci_repair: { enabled: true, rounds_per_task: 1 } } };
  assert.ok(kinds(run(again, oneRound)).includes("set-state:repair-handoff"), "no round was spent");
});

test("a pause on a task already in repairing-ci releases the live repair Claim too", () => {
  const issue = handedOff("pending-placeholder", "FAILURE");
  issue.comments[4] = comment(5, repairBody);
  issue.labels.push("factory:paused");
  assert.deepEqual(
    run(issue, ON)
      .filter((a) => a.type === "release")
      .map((a) => a.reason),
    ["paused"],
  );
});

test("a repair Claim of an expired build Claim that never started is released free", () => {
  const issue = task(
    ["factory:building"],
    [comment(3, marker("b1", "build", 1, "2026-12-02T09:30:00Z")), comment(4, repairBody)],
    "PENDING",
  );
  assert.equal(strayRelease(run(issue, ON)).length, 1);
});

// Resolve and review-response heads go through the same plan.

const resolving = (...more) =>
  task(
    ["factory:resolving"],
    [
      comment(3, marker("b1", "build", 1, "2026-12-02T07:30:00Z", "done")),
      comment(4, marker("x1", "resolve", 1, LIVE)),
      comment(
        5,
        `<!-- factory:resolved v=1 claim=x1 from=${"c".repeat(40)} head=${HEAD} base=${"d".repeat(40)} -->\nresolved`,
      ),
      ...more,
    ],
    "FAILURE",
  );

test("a resolve head hands off from resolving, on its own Claim, pull request and head", () => {
  const got = run(failedPull(resolving()), ON);
  const claim = got.find((a) => a.type === "claim");
  assert.equal(claim.claim.stage, "ci-repair");
  assert.deepEqual(parseRepairLink(claim.body), { origin: "x1", head: HEAD });
  const move = got.find((a) => a.type === "set-state");
  assert.deepEqual(
    [move.from, move.to, move.reason],
    ["resolving", "repairing-ci", "repair-handoff"],
  );
  assert.equal(got.find((a) => a.reason === "deferred").commentId, 4);
  assert.equal(got.at(-1).type, "start-stage");
  assert.equal(ciNotes(got).length, 1);
});

test("a resolve head with the switch off or no support is charged as today", () => {
  const got = run(resolving(), {});
  assert.ok(got.some((a) => a.type === "set-state" && a.reason === "ci-failed"));
  assert.ok(!got.some((a) => a.type === "claim"));
});

test("a task left in resolving after the deferred release has its label moved, then the Stage starts", () => {
  const note = (r) => renderHandoffNote({ claim: "x1", repair: r, head: HEAD });
  const issue = task(
    ["factory:resolving"],
    [
      comment(3, marker("b1", "build", 1, "2026-12-02T07:30:00Z", "done")),
      comment(4, marker("x1", "resolve", 1, LIVE, "deferred")),
      comment(
        5,
        `${marker("r1", "ci-repair", 1, LIVE)}\n${renderRepairLink({ origin: "x1", head: HEAD })}\nFactory claim: ci-repair`,
      ),
      comment(6, note("r1")),
    ],
  );
  assert.deepEqual(kinds(run(issue, ON)), ["set-state:repair-handoff", "start-stage"]);
});

const responding = (ci = "FAILURE", ...more) =>
  task(
    ["factory:review-responding"],
    [
      comment(3, marker("b1", "build", 1, "2026-12-02T07:30:00Z", "done")),
      comment(4, marker("q1", "review-respond", 1, LIVE)),
      comment(5, `<!-- factory:review-response v=1 head=${"c".repeat(40)} next=${HEAD} -->`),
      ...more,
    ],
    ci,
  );

test("a review-response head hands off from review-responding, on the round's Claim", () => {
  const got = run(responding(), { ...ON, config: { ci_repair: { enabled: true } } });
  const claim = got.find((a) => a.type === "claim");
  assert.deepEqual(parseRepairLink(claim.body), { origin: "q1", head: HEAD });
  const move = got.find((a) => a.type === "set-state");
  assert.deepEqual([move.from, move.to], ["review-responding", "repairing-ci"]);
  assert.equal(got.find((a) => a.reason === "deferred").commentId, 4);
});

test("a review-response head with the switch off goes to review as before", () => {
  const got = run(responding(), {});
  assert.ok(got.some((a) => a.type === "set-state" && a.to === "reviewing"));
  assert.ok(!got.some((a) => a.type === "claim"));
});

// A review response's CI is rarely done at the first sweep after the push.

const halfRepair = (origin, id) =>
  comment(
    id,
    `${marker("r1", "ci-repair", 1, LIVE)}\n${renderRepairLink({ origin, head: HEAD })}\nFactory claim: ci-repair`,
  );
const EXPIRED = "2026-12-02T09:30:00Z";
const expiredRound = (ci, ...more) => {
  const issue = responding(ci, ...more);
  issue.comments.find((c) => c.id === 4).body = marker("q1", "review-respond", 1, EXPIRED);
  return issue;
};

test("a response whose CI has not ended waits while the round's Claim is live, then goes where CI says", () => {
  for (const ci of ["PENDING", "EXPECTED", null]) assert.deepEqual(run(responding(ci), ON), []);
  assert.ok(run(responding("FAILURE"), ON).some((a) => a.type === "claim"));
  const green = kinds(run(responding("SUCCESS"), ON));
  assert.deepEqual(green, ["release:done", "set-state:response-pushed"]);
});

test("the wait ends with the round's Claim: the pushed head goes to review and nothing is charged", () => {
  const got = run(expiredRound("PENDING"), ON);
  assert.ok(got.some((a) => a.type === "set-state" && a.to === "reviewing"));
  assert.ok(!got.some((a) => a.type === "claim" || a.reason === "failed"));
});

test("with the switch off or the Stage unsupported a pending response is not waited for", () => {
  for (const opts of [{}, { ...ON, capabilities: {} }, { ...ON, config: {} }]) {
    const got = run(responding("PENDING"), opts);
    assert.ok(got.some((a) => a.type === "set-state" && a.to === "reviewing"));
  }
});

test("an abandoned handoff's repair Claim is released free whichever way a response round ends", () => {
  const strays = (got) => got.filter((a) => a.reason === "lost-race").length;
  assert.equal(strays(run(responding("SUCCESS", halfRepair("q1", 20)), ON)), 1);
  assert.equal(strays(run(expiredRound("PENDING", halfRepair("q1", 20)), ON)), 1);
  assert.equal(strays(run(expiredRound("PENDING", halfRepair("q1", 20)), {})), 1);
  assert.equal(strays(run(expiredRound("FAILURE", halfRepair("q1", 20)), ON)), 1);
});

test("a resolution that fails or expires releases its abandoned repair Claim free", () => {
  const strays = (got) => got.filter((a) => a.reason === "lost-race").length;
  const expired = resolving(halfRepair("x1", 20));
  expired.comments.find((c) => c.id === 4).body = marker("x1", "resolve", 1, EXPIRED);
  expired.pulls[0].ci = "PENDING";
  assert.equal(strays(run(expired, ON)), 1);
  const asked = resolving(
    halfRepair("x1", 20),
    comment(6, `<!-- factory:resolve-failed v=1 claim=x1 -->\nfailed`),
  );
  asked.pulls[0].ci = "PENDING";
  asked.comments = asked.comments.filter((c) => !c.body.includes("factory:resolved"));
  assert.equal(strays(run(asked, ON)), 1);
});

// Nothing starts the Stage unless the handoff's last write does.

test("the Stage starts last, and a crash just before it starts nothing twice", () => {
  const got = run(building(), ON);
  assert.equal(got.at(-1).type, "start-stage");
  assert.equal(got.at(-1).claim, got.find((a) => a.type === "claim").claim.claim);
  // The sweep ended after the move: the task is in repairing-ci with a live repair Claim. It is
  // waited for, never written again, and when it expires the failure is charged once.
  const crashed = task(
    ["factory:repairing-ci"],
    [
      comment(3, marker("b1", "build", 1, LIVE, "deferred")),
      comment(4, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
      comment(5, repairBody),
    ],
  );
  const waiting = run(crashed, ON);
  assert.ok(!waiting.some((a) => a.type === "claim" || a.type === "start-stage"));
  const later = sweep({
    read: { issues: [crashed] },
    config: ON.config,
    killSwitch: "true",
    now: "2026-12-02T12:00:00Z",
    ctx: {
      engine: { name: "workflow", identity: BOT },
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
      capabilities: ON.capabilities,
    },
  });
  assert.deepEqual(
    kinds(later).filter((k) => k.startsWith("set-state")),
    ["set-state:repair-failed"],
  );
  assert.ok(!later.some((a) => a.type === "claim" || a.type === "start-stage"));
});

// An older repair of the same stage, settled long ago, then a later Claim that ended in the crash window.
const oldRepair = (origin, stage, released) => [
  comment(6, marker(origin, stage, 1, LIVE, "deferred")),
  comment(7, renderHandoffNote({ claim: origin, repair: "r0", head: HEAD })),
  comment(
    8,
    `${marker("r0", "ci-repair", 1, LIVE, released)}\n${renderRepairLink({ origin, head: HEAD })}\nFactory claim: ci-repair`,
  ),
];
const earlierBuild = comment(3, marker("b1", "build", 1, "2026-12-02T07:30:00Z", "done"));
const staleCases = (released) => [
  [
    "review-responding",
    task(
      ["factory:review-responding"],
      [
        earlierBuild,
        ...oldRepair("q1", "review-respond", released),
        comment(9, marker("q2", "review-respond", 2, LIVE, "done")),
        comment(10, `<!-- factory:review-response v=1 head=${"c".repeat(40)} next=${HEAD} -->`),
      ],
      "SUCCESS",
    ),
    "reviewing",
  ],
  [
    "resolving",
    task(
      ["factory:resolving"],
      [
        earlierBuild,
        ...oldRepair("x1", "resolve", released),
        comment(9, marker("x2", "resolve", 2, LIVE, "done")),
        comment(
          10,
          `<!-- factory:resolved v=1 claim=x2 from=${"c".repeat(40)} head=${HEAD} base=${"d".repeat(40)} -->\nresolved`,
        ),
      ],
      "SUCCESS",
    ),
    "checking",
  ],
];

for (const released of ["failed", "done"]) {
  for (const [name, issue, to] of staleCases(released)) {
    test(`${name}: an older settled repair (${released}) is not a handoff of the newest Claim, so the move is today's`, () => {
      const got = run(issue, ON);
      assert.ok(!got.some((a) => a.type === "set-state" && a.to === "repairing-ci"));
      assert.ok(!got.some((a) => a.type === "start-stage"));
      assert.ok(got.some((a) => a.type === "set-state" && a.to === to));
    });
  }
  test(`building: an older settled repair (${released}) does not move a later failed Attempt to repairing-ci`, () => {
    const issue = task(
      ["factory:building"],
      [...oldRepair("b1", "build", released), comment(9, marker("b2", "build", 2, LIVE, "failed"))],
    );
    issue.pulls.push({ ...issue.pulls[0], number: 13, branch: "factory/7/attempt-2" });
    const got = run(issue, ON);
    assert.ok(!got.some((a) => a.type === "set-state" && a.to === "repairing-ci"));
    assert.ok(!got.some((a) => a.type === "comment"));
    assert.ok(got.some((a) => a.type === "notice" && a.code === "building-without-claim"));
  });
}

test("the real interrupted move still moves and starts the Stage when an older settled handoff of the stage exists", () => {
  const issue = task(
    ["factory:resolving"],
    [
      earlierBuild,
      ...oldRepair("x1", "resolve", "failed"),
      comment(9, marker("x2", "resolve", 2, LIVE, "deferred")),
      comment(
        10,
        `${marker("r2", "ci-repair", 2, LIVE)}\n${renderRepairLink({ origin: "x2", head: HEAD })}\nFactory claim: ci-repair`,
      ),
      comment(11, renderHandoffNote({ claim: "x2", repair: "r2", head: HEAD })),
    ],
  );
  assert.deepEqual(kinds(run(issue, ON)), ["set-state:repair-handoff", "start-stage"]);
});

// The Daily cap, real: the repair's own reservation must fit before any of the handoff is written.

const capped = (issue, daily_tokens) =>
  sweep({
    read: { issues: [issue], spend: { comments: [] } },
    config: { ...ON.config, budget: { daily_tokens } },
    killSwitch: "true",
    now: "2026-12-02T10:00:00Z",
    ctx: {
      engine: { name: "workflow", identity: BOT },
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
      capabilities: ON.capabilities,
    },
  });
const TOO_SMALL = 1_000_000;
const ROOMY = 100_000_000;
const origins = [
  ["build", () => building(), "set-state:ci-failed"],
  ["review-respond", () => responding(), "set-state:response-pushed"],
  ["resolve", () => failedPull(resolving()), "set-state:ci-failed"],
];

for (const [name, issueOf, instead] of origins) {
  test(`a repair that does not fit the Daily cap starts nothing from a ${name} head, and says why`, () => {
    const got = capped(issueOf(), TOO_SMALL);
    const k = kinds(got);
    assert.ok(!k.includes("claim"), "no repair Claim");
    assert.ok(!k.includes("start-stage") && !k.includes("set-state:repair-handoff"));
    assert.ok(!k.includes("release:deferred"), "no deferred release");
    assert.ok(
      !got.some((a) => a.type === "comment" && parseHandoffNote(a.body)),
      "no handoff note",
    );
    assert.ok(k.includes(instead), `today's path instead: ${instead}`);
    const why = got.find((a) => a.type === "notice" && a.code === "daily-cap-wait");
    assert.match(why?.message ?? "", /Daily cap \(\d+ tokens, budget.daily_tokens\)/);
  });

  test(`a repair that fits the Daily cap starts from a ${name} head`, () => {
    const got = capped(issueOf(), ROOMY);
    const k = kinds(got);
    assert.ok(k.includes("claim") && k.includes("start-stage"));
    assert.ok(k.includes("set-state:repair-handoff"));
    assert.ok(!got.some((a) => a.code === "daily-cap-wait"));
  });
}

// A partial build opens a draft whose state line says so; a repair may fix its CI, never its status.

const GREEN_GATE = (draftHead) => ({
  mode: "shadow",
  autoTiers: ["low"],
  killSwitch: "true",
  paused: false,
  pull: { state: "OPEN", head: draftHead },
  statuses: ["factory/review", "factory/qa", "factory/security"].map((context) => ({
    context,
    state: "success",
    description: context === "factory/review" ? "review passed" : "passed",
    creator: BOT,
  })),
  carriedFrom: null,
  plan: { risk: "low", allowed_paths: ["src/**"], size: "s" },
  rulesText: '{ "rules": [] }',
  labels: [],
  files: ["src/a.mjs"],
  required: ["ci"],
  headChecks: [{ name: "ci", state: "success" }],
  baseGreen: true,
  behind: false,
  conflict: false,
  mergeTaken: false,
  lines: 12,
  isEngine: (login) => login === BOT,
});

test("a red partial draft is repaired like any red build head: the sweep never reads the draft flag", () => {
  const draft = building();
  draft.pulls[0].draft = true;
  assert.deepEqual(kinds(run(draft, ON)), kinds(run(building(), ON)));
  assert.deepEqual(kinds(run(draft)), kinds(run(building())));
});

test("a repaired partial draft with fresh green CI is still held by the merge gate", () => {
  const repaired = "b".repeat(40);
  const text = { head: HEAD, outcome: "partial", risk: "low", required: [], records: [] };
  const held = decideGate({
    ...GREEN_GATE(repaired),
    draft: true,
    text: { ...text, head: repaired },
  });
  assert.equal(held.decision, "hold");
  assert.ok(held.reasons.includes("draft pull request"), held.reasons.join());
  assert.ok(held.reasons.includes("partial work: a person decides"), held.reasons.join());
  // The repair pushes a new head and leaves the text alone: the stale text holds as well.
  const untouched = decideGate({ ...GREEN_GATE(repaired), draft: true, text });
  assert.equal(untouched.decision, "hold");
  assert.ok(untouched.reasons.includes("draft pull request"));
  assert.ok(untouched.reasons.includes("partial work: a person decides"));
  // The same facts for a finished, ready pull request are not held on these two.
  const finished = decideGate({
    ...GREEN_GATE(repaired),
    draft: false,
    text: { ...text, head: repaired, outcome: "complete" },
  });
  assert.ok(!finished.reasons?.includes("draft pull request"));
  assert.ok(!finished.reasons?.includes("partial work: a person decides"));
});

// A repair Stage refused before it started: the task is paused with one comment, no Attempt.

const REFUSED = "credential:anthropic_api_key";
const releaseComment = (claim, refused = REFUSED) =>
  `<!-- factory:release v=1 claim=${claim} stage=ci-repair attempt=1 outcome=failed tokens=0 -->\nFactory release: ci-repair stage, attempt 1, outcome failed, tokens 0.\nRefused: ${refused}`;
const refusedRepair = ({
  labels = ["factory:repairing-ci"],
  extra = [],
  by = BOT,
  claim = "r1",
} = {}) => {
  const issue = handedOff("pending-placeholder", "FAILURE");
  issue.labels = labels;
  issue.comments.push({ ...comment(6, releaseComment(claim)), author: by }, ...extra);
  issue.comments[4] = comment(5, repairBody);
  return issue;
};
const types = (actions) => actions.filter((a) => a.type !== "notice").map((a) => a.type);

test("a refused repair pauses the task: one comment, the label, the repair Claim released paused", () => {
  const got = run(refusedRepair(), ON).filter((a) => a.type !== "notice");
  assert.deepEqual(types(got), ["comment", "add-label", "release"]);
  assert.match(got[0].body, /The ci-repair Stage was refused before it started/);
  assert.match(got[0].body, /repository secret/);
  assert.match(
    got[0].body,
    /the build Stage runs again, on a new branch; the repair is not retried\./,
  );
  assert.equal(got[1].reason, "refused");
  assert.deepEqual([got[2].commentId, got[2].reason], [5, "paused"]);
});

test("the refusal comment names the Stage's real harness variables, in order", () => {
  const harness = refusedRepair();
  harness.comments[5] = comment(6, releaseComment("r1", "harness:codex"));
  const body = run(harness, ON).find((a) => a.type === "comment").body;
  assert.match(
    body,
    /\(`AGENT_KIT_FACTORY_CI_REPAIR_HARNESS`, `AGENT_KIT_CI_RECOVERY_HARNESS` or `AGENT_KIT_HARNESS`\)/,
  );
  assert.ok(!body.includes("<STAGE>"));
});

test("a refused repair charges nothing: the pause is a release paused and the build Claim stays deferred", () => {
  const got = run(refusedRepair(), ON);
  assert.deepEqual(
    got.filter((a) => a.type === "release").map((a) => a.reason),
    ["paused"],
  );
  assert.ok(!got.some((a) => a.type === "set-state"));
});

test("a refusal comment of someone else, for another Claim, or for an unnamed repair Claim pauses nothing", () => {
  assert.deepEqual(types(run(refusedRepair({ by: "someone" }), ON)), []);
  assert.deepEqual(types(run(refusedRepair({ claim: "zz" }), ON)), []);
  const unnamed = refusedRepair();
  unnamed.comments.splice(3, 1);
  assert.ok(!types(run(unnamed, ON)).includes("add-label"));
  const outside = refusedRepair();
  outside.comments[5] = comment(6, releaseComment("r1", "credential:not_on_the_list"));
  assert.deepEqual(types(run(outside, ON)), []);
});

test("an expired repair Claim with a refusal is not paused: it is released expired as before", () => {
  const issue = refusedRepair();
  issue.comments[4] = comment(
    5,
    repairBody.replace(`expires=${LIVE}`, "expires=2026-12-02T09:00:00Z"),
  );
  const got = run(issue, ON);
  assert.ok(!types(got).includes("add-label"));
  assert.deepEqual(
    got.filter((a) => a.type === "release").map((a) => a.reason),
    ["expired"],
  );
});

test("a sweep that stopped between the comment, the label and the release is finished with no second comment", () => {
  const first = run(refusedRepair(), ON);
  const note = first.find((a) => a.type === "comment").body;
  const said = refusedRepair({ extra: [comment(7, note)] });
  assert.deepEqual(types(run(said, ON)), ["add-label", "release"]);
  const labelled = refusedRepair({
    labels: ["factory:repairing-ci", "factory:paused"],
    extra: [comment(7, note)],
  });
  assert.deepEqual(
    run(labelled, ON)
      .filter((a) => a.type === "release")
      .map((a) => a.reason),
    ["paused"],
  );
  const done = refusedRepair({
    labels: ["factory:repairing-ci", "factory:paused"],
    extra: [comment(7, note)],
  });
  done.comments[4] = comment(
    5,
    repairBody.replace(`expires=${LIVE}`, `expires=${LIVE} released=paused`),
  );
  assert.deepEqual(types(run(done, ON)), []);
});

test("with factory:paused removed, the task goes to planned and the build runs again with no Attempt used", () => {
  const resumed = refusedRepair();
  resumed.comments[4] = comment(
    5,
    repairBody.replace(`expires=${LIVE}`, `expires=${LIVE} released=paused`),
  );
  const got = run(resumed, { ...ON, config: { max_attempts: 1, ci_repair: { enabled: true } } });
  assert.deepEqual(
    got.filter((a) => a.type === "set-state").map((a) => [a.from, a.to, a.reason]),
    [["repairing-ci", "planned", "resumed"]],
  );
});

test("once back in planned, the paused repair costs no Attempt: the build runs again on a new branch", () => {
  const planned = refusedRepair();
  planned.labels = ["factory:planned"];
  planned.comments[4] = comment(
    5,
    repairBody.replace(`expires=${LIVE}`, `expires=${LIVE} released=paused`),
  );
  const got = run(planned, { ...ON, config: { max_attempts: 1, ci_repair: { enabled: true } } });
  const claim = got.find((a) => a.type === "claim");
  assert.equal(claim?.claim.stage, "build");
  assert.equal(claim.claim.attempt, 2);
  assert.ok(!got.some((a) => a.type === "post-decision-request"), "not asked about Attempts");
});

// A refused repair ran nothing, so it uses no repair round (a person's pause of a running repair still does).
const afterResume = ({ refusal = true, by = BOT } = {}) => {
  const issue = task(
    ["factory:building"],
    [
      comment(3, marker("b1", "build", 1, "2026-12-02T09:00:00Z", "deferred")),
      comment(4, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
      comment(
        5,
        `${marker("r1", "ci-repair", 1, LIVE, "paused")}\n${link}\nFactory claim: ci-repair`,
      ),
      ...(refusal ? [{ ...comment(6, releaseComment("r1")), author: by }] : []),
      comment(7, marker("b2", "build", 2, LIVE)),
    ],
  );
  issue.pulls[0].branch = "factory/7/attempt-2";
  return issue;
};
const oneRound = { ...ON, config: { ci_repair: { enabled: true, rounds_per_task: 1 } } };

test("after a refused repair and a resume, the next red head is handed to a repair", () => {
  assert.ok(kinds(run(afterResume(), oneRound)).includes("set-state:repair-handoff"));
});

test("a repair a person paused, with no refusal, still spends its round", () => {
  const got = kinds(run(afterResume({ refusal: false }), oneRound));
  assert.ok(!got.includes("set-state:repair-handoff"), got.join());
});

test("a refusal comment of someone else does not make a paused repair free", () => {
  const got = kinds(run(afterResume({ by: "someone" }), oneRound));
  assert.ok(!got.includes("set-state:repair-handoff"), got.join());
});
