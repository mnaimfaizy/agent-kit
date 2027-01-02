// The security Stage under a confidential reporting policy, or one that cannot
// be read: when a sweep starts one, what it sends, and the list of starts it
// keeps. Whole sweeps over the GitHub stand-in, with the policy's kind, the
// Caller's text and the output file given as plain functions.

import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

import { createWorkflowEngine } from "../cli/src/factory/engine/workflow-engine.mjs";
import { parseClaim, renderClaimComment } from "../cli/src/factory/sweep/markers.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { liveClaimsOf } from "../cli/src/factory/sweep/sweep-core.mjs";
import {
  SECURITY_START_NOTICES as NOTICES,
  securityStartsOf,
  takesRevision,
} from "../cli/src/factory/sweep/security-starts.mjs";
import { createStandIn, parseCall } from "./factory-github-stand-in.mjs";

const NOW = Date.parse("2026-12-02T10:00:00Z");
const BOT = "github-actions[bot]";
const HEAD = "a1".repeat(20);
const BASE = "b2".repeat(20);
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
const ENV = {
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

const claimOf = (stage, number, extra) => ({
  engine: "workflow",
  claim: `${stage}${number}`,
  stage,
  attempt: 1,
  run: "900",
  expires: "2026-12-02T08:00:00Z",
  ...extra,
});
const pullNumber = (issue) => 100 + issue;

/** A task in `checking` with a verified head and no Stage check: QA and security both start. */
const checking = (number, pull = {}) => ({
  number,
  labels: ["factory:checking"],
  comments: [
    {
      id: number,
      author: BOT,
      body: renderClaimComment(claimOf("build", number, { released: "done" })),
      createdAt: "2026-12-02T07:00:00Z",
    },
  ],
  pulls: [
    {
      number: pullNumber(number),
      state: "OPEN",
      branch: `factory/${number}/attempt-1`,
      head: HEAD,
      base: BASE,
      ci: "SUCCESS",
      ...pull,
    },
  ],
});

/** One sweep. `timeline` holds the `gh` calls and the written lines in the order they happened. */
function sweep({ issues = [checking(7)], delivery = "confidential", env = {}, ...given } = {}) {
  const { caller = CALLER, reporting = true, append, onCall, out = () => {}, ...state } = given;
  const timeline = [];
  const standIn = createStandIn({
    issues,
    nowIso: "2026-12-02T10:00:00Z",
    ...state,
    onCall: (call) => {
      timeline.push(call);
      return onCall?.(call, standIn);
    },
  });
  const lines = [];
  const errors = [];
  let nonces = 0;
  let asked = 0;
  const exit = runFromEnvironment({
    gh: standIn.gh,
    env: { ...ENV, ...env },
    clock: () => NOW,
    nonce: (issue, attempt) => `${issue}-${attempt}-${++nonces}`,
    out: (line) => {
      out(line);
      lines.push(line);
    },
    err: (line) => errors.push(line),
    ...(reporting
      ? {
          reporting: {
            delivery: () => {
              asked += 1;
              return delivery;
            },
            caller: () => {
              if (caller instanceof Error) throw caller;
              return caller;
            },
            append: (line) => {
              if (append) append(line);
              timeline.push({ line });
            },
          },
        }
      : // Without one the sweep would read the policy by the API.
        { reporting: { delivery: () => "absent" } }),
  });
  assert.deepEqual(standIn.unknown, []);
  assert.deepEqual(errors, []);
  const written = timeline.filter((t) => t.line !== undefined).map((t) => t.line);
  const starts = (stage) =>
    timeline.filter((t) => t.path?.endsWith(`/factory-${stage}.yml/dispatches`));
  const claims = (issue, stage) =>
    standIn
      .commentsOf(issue)
      .map((c) => parseClaim(c.body))
      .filter((c) => c?.stage === stage);
  const said = lines.filter((l) => Object.values(NOTICES).some((text) => l.endsWith(text)));
  return { exit, lines, timeline, written, starts, claims, said, standIn, asked };
}

/** The rules alone, where a request or a written line fails the test. */
const rulesOf = (given = {}) =>
  securityStartsOf({
    delivery: "confidential",
    env: ENV,
    slug: "o/r",
    gh: () => assert.fail("nothing is asked"),
    defaultBranch: () => "main",
    caller: () => CALLER,
    append: () => assert.fail("nothing is written"),
    ...given,
  });

const listOf = (line) => {
  assert.match(line, /^starts=\[.*\]$/);
  return JSON.parse(line.slice("starts=".length));
};

/** No security Claim, start or record, no read of the pull request, and the QA Stage started. */
function assertHeld(result, issues, notices) {
  for (const issue of issues) {
    assert.deepEqual(result.claims(issue, "security"), []);
    assert.equal(result.claims(issue, "qa").length, 1);
    assert.deepEqual(result.standIn.issues.find((i) => i.number === issue).labels, [
      "factory:checking",
    ]);
  }
  assert.deepEqual(result.starts("security"), []);
  assert.equal(result.starts("qa").length, issues.length);
  assert.deepEqual(result.written, []);
  assert.deepEqual(result.said, notices);
  assert.equal(result.exit, 0);
}

test("with no policy or a private one, the calls, the log and the exit code are those of a sweep that reads none", () => {
  const plain = sweep({ reporting: false, issues: [checking(7), checking(8)] });
  assert.equal(plain.starts("security").length, 2);
  for (const delivery of ["absent", "private"]) {
    for (const env of [{}, { GITHUB_EVENT_NAME: "pull_request", GITHUB_RUN_ATTEMPT: "2" }]) {
      const same = sweep({ delivery, env, caller: null, issues: [checking(7), checking(8)] });
      assert.deepEqual(same.standIn.calls, plain.standIn.calls);
      assert.deepEqual(same.lines, plain.lines);
      assert.equal(same.exit, plain.exit);
      assert.deepEqual(same.written, []);
    }
  }
});

test("the policy is not asked for while the Kill switch is off", () => {
  const off = sweep({ env: { AGENT_KIT_FACTORY_ENABLED: "" } });
  assert.equal(off.asked, 0);
  assert.deepEqual(off.standIn.calls, []);
  assert.equal(sweep().asked, 1);
});

test("a confidential start reads the pull request, writes the Claim, sends both commits and records the run", () => {
  const r = sweep();
  assert.equal(r.exit, 0);
  assert.deepEqual(r.said, []);
  const [claim] = r.claims(7, "security");
  const [start] = r.starts("security");
  assert.deepEqual(start.headers, { "X-GitHub-Api-Version": "2026-03-10" });
  assert.deepEqual(start.fields, {
    ref: "refs/heads/main",
    "inputs[issue]": "7",
    "inputs[attempt]": "1",
    "inputs[claim]": claim.claim,
    "inputs[head]": HEAD,
    "inputs[base]": BASE,
  });
  assert.deepEqual(r.written.map(listOf), [
    [{ claim: claim.claim, run: "7360001", head: HEAD, base: BASE }],
  ]);
  const at = r.timeline.indexOf(start);
  const before = r.timeline.slice(at - 3, at).map((c) => `${c.method} ${c.path}`);
  assert.deepEqual(before, [
    "GET repos/o/r/pulls/107",
    "POST repos/o/r/issues/7/comments",
    "GET repos/o/r/issues/7/comments",
  ]);
  assert.equal(r.timeline.filter((c) => c.path?.startsWith("repos/o/r/pulls/107")).length, 1);
  const [qa] = r.starts("qa");
  assert.deepEqual(qa.headers, {});
  assert.deepEqual(Object.keys(qa.fields), [
    "ref",
    "inputs[issue]",
    "inputs[attempt]",
    "inputs[claim]",
  ]);
  assert.equal(qa.fields.ref, "main");
});

test("a security Claim under a confidential policy lasts long enough for every job", () => {
  const minutes = (claim) => (Date.parse(claim.expires) - NOW) / 60_000;
  const confidential = sweep();
  assert.equal(minutes(confidential.claims(7, "security")[0]), 180);
  assert.equal(minutes(confidential.claims(7, "qa")[0]), 60);
  assert.equal(minutes(sweep({ delivery: "private" }).claims(7, "security")[0]), 60);

  const workflow = readFileSync(
    new URL("../.github/workflows/security-confidential-reusable.yml", import.meta.url),
    "utf8",
  );
  const limit = (job) =>
    Number(
      new RegExp(`^  ${job}:\\n(?:(?:    .*)?\\n)*?    timeout-minutes: (\\d+)$`, "m").exec(
        workflow,
      )[1],
    );
  const jobs =
    limit("start") +
    limit("audit") +
    limit("publish") +
    Math.max(limit("receipt"), limit("result"));
  // 80 is what is left for a Caller's own jobs and the wait for machines.
  assert.ok(jobs + 80 <= 180, `the jobs may take ${jobs} minutes`);
});

test("a Claim with the third line is overdue by its own expiry, not by the Stage's minutes", () => {
  const first = renderClaimComment(claimOf("security", 7, { expires: "2026-12-02T12:00:00Z" }));
  const third = `<!-- factory:claim-delivery v=1 confidential base=${BASE} -->`;
  const overdue = (body) => {
    const comments = [{ id: 1, author: BOT, body, createdAt: "2026-12-02T08:30:00Z" }];
    return liveClaimsOf({
      read: { issues: [{ number: 7, labels: ["factory:checking"], comments }] },
      config: {},
      now: NOW,
      engine: { name: "workflow", identity: BOT },
    }).claims[0].overdue;
  };
  assert.equal(overdue(first), true);
  assert.equal(overdue(`${first.split("\n")[0]}\nhead\n${third}`), false);
});

test("each start is in the list before the next request goes out, and the last line holds them all", () => {
  const r = sweep({ issues: [checking(7), checking(8), checking(9)] });
  assert.deepEqual(
    r.written.map((line) => listOf(line).map((s) => s.run)),
    [["7360001"], ["7360001", "7360002"], ["7360001", "7360002", "7360003"]],
  );
  const claims = [7, 8, 9].map((n) => r.claims(n, "security")[0].claim);
  assert.deepEqual(
    listOf(r.written.at(-1)).map((s) => s.claim),
    claims,
  );
  for (const start of r.starts("security")) {
    assert.ok(
      r.timeline[r.timeline.indexOf(start) + 1].line,
      "the list follows the answer at once",
    );
  }
});

test("a start GitHub refuses leaves its Claim and no record, and loses none of the others", () => {
  const r = sweep({
    issues: [checking(7), checking(8), checking(9)],
    onCall: (call) =>
      call.fields["inputs[issue]"] === "8" && call.path.includes("factory-security")
        ? { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 500)" }
        : undefined,
  });
  assert.equal(r.exit, 1);
  assert.equal(r.claims(8, "security").length, 1);
  assert.deepEqual(
    listOf(r.written.at(-1)).map((s) => s.claim),
    [7, 9].map((n) => r.claims(n, "security")[0].claim),
  );
});

test("a sweep that dies after a start has already written its record", () => {
  const written = [];
  const dying = () =>
    sweep({
      issues: [checking(7)],
      append: (line) => written.push(line),
      out: () => {
        if (written.length) throw new Error("the sweep dies here");
      },
    });
  assert.throws(dying, /dies here/);
  assert.equal(listOf(written.at(-1)).length, 1);
});

const STOPS = [
  ["an unreadable policy", { delivery: "unreadable" }, "policy"],
  ["a kind the sweep does not know", { delivery: "other" }, "policy"],
  ["no word of a record job", { env: { AGENT_KIT_START_RECORDS: undefined } }, "record-job"],
  ["another word of it", { env: { AGENT_KIT_START_RECORDS: "true" } }, "record-job"],
  ["a pull_request wake", { env: { GITHUB_EVENT_NAME: "pull_request" } }, "place"],
  ["an event a Consumer added", { env: { GITHUB_EVENT_NAME: "push" } }, "place"],
  ["no event", { env: { GITHUB_EVENT_NAME: undefined } }, "place"],
  ["a repeated run", { env: { GITHUB_RUN_ATTEMPT: "2" } }, "place"],
  ["no attempt", { env: { GITHUB_RUN_ATTEMPT: undefined } }, "place"],
  ["another branch", { env: { GITHUB_REF: "refs/heads/other" } }, "place"],
  ["a tag named like the default branch", { env: { GITHUB_REF: "refs/tags/main" } }, "place"],
  ["no ref", { env: { GITHUB_REF: undefined } }, "place"],
  ...[
    "o/r/.github/workflows/other.yml@refs/heads/main",
    "o/r/.github/workflows/factory-dispatcher.yml@refs/tags/main",
    "x/r/.github/workflows/factory-dispatcher.yml@refs/heads/main",
    undefined,
  ].map((ref) => [`the workflow ref ${ref}`, { env: { GITHUB_WORKFLOW_REF: ref } }, "place"]),
  ["no Caller", { caller: null }, "caller"],
  ["a Caller that cannot be read", { caller: new Error("not UTF-8") }, "caller"],
  ["a Caller without base", { caller: CALLER.replace("base:", "bases:") }, "caller"],
  ["a Caller without head", { caller: CALLER.replace("head:", "heads:") }, "caller"],
  ["no output file", { env: { GITHUB_OUTPUT: undefined } }, "output"],
  ["an empty output file name", { env: { GITHUB_OUTPUT: "" } }, "output"],
];
for (const [name, options, code] of STOPS) {
  test(`${name} starts no security Stage, writes no Claim, and says so once for two tasks`, () => {
    const r = sweep({ ...options, issues: [checking(7), checking(8)] });
    assertHeld(r, [7, 8], [`notice: ${NOTICES[code]}`]);
    assert.ok(!r.timeline.some((c) => c.path?.startsWith("repos/o/r/pulls/")));
  });
}

test("each of the three wakes the reader accepts starts one", () => {
  for (const event of ["issues", "schedule", "workflow_dispatch"]) {
    assert.equal(sweep({ env: { GITHUB_EVENT_NAME: event } }).written.length, 1, event);
  }
});

test("a default branch that cannot be read, or has another name, starts none", () => {
  const other = sweep({ branch: "trunk" });
  assertHeld(other, [7], [`notice: ${NOTICES.place}`]);
  const unnamed = {
    GITHUB_REF: "refs/heads/",
    GITHUB_WORKFLOW_REF: ENV.GITHUB_WORKFLOW_REF.replace("main", ""),
  };
  const starts = rulesOf({ env: { ...ENV, ...unnamed }, defaultBranch: () => "" });
  assert.equal(starts.capability.stop.code, "place");
  const unread = () => {
    throw new Error("HTTP 502");
  };
  assert.equal(rulesOf({ defaultBranch: unread }).capability.stop.code, "place");
});

test("a Claim out of its form, or a sweep that starts none, is refused before anything is asked", () => {
  const action = (claim) => ({ claim: { claim }, pull: 107, head: HEAD });
  const asked = [];
  const gh = (args) => {
    asked.push(args);
    return { status: 1, stdout: "", stderr: "" };
  };
  for (const claim of ["7 1", "", undefined, "a\nb"]) {
    assert.deepEqual(rulesOf({ gh }).refusal(action(claim)), { message: NOTICES.pull });
  }
  const stopped = rulesOf({ gh, delivery: "unreadable" });
  assert.deepEqual(stopped.refusal(action("7-1-a")), { message: NOTICES.pull });
  assert.equal(asked.length, 0);
  rulesOf({ gh }).refusal(action("7-1-a"));
  assert.equal(asked.length, 1);
});

test("the first reason that applies is the one that is said", () => {
  const all = {
    delivery: "unreadable",
    caller: null,
    env: {
      AGENT_KIT_START_RECORDS: undefined,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_OUTPUT: undefined,
    },
  };
  const said = (options) => sweep(options).said;
  assert.deepEqual(said(all), [`notice: ${NOTICES.policy}`]);
  const confidential = { ...all, delivery: "confidential" };
  assert.deepEqual(said(confidential), [`notice: ${NOTICES["record-job"]}`]);
  const recorded = { ...all.env, AGENT_KIT_START_RECORDS: "1" };
  assert.deepEqual(said({ ...confidential, env: recorded }), [`notice: ${NOTICES.place}`]);
  const placed = { ...recorded, GITHUB_EVENT_NAME: "issues" };
  assert.deepEqual(said({ ...confidential, env: placed }), [`notice: ${NOTICES.caller}`]);
  assert.deepEqual(said({ ...confidential, env: placed, caller: CALLER }), [
    `notice: ${NOTICES.output}`,
  ]);
});

test("nothing is said where no security Stage would have started", () => {
  const quiet = (options) =>
    assert.deepEqual(sweep({ delivery: "unreadable", ...options }).said, []);
  quiet({ issues: [] });
  quiet({ issues: [checking(7, { mergeable: false })] });
  quiet({ issues: [checking(7, { mergeable: null })] });
  // The Daily cap would have held it.
  quiet({ env: { AGENT_KIT_FACTORY_DAILY_TOKENS: "1" } });
});

const PULLS = [
  ["a changed head", { head: "c3".repeat(20) }],
  ["a closed pull request", { state: "CLOSED" }],
  ["a merged one", { state: "MERGED" }],
  ["one of a fork", { headRepo: "someone/r" }],
  ["a base that is no full commit", { base: "b2b2b2" }],
  ["a base in capitals", { base: "B2".repeat(20) }],
];
for (const [name, pull] of PULLS) {
  test(`${name} at the read before the Claim: no Claim, no failed action, and the next task goes on`, () => {
    const r = sweep({ issues: [checking(7), checking(8)], pulls: { 107: pull } });
    assert.equal(r.exit, 0);
    assert.deepEqual(r.claims(7, "security"), []);
    assert.equal(r.claims(7, "qa").length, 1);
    assert.deepEqual(r.said, [`notice #7: ${NOTICES.pull}`]);
    assert.deepEqual(
      listOf(r.written.at(-1)).map((s) => s.claim),
      [r.claims(8, "security")[0].claim],
    );
    assert.equal(r.starts("security").length, 1);
  });
}

const whole = {
  number: 107,
  state: "open",
  head: { sha: HEAD, repo: { full_name: "o/r" } },
  base: { sha: BASE },
};
const ANSWERS = [
  ["a failed read", { status: 1, stdout: "", stderr: "HTTP 502" }],
  [
    "a failed read that prints a whole answer",
    { status: 1, stdout: JSON.stringify(whole), stderr: "" },
  ],
  ["a killed read", { status: null, stdout: "", stderr: "" }],
  ["an answer that is no JSON", { status: 0, stdout: "<html>", stderr: "" }],
  ["null", { status: 0, stdout: "null", stderr: "" }],
  ...[
    ["no base", { ...whole, base: null }],
    ["another number", { ...whole, number: 108 }],
    ["a deleted head repository", { ...whole, head: { sha: HEAD, repo: null } }],
    ["a base of another type", { ...whole, base: { sha: [BASE] } }],
  ].map(([name, value]) => [name, { status: 0, stdout: JSON.stringify(value), stderr: "" }]),
];
for (const [name, answer] of ANSWERS) {
  test(`${name} at the read before the Claim holds the start alone`, () => {
    const r = sweep({
      onCall: (call) => (call.path === "repos/o/r/pulls/107" ? answer : undefined),
    });
    assertHeld(r, [7], [`notice #7: ${NOTICES.pull}`]);
  });
}

const NO_RUN = [
  ["no body", ""],
  ["no id", "{}"],
  ["null", "null"],
  ["an id as text", '{"workflow_run_id":"7360001"}'],
  ["zero", '{"workflow_run_id":0}'],
  ["a negative id", '{"workflow_run_id":-1}'],
  ["a fraction", '{"workflow_run_id":1.5}'],
  ["an id past the safe integers", '{"workflow_run_id":9007199254740993}'],
  ["no JSON", "<html>"],
];
for (const [name, stdout] of NO_RUN) {
  test(`a good answer with ${name} gives no record and one notice, and starts nothing again`, () => {
    let first = true;
    const r = sweep({
      issues: [checking(7), checking(8)],
      onCall: (call) => {
        if (!call.path.endsWith("/factory-security.yml/dispatches") || !first) return undefined;
        first = false;
        return { status: 0, stdout, stderr: "" };
      },
    });
    assert.equal(r.exit, 0);
    assert.deepEqual(r.said, [`notice #7: ${NOTICES["no-run"]}`]);
    assert.equal(r.claims(7, "security")[0].released, undefined);
    assert.equal(r.starts("security").length, 2);
    assert.deepEqual(
      r.written.map((line) => listOf(line).map((s) => s.claim)),
      [[r.claims(8, "security")[0].claim]],
    );
  });
}

test("a list that cannot be written is said once, and no further security Stage starts in the sweep", () => {
  const r = sweep({
    issues: [checking(7), checking(8), checking(9)],
    append: () => {
      throw new Error("ENOSPC");
    },
  });
  assert.equal(r.exit, 0);
  assert.deepEqual(r.said, [`notice #7: ${NOTICES.unwritten}`]);
  assert.equal(r.starts("security").length, 1);
  assert.equal(r.claims(7, "security").length, 1);
  assert.deepEqual([...r.claims(8, "security"), ...r.claims(9, "security")], []);
  assert.equal(r.starts("qa").length, 3);
});

test("after 256 records no further security Stage starts, checked before the Claim and said once", () => {
  const issues = Array.from({ length: 259 }, (_, i) => checking(1000 + i));
  const r = sweep({ issues });
  assert.equal(r.starts("security").length, 256);
  assert.equal(listOf(r.written.at(-1)).length, 256);
  assert.deepEqual(r.said, [`notice #1256: ${NOTICES.full}`]);
  for (const n of [1256, 1257, 1258]) assert.deepEqual(r.claims(n, "security"), []);
  assert.ok(!r.timeline.some((c) => c.path === "repos/o/r/pulls/1356"));
  assert.equal(r.starts("qa").length, 259);
});

test("a security Claim that loses its race starts nothing and leaves no record", () => {
  const r = sweep({
    // The rival's Claim lands between this sweep's read of the tracker and its own Claim.
    onCall: (call, standIn) => {
      if (call.path !== "repos/o/r/pulls/107") return;
      standIn.commentsOf(7).push({
        id: 20,
        author: BOT,
        body: renderClaimComment(claimOf("security", 7, { expires: "2026-12-02T11:00:00Z" })),
        createdAt: "2026-12-02T09:59:00Z",
      });
    },
  });
  assert.equal(r.exit, 1);
  assert.deepEqual(r.starts("security"), []);
  assert.deepEqual(r.written, []);
  assert.deepEqual(
    r.claims(7, "security").map((c) => c.released),
    [undefined, "lost-race"],
  );
});

const queuedWithClaim = (number, stage) => ({
  number,
  labels: ["factory:queued", "ready-for-agent"],
  comments: [
    {
      id: number,
      author: BOT,
      body: renderClaimComment(claimOf(stage, number, { expires: "2026-12-02T11:00:00Z" })),
      createdAt: "2026-12-02T09:50:00Z",
    },
  ],
});

test("a live security Claim on a queued task is never resumed under a confidential or unreadable policy", () => {
  const issues = [queuedWithClaim(7, "security"), queuedWithClaim(8, "security")];
  for (const delivery of ["confidential", "unreadable"]) {
    const r = sweep({ delivery, issues });
    assert.equal(r.exit, 0);
    assert.deepEqual(r.starts("security"), []);
    assert.deepEqual(r.said, [`notice: ${NOTICES.resume}`]);
    for (const n of [7, 8]) {
      assert.deepEqual(r.standIn.issues.find((i) => i.number === n).labels, issues[0].labels);
      assert.equal(r.claims(n, "security")[0].released, undefined);
    }
    assert.deepEqual(r.written, []);
    assert.ok(r.timeline.every((c) => c.method === "GET" || c.path === "graphql"));
  }
  assert.equal(sweep({ delivery: "private", issues }).starts("security").length, 2);
});

test("a Claim of another Stage on a queued task is resumed as before", () => {
  const issues = [queuedWithClaim(7, "plan")];
  const plain = sweep({ reporting: false, issues });
  const r = sweep({ issues });
  assert.equal(r.starts("plan").length, 1);
  assert.deepEqual(r.starts("plan"), plain.starts("plan"));
});

test("a Claim that expires under a confidential policy ends as any other", () => {
  const issue = queuedWithClaim(7, "security");
  issue.comments[0].body = renderClaimComment(claimOf("security", 7));
  const asPrivate = sweep({ delivery: "private", issues: [issue] });
  assert.notEqual(asPrivate.claims(7, "security")[0].released, undefined);
  const records = (r) =>
    r.standIn.issues
      .flatMap((i) => i.comments)
      .flatMap((c) => /^<!-- factory:hold v=1 kind=(\w+)/.exec(c.body)?.[1] ?? []);
  const others = (r) =>
    r.standIn.issues.map((i) => ({
      ...i,
      comments: i.comments.filter((c) => !c.body.startsWith("<!-- factory:hold ")),
    }));
  assert.deepEqual(records(asPrivate), ["technical", "usage"]);
  // In force, the evidence says how the run ended, and the status and `expires` no longer do.
  // Nothing shows that the audit did not complete, so its Claim is released `done`, not `held`,
  // and its run is cancelled: nothing shows that it ended either. Under an unreadable policy the
  // release waits with the evidence.
  for (const [delivery, holds, released] of [
    ["confidential", ["delivery", "unattributed", "usage"], "done"],
    // Nothing is read under a policy that cannot be read, so the evidence is waited for.
    ["unreadable", ["usage"], undefined],
  ]) {
    const r = sweep({ delivery, issues: [issue] });
    assert.deepEqual(records(r), holds, delivery);
    assert.equal(r.claims(7, "security")[0].released, released, delivery);
    // The printed lines differ by the evidence's line, the release and one comment for each hold.
    const comment = "done: comment #7";
    const after = asPrivate.lines.slice(asPrivate.lines.lastIndexOf(comment) + 1, -1);
    const releases = released
      ? ["done: cancel-stage #7 security claim security7", "done: release #7"]
      : [];
    assert.deepEqual(
      r.lines,
      [
        ...(delivery === "confidential" ? ["security evidence: issue #7: claim-lines"] : []),
        ...releases,
        ...holds.map(() => comment),
        ...after,
        `factory sweep: ${releases.length + holds.length + after.length} actions, 0 failed`,
      ],
      delivery,
    );
    // Everything else on the tracker is as under a private policy, that Claim's release aside.
    const unreleased = (r) =>
      others(r).map((i) => ({
        ...i,
        comments: i.comments.map((c) =>
          c.id === issue.comments[0].id
            ? { ...c, body: c.body.replace(/ released=[a-z]+/, "") }
            : c,
        ),
      }));
    assert.deepEqual(unreleased(r), unreleased(asPrivate), delivery);
  }
});

test("the engine takes a confidential start only for the security Stage, with a full head and base", () => {
  const calls = [];
  const engine = createWorkflowEngine({
    repo: "o/r",
    ref: () => "main",
    gh: (args) => {
      calls.push(args);
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  const start = { issue: 7, stage: "security", attempt: 1, claim: "c", confidential: true };
  for (const bad of [
    {},
    { head: HEAD },
    { base: BASE },
    { head: HEAD, base: "main" },
    { head: HEAD.toUpperCase(), base: BASE },
    { head: HEAD, base: BASE, stage: "qa" },
  ]) {
    assert.throws(() => engine.startStage({ ...start, ...bad }), /confidential start/);
  }
  assert.deepEqual(calls, []);
  const answering = (stdout) =>
    createWorkflowEngine({
      repo: "o/r",
      ref: () => "main",
      gh: () => ({ status: 0, stdout, stderr: "" }),
    }).startStage({ ...start, head: HEAD, base: BASE });
  for (const [name, stdout] of NO_RUN) assert.deepEqual(answering(stdout), { run: null }, name);
  assert.deepEqual(answering('{"workflow_run_id":7360001}'), { run: 7360001 });
  const plain = { issue: 7, stage: "security", attempt: 1, claim: "c", head: HEAD, base: BASE };
  assert.equal(engine.startStage(plain), undefined);
  const { headers, fields } = parseCall(calls[0]);
  assert.deepEqual(headers, {});
  assert.deepEqual(fields, {
    ref: "main",
    "inputs[issue]": "7",
    "inputs[attempt]": "1",
    "inputs[claim]": "c",
  });
});

test("the Caller takes a revision only where workflow_dispatch declares both inputs", () => {
  assert.equal(takesRevision(CALLER), true);
  assert.equal(takesRevision(CALLER.replace("on:", '"on":')), true);
  for (const text of [
    null,
    "",
    "on: push\n",
    "on: { workflow_dispatch: { inputs: { head: {}, base: {} } } }\n",
    "on:\n  workflow_dispatch:\n",
    "on:\n  workflow_dispatch:\n    inputs:\n      - head\n      - base\n",
    CALLER.replace("workflow_dispatch:", "workflow_call:"),
    CALLER.replace("on:", "__proto__:"),
    // Keys the reader would otherwise find on an object's prototype.
    `__proto__:\n${CALLER.replace(/^/gm, "  ")}`,
    "on:\n  workflow_dispatch:\n    __proto__:\n      inputs:\n        head:\n        base:\n",
    "head:\nbase:\n",
  ]) {
    assert.equal(takesRevision(text), false, JSON.stringify(text));
  }
});

test("every notice is one line of fixed text", () => {
  for (const text of Object.values(NOTICES)) assert.match(text, /^[^\n\r$]+$/);
});
