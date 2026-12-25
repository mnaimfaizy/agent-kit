// #515: every Factory Stage's limits, Task size, harness check and release
// comment. The release comment is a pure function with fixtures
// (scripts/fixtures/factory/release/cases.json); the commands run over a fake
// tracker; the sweep fixture `reviewing-with-a-stopped-run-counts-one-attempt`
// holds that a fired limit is one Attempt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { runStageLimits, runStageRelease } from "../cli/src/factory/claims/command.mjs";
import {
  outcomeOf,
  parseReleaseComment,
  parseReleaseUsage,
  parseUsage,
  REASONS,
  reasonOf,
  renderReleaseComment,
  runUrlOf,
} from "../cli/src/factory/claims/release.mjs";
import { checkFactoryHarness, PROXY_FRONTED } from "../cli/src/factory/limits/harness.mjs";
import { limitFlags, stageLimits, taskSizeOf } from "../cli/src/factory/limits/limits.mjs";
import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { renderDecisionRequest } from "../cli/src/factory/decision/request.mjs";
import { REPO_ROOT } from "../cli/src/factory/bundle.mjs";
import { CLAIM_GRACE_MINUTES } from "../cli/src/factory/sweep/states.mjs";

const CASES = JSON.parse(
  readFileSync(new URL("./fixtures/factory/release/cases.json", import.meta.url), "utf8"),
);
const CONFIG = readFileSync(
  new URL("../examples/factory/factory-config.json", import.meta.url),
  "utf8",
);
const BOT = "github-actions[bot]";

for (const c of CASES.render) {
  test(`release comment: ${c.name}`, () => {
    assert.equal(renderReleaseComment(c.input), c.comment);
    assert.deepEqual(parseReleaseComment(c.comment), c.input);
  });
}
for (const c of CASES.refused) {
  test(`release comment refuses ${c.name}`, () => {
    assert.throws(() => renderReleaseComment(c.input));
  });
}
// #682: the line people read gains a reason and a run link; the marker line is today's, byte for byte.
const MARKER_LINE =
  /^<!-- factory:release v=1 claim=\S+ stage=[a-z]+ attempt=[1-9][0-9]* outcome=[a-z:]+ tokens=(?:[0-9]+|unknown) -->$/;
for (const c of CASES.reasoned) {
  test(`release comment with a reason and a link: ${c.name}`, () => {
    const comment = renderReleaseComment(c.input);
    assert.equal(comment, c.comment);
    const [marker, sentence, ...more] = comment.split("\n");
    assert.match(marker, MARKER_LINE);
    assert.match(sentence, /^Factory release: [a-z]+ stage, attempt [0-9]+, outcome [a-z:]+, /);
    assert.ok(more.length <= 2 && more.every((l) => /^(Reason|Run): /.test(l)));
    // The parser reads the marker alone and ignores the new lines.
    assert.deepEqual(parseReleaseComment(comment), c.marker);
    // A comment with none of the new fields is today's two lines.
    const { reason, runUrl, engineRun, ...plain } = c.input;
    assert.equal(renderReleaseComment(plain).split("\n").length, 2);
    assert.equal(renderReleaseComment(plain).split("\n")[0], marker);
  });
}
for (const c of CASES.refusedReasoned) {
  test(`release comment refuses ${c.name}`, () => {
    assert.throws(() => renderReleaseComment(c.input));
  });
}
// #731: a refused Stage's release reads as a refusal; the marker stays what older readers parse.
test("a refused run's reason is the refusal, whatever the Launcher's code says", () => {
  for (const launcherCode of [null, undefined, 0, 1]) {
    assert.equal(
      reasonOf({ outcome: "failed", launcherCode, refused: "advisories-token" }),
      "refused",
    );
  }
});
for (const c of CASES.refusedRender) {
  test(`release comment of a refusal: ${c.name}`, () => {
    assert.equal(renderReleaseComment(c.input), c.comment);
    assert.match(c.comment.split("\n")[0], MARKER_LINE);
    assert.doesNotMatch(c.comment.slice(c.comment.indexOf("\n")), /failed|reported an exit code/);
    assert.deepEqual(parseReleaseComment(c.comment), c.parsed);
    // The comment the same run left before #731 parses to the same release.
    assert.deepEqual(parseReleaseComment(c.before), c.parsed);
  });
}
test("a refusal is written only as one: no other reason, no other outcome", () => {
  const refusal = {
    claim: "s1",
    stage: "security",
    attempt: 1,
    outcome: "failed",
    tokens: 0,
    refused: "advisories-token",
  };
  assert.equal(
    renderReleaseComment({ ...refusal, reason: "no-code" }),
    renderReleaseComment(refusal),
  );
  assert.throws(() => renderReleaseComment({ ...refusal, outcome: "done" }));
  assert.throws(() => renderReleaseComment({ ...refusal, refused: undefined, reason: "refused" }));
});

test("a done release adds at most the link, never a reason", () => {
  const done = CASES.reasoned.find((c) => c.name === "a done run adds only the link");
  assert.equal(done.comment.split("\n").length, 3);
  assert.equal(reasonOf({ outcome: "done", launcherCode: 0 }), null);
  assert.equal(reasonOf({ outcome: "done", launcherCode: null }), null);
});
test("the reason comes from the Launcher's code and usage, from a closed list", () => {
  const stopped = { tokens: 5, stopped: "minutes" };
  const quiet = { tokens: 5, stopped: null };
  const table = [
    [{ outcome: "failed", launcherCode: null }, "no-code"],
    [{ outcome: "failed", launcherCode: null, usage: quiet }, null],
    [{ outcome: "failed", launcherCode: undefined }, null],
    [{ outcome: "failed", launcherCode: 1 }, "agent-failed"],
    [{ outcome: "failed", launcherCode: 137, usage: quiet }, "agent-failed"],
    [{ outcome: "stopped:minutes", launcherCode: 3, usage: stopped }, "limit-minutes"],
    // A Stage that kept a verdict of its own (outcome failed) is not told a limit stopped it.
    [{ outcome: "failed", launcherCode: 3, usage: stopped }, null],
    // Exit 3 with no limit named in the usage is not a limit: the Launcher names it.
    [{ outcome: "failed", launcherCode: 3 }, "agent-failed"],
    [{ outcome: "failed", launcherCode: 3, usage: quiet }, "agent-failed"],
    [{ outcome: "failed", launcherCode: 0 }, "no-result"],
  ];
  for (const [input, expected] of table)
    assert.equal(reasonOf(input), expected, JSON.stringify(input));
});

for (const c of CASES.outcomes) {
  test(`a run's outcome: ${c.name}`, () => {
    assert.deepEqual(outcomeOf({ exitCode: c.exitCode, usageText: c.usage }), c.expect);
  });
}
test("an unknown release version, or a marker typed in prose, is no release", () => {
  assert.equal(
    parseReleaseComment(
      "<!-- factory:release v=2 claim=a stage=plan attempt=1 outcome=done tokens=1 -->",
    ),
    null,
  );
  assert.equal(
    parseReleaseComment(
      "see <!-- factory:release v=1 claim=a stage=plan attempt=1 outcome=done tokens=1 -->",
    ),
    null,
  );
  assert.equal(parseUsage("[1]"), null);
});

test("limits.<stage> from the example config reach the Launcher's flags", () => {
  const plan = stageLimits({ configText: CONFIG, stage: "plan" });
  assert.deepEqual(plan.limits, { turns: 40, minutes: 30, tokens: 1000000 });
  assert.deepEqual(limitFlags(plan.limits), [
    "--max-turns",
    "40",
    "--max-tokens",
    "1000000",
    "--scan-minutes",
    "30",
  ]);
  for (const stage of ["review", "review_respond", "qa", "security"]) {
    assert.ok(stageLimits({ configText: CONFIG, stage }).limits.tokens > 0, stage);
  }
});
test("a missing config gives the defaults, an unreadable or invalid one refuses", () => {
  assert.deepEqual(stageLimits({ configText: null, stage: "review" }).limits, {
    turns: 40,
    minutes: 45,
    tokens: 1000000,
  });
  for (const text of ["{", "[]", '{"limits":{"plan":{"turns":0,"minutes":1,"tokens":1}}}']) {
    assert.ok(stageLimits({ configText: text, stage: "plan" }).error, text);
  }
  assert.ok(
    stageLimits({
      configText: '{"limits":{"plan":{"turns":1,"minutes":1,"tokens":1,"money":9}}}',
      stage: "plan",
    }).error,
  );
  assert.ok(stageLimits({ configText: CONFIG, stage: "deploy" }).error);
});
test("the build's token cap is the row its Task size names", () => {
  const cap = (size) => stageLimits({ configText: CONFIG, stage: "build", size }).limits.tokens;
  assert.deepEqual([cap("s"), cap("m"), cap("l")], [2000000, 4000000, 8000000]);
  assert.ok(stageLimits({ configText: CONFIG, stage: "build" }).error, "a build needs a size");
  assert.ok(stageLimits({ configText: CONFIG, stage: "build", size: "xl" }).error);
});

test("a Task size is raised only by an A<n> answer, and never lowered", () => {
  const header = { size: "s" };
  assert.deepEqual(taskSizeOf({ header }), { size: "s" });
  assert.deepEqual(taskSizeOf({ header, answers: [{ n: 1, answer: "size: l" }] }), {
    size: "l",
    raisedBy: "A1",
  });
  assert.deepEqual(taskSizeOf({ header: { size: "l" }, answers: [{ n: 1, answer: "size: s" }] }), {
    size: "l",
  });
  assert.deepEqual(taskSizeOf({ header, answers: [{ n: 1, answer: "yes, make it bigger" }] }), {
    size: "s",
  });
  assert.ok(taskSizeOf({ header: null }).error);
});

test("a harness the proxy cannot front is refused with a named reason", () => {
  for (const h of PROXY_FRONTED) assert.deepEqual(checkFactoryHarness(h), { ok: true }, h);
  assert.deepEqual(checkFactoryHarness("custom:acme"), { ok: true });
  const cursor = checkFactoryHarness("cursor");
  assert.equal(cursor.ok, false);
  assert.match(cursor.reason, /Cursor CLI cannot be fronted by the model proxy/);
  assert.equal(checkFactoryHarness("mystery").ok, false);
});
test("the refused list matches the adapters: only Cursor routes by egress", () => {
  const source = (name) => readFileSync(`${REPO_ROOT}/cli/src/harness/${name}.mjs`, "utf8");
  for (const h of PROXY_FRONTED) {
    assert.match(source(h), /modelRoute: \{ profile\b/, h);
    assert.doesNotMatch(source(h), /egress: \{ hosts/, h);
  }
  assert.match(source("cursor"), /egress: \{ hosts/);
});

/** A fake tracker over one issue's comments. */
function tracker({ comments = [], config = CONFIG, writers = [] } = {}) {
  const state = { comments: [...comments], posted: [] };
  return {
    state,
    readFile: () => config,
    defaultBranch: () => "main",
    readComments: () => state.comments,
    readWriters: () => writers,
    postComment: (issue, body) => {
      state.posted.push({ issue, body });
      state.comments.push({ id: 900 + state.posted.length, author: BOT, body });
      return { id: 1, url: "u" };
    },
  };
}
const run = (fn, args, t, extra = {}) => {
  const out = [];
  const err = [];
  const outputs = [];
  const code = fn({
    gh: () => {
      throw new Error("no gh");
    },
    env: { GITHUB_REPOSITORY: "o/r" },
    args,
    tracker: t,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    appendOutput: (l) => outputs.push(l),
    readFile: () => null,
    ...extra,
  });
  return { code, out, err, outputs };
};
const PLAN_HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "c", check: "manual", how: "h" }],
};
const planComment = (id, header = PLAN_HEADER, n = 1) => ({
  id,
  author: BOT,
  body: renderPlanComment({ n, claim: "pc", header, prose: "## Agent plan\n\nDo it." }),
});

test("stage-limits prints the flags, and refuses cursor before reading anything", () => {
  const ok = run(runStageLimits, ["--stage", "plan", "--harness", "codex"], tracker());
  assert.equal(ok.code, 0);
  assert.ok(ok.outputs.includes("flags=--max-turns 40 --max-tokens 1000000 --scan-minutes 30"));
  const refused = run(runStageLimits, ["--stage", "review", "--harness", "cursor"], tracker());
  assert.equal(refused.code, 1);
  assert.match(refused.err.join("\n"), /Harness refused for a Factory Stage/);
  assert.deepEqual(refused.outputs, []);
});
test("stage-limits picks the build's cap from the latest plan's Task size", () => {
  const t = tracker({ comments: [planComment(1)] });
  const res = run(
    runStageLimits,
    ["--stage", "build", "--harness", "claude-code", "--issue", "7"],
    t,
  );
  assert.equal(res.code, 0, res.err.join("\n"));
  assert.ok(res.outputs.includes("size=s"));
  assert.ok(res.outputs.includes("tokens=2000000"));
  const big = tracker({ comments: [planComment(1, { ...PLAN_HEADER, size: "l" })] });
  assert.ok(
    run(
      runStageLimits,
      ["--stage", "build", "--harness", "codex", "--issue", "7"],
      big,
    ).outputs.includes("tokens=8000000"),
  );
});
test("a size raise needs a write user's answer to a request that follows the plan", () => {
  const request = {
    id: 2,
    author: BOT,
    body: renderDecisionRequest({
      attempt: 1,
      plan: 1,
      kinds: ["questions"],
      title: "Size",
      intro: "Bigger?",
      questions: [
        {
          question: "Raise the size?",
          options: ["size: m", "no"],
          recommendation: "1",
          evidence: "e",
        },
      ],
    }),
  };
  const answer = (author, text = "A1: size: m") => ({ id: 3, author, body: text });
  const sizeOf = (comments, writers) => {
    const r = run(
      runStageLimits,
      ["--stage", "build", "--harness", "codex", "--issue", "7"],
      tracker({ comments: [planComment(1), ...comments], writers }),
    );
    return r.outputs.find((o) => o.startsWith("size="));
  };
  assert.equal(sizeOf([request, answer("maint")], ["maint"]), "size=m");
  assert.equal(sizeOf([request, answer("maint", "A1: 1")], ["maint"]), "size=m", "by number");
  assert.equal(sizeOf([request, answer("maint", "A1: 2")], ["maint"]), "size=s", "the other one");
  assert.equal(
    sizeOf([request, answer("maint", "A1: size:\x07m")], ["maint"]),
    "size=m",
    "a control character is stripped",
  );
  assert.equal(sizeOf([request, answer("stranger")], ["maint"]), "size=s", "no write access");
  assert.equal(sizeOf([request, answer("maint", "A1: please")], ["maint"]), "size=s");
  assert.equal(sizeOf([request], ["maint"]), "size=s", "unanswered");
  // An answer to a request that came before the latest plan is for the plan it judged.
  assert.equal(
    sizeOf([request, answer("maint"), planComment(4, PLAN_HEADER, 2)], ["maint"]),
    "size=s",
  );
});

test("stage-release posts the Claim's release once, from the exit code and usage file", () => {
  const t = tracker();
  const args = ["--issue", "7", "--claim", "n7a1", "--attempt", "1", "--stage", "build"];
  const usage = JSON.stringify({ tokens: 2000000, stopped: "tokens" });
  const first = run(runStageRelease, [...args, "--exit-code", "3", "--usage", "u.json"], t, {
    readFile: () => Buffer.from(usage),
  });
  assert.equal(first.code, 0, first.err.join("\n"));
  assert.equal(
    t.state.posted[0].body,
    renderReleaseComment({
      claim: "n7a1",
      stage: "build",
      attempt: 1,
      outcome: "stopped:tokens",
      tokens: 2000000,
    }),
  );
  const again = run(runStageRelease, [...args, "--exit-code", "3", "--usage", "u.json"], t, {
    readFile: () => Buffer.from(usage),
  });
  assert.equal(again.code, 0);
  assert.equal(t.state.posted.length, 1, "one release per Claim");
});
test("stage-release --refused writes a Refused line of the closed list, once (#687)", () => {
  const t = tracker();
  const args = ["--issue", "7", "--claim", "n7a1", "--attempt", "1", "--stage", "plan"];
  const given = [
    ...args,
    "--exit-code",
    "1",
    "--launcher-code",
    "none",
    "--refused",
    "credential:openai_api_key",
  ];
  const first = run(runStageRelease, given, t);
  assert.equal(first.code, 0, first.err.join("\n"));
  assert.match(t.state.posted[0].body, /\nRefused: credential:openai_api_key$/);
  const posted = parseReleaseComment(t.state.posted[0].body);
  assert.equal(posted.refused, "credential:openai_api_key");
  assert.equal(posted.tokens, 0, "no Launcher ran, so nothing is charged against the Daily cap");
  run(runStageRelease, given, t);
  assert.equal(t.state.posted.length, 1, "one release per Claim");
});

test("stage-release --refused writes tokens=0 for every Stage but qa, review and security included (#687)", () => {
  for (const stage of ["plan", "build", "review", "security"]) {
    const t = tracker();
    const r = run(
      runStageRelease,
      ["--issue", "7", "--claim", "n7a1", "--attempt", "1", "--stage", stage].concat([
        "--exit-code",
        "1",
        "--launcher-code",
        "none",
        "--refused",
        "advisories-token",
      ]),
      t,
    );
    assert.equal(r.code, 0, stage);
    const posted = parseReleaseComment(t.state.posted[0].body);
    assert.deepEqual([posted.refused, posted.tokens], ["advisories-token", 0], stage);
  }
  // A run that was not refused keeps `unknown` when no usage file says otherwise.
  const t = tracker();
  run(
    runStageRelease,
    ["--issue", "7", "--claim", "n7a1", "--attempt", "1", "--stage", "review", "--exit-code", "1"],
    t,
  );
  assert.equal(parseReleaseComment(t.state.posted[0].body).tokens, "unknown");
});

test("stage-release --refused with a value outside the list writes no Refused line", () => {
  for (const value of ["credential:evil", "harness:", "anything", "advisories-token\nx"]) {
    const t = tracker();
    const r = run(
      runStageRelease,
      [
        "--issue",
        "7",
        "--claim",
        "n7a1",
        "--attempt",
        "1",
        "--stage",
        "build",
        "--exit-code",
        "1",
        "--refused",
        value,
      ],
      t,
    );
    assert.equal(r.code, 0, value);
    assert.doesNotMatch(t.state.posted[0].body, /Refused:/, value);
  }
});

test("stage-release with no usage file writes tokens=unknown, never zero", () => {
  const t = tracker();
  const res = run(
    runStageRelease,
    ["--issue", "7", "--claim", "c", "--attempt", "2", "--stage", "plan", "--exit-code", "0"],
    t,
  );
  assert.equal(res.code, 0);
  assert.equal(parseReleaseComment(t.state.posted[0].body).tokens, "unknown");
});
test("QA is covered in shape only: tokens 0 and the check's outcome; the Launcher run lands with the QA reusable ticket", () => {
  const t = tracker();
  const res = run(
    runStageRelease,
    ["--issue", "7", "--claim", "q", "--attempt", "1", "--stage", "qa", "--outcome", "failed"],
    t,
  );
  assert.equal(res.code, 0, res.err.join("\n"));
  assert.deepEqual(parseReleaseComment(t.state.posted[0].body), {
    claim: "q",
    stage: "qa",
    attempt: 1,
    outcome: "failed",
    tokens: 0,
  });
  const bad = run(
    runStageRelease,
    ["--issue", "7", "--claim", "q", "--attempt", "1", "--stage", "qa"],
    t,
  );
  assert.equal(bad.code, 2);
  assert.match(
    readFileSync(new URL("../docs/factory/qa.md", import.meta.url), "utf8"),
    /QA reusable/,
  );
});

// #682: the release command, case by case.
const RUN_ENV = {
  GITHUB_REPOSITORY: "o/r",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_RUN_ID: "4242",
  GITHUB_RUN_ATTEMPT: "2",
};
const RELEASE_ARGS = ["--issue", "7", "--claim", "n7a1", "--attempt", "1", "--stage", "review"];
const releaseBody = (extra, { env = RUN_ENV, readFile } = {}) => {
  const t = tracker();
  const res = run(runStageRelease, [...RELEASE_ARGS, ...extra], t, {
    env,
    ...(readFile ? { readFile } : {}),
  });
  assert.equal(res.code, 0, res.err.join("\n"));
  return t.state.posted[0].body;
};
const reasonLine = (body) => body.split("\n").find((l) => l.startsWith("Reason: "));
const usageOf = (stopped) => () => Buffer.from(JSON.stringify({ tokens: 9, stopped }));

test("no Launcher exit code says the Stage ended before the Launcher reported an exit code", () => {
  const body = releaseBody(["--exit-code", "1", "--launcher-code", "none"]);
  assert.equal(
    reasonLine(body),
    "Reason: the Stage ended before the Launcher reported an exit code.",
  );
  assert.deepEqual(parseReleaseComment(body), {
    claim: "n7a1",
    stage: "review",
    attempt: 1,
    outcome: "failed",
    tokens: "unknown",
  });
});
test("the absence of a code is passed, never inferred: an empty or stray value is refused, and none is no code", () => {
  for (const args of [
    [],
    ["--exit-code", ""],
    ["--exit-code", "none"],
    ["--exit-code", "1", "--launcher-code", ""],
    ["--exit-code", "1", "--launcher-code", "--usage", "u"],
    ["--exit-code", "1", "--launcher-code", "x"],
  ]) {
    const t = tracker();
    const res = run(runStageRelease, [...RELEASE_ARGS, ...args], t);
    assert.equal(res.code, 2, JSON.stringify(args));
    assert.equal(t.state.posted.length, 0);
  }
});
test("a non-limit non-zero exit says the agent's run failed", () => {
  const body = releaseBody(["--exit-code", "1", "--launcher-code", "1"]);
  assert.equal(reasonLine(body), "Reason: the agent's run failed.");
  assert.equal(parseReleaseComment(body).outcome, "failed");
});
test("exit 3 with a named limit says a limit stopped it; exit 3 with none does not", () => {
  const limited = releaseBody(["--exit-code", "3", "--launcher-code", "3", "--usage", "u"], {
    readFile: usageOf("turns"),
  });
  assert.equal(reasonLine(limited), "Reason: a turns limit stopped the run.");
  assert.equal(parseReleaseComment(limited).outcome, "stopped:turns");
  const unnamed = releaseBody(["--exit-code", "3", "--launcher-code", "3", "--usage", "u"], {
    readFile: usageOf(null),
  });
  assert.equal(reasonLine(unnamed), "Reason: the agent's run failed.");
  assert.equal(parseReleaseComment(unnamed).outcome, "failed");
});
test("a code the Stage changed after the Launcher gets a reason only from the Launcher's own code", () => {
  // The code is a check's verdict (1) and the Launcher is unknown: no reason is made up.
  assert.equal(reasonLine(releaseBody(["--exit-code", "1"])), undefined);
  // The Launcher never ran: said so, whatever the verdict.
  assert.equal(
    reasonLine(releaseBody(["--exit-code", "1", "--launcher-code", "none"])),
    "Reason: the Stage ended before the Launcher reported an exit code.",
  );
  // A usage file means the agent ran: a missing code is not "no code, so it never ran".
  assert.equal(
    reasonLine(
      releaseBody(["--exit-code", "1", "--launcher-code", "none", "--usage", "u"], {
        readFile: usageOf(null),
      }),
    ),
    undefined,
  );
});
test("a done release is the sentence and the link, with no reason", () => {
  const body = releaseBody(["--exit-code", "0", "--launcher-code", "0"]);
  assert.deepEqual(body.split("\n").slice(2), [
    "Run: https://github.com/o/r/actions/runs/4242/attempts/2",
  ]);
});
test("QA's release gets the link and no reason", () => {
  const t = tracker();
  const res = run(
    runStageRelease,
    ["--issue", "7", "--claim", "q", "--attempt", "1", "--stage", "qa", "--outcome", "failed"],
    t,
    { env: RUN_ENV },
  );
  assert.equal(res.code, 0);
  const lines = t.state.posted[0].body.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[2], "Run: https://github.com/o/r/actions/runs/4242/attempts/2");
});
test("a security release says nothing of findings, counts or severity", () => {
  for (const args of [
    ["--exit-code", "1", "--launcher-code", "none"],
    ["--exit-code", "1", "--launcher-code", "1"],
    ["--exit-code", "3", "--launcher-code", "3", "--usage", "u"],
    ["--exit-code", "0", "--launcher-code", "0"],
  ]) {
    const t = tracker();
    const res = run(
      runStageRelease,
      [...RELEASE_ARGS.slice(0, 6), "--stage", "security", ...args],
      t,
      {
        env: RUN_ENV,
        readFile: usageOf("tokens"),
      },
    );
    assert.equal(res.code, 0);
    const body = t.state.posted[0].body;
    assert.doesNotMatch(body, /finding|severity|vulnerab|advisor|critical|\bhigh\b|\bcount/i);
  }
});

test("the Actions run link is built from the runner's environment alone", () => {
  assert.equal(runUrlOf(RUN_ENV), "https://github.com/o/r/actions/runs/4242/attempts/2");
  assert.equal(
    runUrlOf({ ...RUN_ENV, GITHUB_SERVER_URL: "https://ghe.example.com/" }),
    "https://ghe.example.com/o/r/actions/runs/4242/attempts/2",
  );
  for (const hostile of [
    { GITHUB_SERVER_URL: "https://evil.example/x?y=" },
    { GITHUB_SERVER_URL: "http://github.com" },
    { GITHUB_SERVER_URL: "https://github.com\n[click](https://evil.example)" },
    { GITHUB_REPOSITORY: "o/r\n![x](y)" },
    { GITHUB_REPOSITORY: "o/r/../../x" },
    { GITHUB_RUN_ID: "1 --> <!-- factory:release" },
    { GITHUB_RUN_ID: "" },
    { GITHUB_RUN_ATTEMPT: "x" },
    { GITHUB_RUN_ATTEMPT: undefined },
  ]) {
    assert.equal(runUrlOf({ ...RUN_ENV, ...hostile }), null, JSON.stringify(hostile));
  }
});
test("a hostile input cannot change the link a Workflow release carries", () => {
  const body = releaseBody(
    [
      "--exit-code",
      "1",
      "--launcher-code",
      "1",
      // Flags a Caller never passes, and an input-looking environment, change nothing.
      "--run-url",
      "https://evil.example/x",
      "--run-id",
      "orc-evil",
      "--link",
      "https://evil.example/y",
    ],
    {
      env: {
        ...RUN_ENV,
        ISSUE: "https://evil.example/z",
        CLAIM: "evil",
        INPUT_RUN_URL: "https://evil.example",
      },
    },
  );
  assert.deepEqual(body.split("\n").slice(2), [
    "Reason: the agent's run failed.",
    "Run: https://github.com/o/r/actions/runs/4242/attempts/2",
  ]);
  // A hostile runner variable leaves the comment with no link, not a changed one.
  const none = releaseBody(["--exit-code", "1", "--launcher-code", "none"], {
    env: { ...RUN_ENV, GITHUB_SERVER_URL: "https://evil.example/x?" },
  });
  assert.ok(!none.includes("evil") && !none.includes("Run:"));
});
test("an Orchestrate release names its run id, and only a plain one", () => {
  const env = { GITHUB_REPOSITORY: "o/r" };
  const body = releaseBody(
    ["--exit-code", "1", "--launcher-code", "none", "--run-id", "orc-n7a1"],
    { env },
  );
  assert.deepEqual(body.split("\n").slice(2), [
    "Reason: the Stage ended before the Launcher reported an exit code.",
    "Run: orc-n7a1",
  ]);
  for (const bad of [
    "n7a1",
    "orc-a b",
    "orc-x\nRun: https://evil.example",
    "https://evil.example",
  ]) {
    const plain = releaseBody(["--exit-code", "1", "--launcher-code", "none", "--run-id", bad], {
      env,
    });
    assert.ok(!plain.includes("Run:"), bad);
  }
});
test("a Caller that passes today's flags only keeps today's reasonless comment", () => {
  const body = releaseBody(["--exit-code", "1"], { env: { GITHUB_REPOSITORY: "o/r" } });
  assert.equal(
    body,
    renderReleaseComment({
      claim: "n7a1",
      stage: "review",
      attempt: 1,
      outcome: "failed",
      tokens: "unknown",
    }),
  );
});

test("docs/factory/limits.md lists exactly the reasons release.mjs prints, with its own sentences", () => {
  const doc = readFileSync(new URL("../docs/factory/limits.md", import.meta.url), "utf8");
  const section = doc.slice(doc.indexOf("**The reason**"), doc.indexOf("The reason always agrees"));
  const rows = [...section.matchAll(/^\| `([a-z-]+)`\s*\| ([^|]+?)\s*\|/gm)].map((m) => [
    m[1],
    m[2],
  ]);
  assert.deepEqual(Object.fromEntries(rows), REASONS);
});

// #689: a refusal is the only thing that writes tokens=0; the marker is the unchanged v=1 shape.
for (const c of CASES.refusedRelease) {
  test(`stage-release with a refusal writes outcome=failed tokens=0: ${c.name}`, () => {
    const t = tracker();
    const r = run(runStageRelease, c.args, t);
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.equal(t.state.posted[0].body, c.comment);
    assert.match(
      c.comment.split("\n")[0],
      /^<!-- factory:release v=1 claim=\S+ stage=[a-z]+ attempt=1 outcome=failed tokens=0 -->$/,
    );
  });
}
for (const c of CASES.notRefused) {
  test(`stage-release without a refusal stays tokens=unknown: ${c.name}`, () => {
    const t = tracker();
    const r = run(runStageRelease, c.args, t);
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.equal(t.state.posted[0].body, c.comment);
    assert.doesNotMatch(t.state.posted[0].body, /Refused:/);
  });
}

test("the review-respond Stage has limits of its own, and a release comment of its own that reads back", () => {
  const configured = JSON.stringify({
    limits: { review_respond: { turns: 9, minutes: 8, tokens: 7 } },
  });
  assert.deepEqual(stageLimits({ configText: configured, stage: "review_respond" }).limits, {
    turns: 9,
    minutes: 8,
    tokens: 7,
  });
  assert.deepEqual(stageLimits({ configText: null, stage: "review_respond" }).limits, {
    turns: 80,
    minutes: 120,
    tokens: 2000000,
  });
  assert.match(
    stageLimits({
      configText: JSON.stringify({ limits: { review_respond: { turns: 0 } } }),
      stage: "review_respond",
    }).error,
    /limits\.review_respond\.turns/,
  );
  const comment = renderReleaseComment({
    claim: "abc",
    stage: "review-respond",
    attempt: 2,
    outcome: "error",
    tokens: 12,
  });
  assert.match(comment, /stage=review-respond attempt=2 outcome=error tokens=12/);
  assert.deepEqual(parseReleaseComment(comment), {
    claim: "abc",
    stage: "review-respond",
    attempt: 2,
    outcome: "error",
    tokens: 12,
  });
});

test("the review_respond default minutes outlast the Caller's longest run, with the Claim's grace", () => {
  const timeouts = (file) =>
    [
      ...readFileSync(`${REPO_ROOT}/.github/workflows/${file}`, "utf8").matchAll(
        /timeout-minutes: (\d+)/g,
      ),
    ].map((m) => Number(m[1]));
  const worst = [
    ...timeouts("factory-review-respond.yml"),
    ...timeouts("agent-review-response-reusable.yml"),
  ].reduce((a, b) => a + b, 0);
  const { limits } = stageLimits({ configText: null, stage: "review_respond" });
  assert.ok(limits.minutes + CLAIM_GRACE_MINUTES >= worst, `${limits.minutes} + grace < ${worst}`);
});

test("stage-limits ties limits.review_respond to the Caller's flags and the reusable's regex, and refuses invalid limits", () => {
  const configured = JSON.stringify({
    limits: { review_respond: { turns: 9, minutes: 8, tokens: 7 } },
  });
  const ok = run(
    runStageLimits,
    ["--stage", "review_respond", "--harness", "claude-code"],
    tracker({ config: configured }),
  );
  assert.equal(ok.code, 0, ok.err.join("\n"));
  const outputValue = (prefix) =>
    ok.outputs.find((l) => l.startsWith(prefix))?.slice(prefix.length);
  const callerFlags = `--max-turns ${outputValue("turns=")} --max-tokens ${outputValue("tokens=")}`;
  assert.equal(callerFlags, "--max-turns 9 --max-tokens 7");

  const reusable = readFileSync(
    `${REPO_ROOT}/.github/workflows/agent-review-response-reusable.yml`,
    "utf8",
  );
  const match = reusable.match(/flags_re='([^']+)'/);
  assert.ok(match, "expected flags_re in agent-review-response-reusable.yml");
  assert.match(callerFlags, new RegExp(match[1]));
  assert.doesNotMatch(callerFlags, /--scan-minutes/);

  const bad = run(
    runStageLimits,
    ["--stage", "review_respond", "--harness", "claude-code"],
    tracker({ config: JSON.stringify({ limits: { review_respond: { turns: 0 } } }) }),
  );
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.outputs, []);
  assert.match(bad.err.join("\n"), /limits\.review_respond\.turns/);
});

// the Token split is a second marker line; the `factory:release` line above it is untouched.
const USAGE_LINE =
  /^<!-- factory:usage v=1 input=\d+(?: cache_write=\d+ cache_read=\d+)? output=\d+ model=\S+ credential=(?:api-key|subscription) -->$/;
for (const c of CASES.usageRelease) {
  test(`stage-release writes the usage line: ${c.name}`, () => {
    const t = tracker();
    const r = run(runStageRelease, c.args, t, { readFile: () => Buffer.from(c.usage) });
    assert.equal(r.code, 0, r.err.join("\n"));
    const body = t.state.posted[0].body;
    assert.equal(body, c.comment);
    const [marker, line] = body.split("\n");
    assert.match(marker, MARKER_LINE);
    assert.match(line, USAGE_LINE);
    // The marker line is what the same run wrote before the usage line existed.
    const { usage, ...before } = parseReleaseComment(body);
    assert.equal(marker, renderReleaseComment({ ...before, tokens: before.tokens }).split("\n")[0]);
    assert.deepEqual(parseReleaseComment(body), parseReleaseComment(marker));
  });
}
for (const c of CASES.noUsageLine) {
  test(`stage-release writes no usage line: ${c.name}`, () => {
    const t = tracker();
    const r = run(runStageRelease, c.args, t, {
      readFile: () => (c.usage === null ? null : Buffer.from(c.usage)),
    });
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.equal(t.state.posted[0].body, c.comment);
    assert.doesNotMatch(t.state.posted[0].body, /factory:usage/);
  });
}

test("stage-release carries each model's split on line 2 and keeps the raw release total", () => {
  const t = tracker();
  const models = [
    { model: "m1", split: { input: 4, output: 6 } },
    { model: "m2", split: { input: 8, output: 2 } },
  ];
  const r = run(runStageRelease, [...RELEASE_ARGS, "--exit-code", "0", "--usage", "u.json"], t, {
    readFile: () =>
      Buffer.from(JSON.stringify({ tokens: 20, stopped: null, credential: "api-key", models })),
  });
  assert.equal(r.code, 0, r.err.join("\n"));
  const body = t.state.posted[0].body;
  const [marker, usage] = body.split("\n");
  assert.match(usage, /^<!-- factory:usage v=2 /);
  assert.deepEqual(parseReleaseComment(body), parseReleaseComment(marker));
  assert.equal(parseReleaseComment(marker).tokens, 20);
  assert.deepEqual(parseReleaseUsage(body, 20), {
    credential: "api-key",
    models: [
      { model: "m1", split: { input: 4, cacheWrite: 0, cacheRead: 0, output: 6 } },
      { model: "m2", split: { input: 8, cacheWrite: 0, cacheRead: 0, output: 2 } },
    ],
    split: { input: 12, cacheWrite: 0, cacheRead: 0, output: 8 },
    reliable: true,
  });
  assert.equal(parseReleaseUsage(body, 21).reliable, false);
  assert.equal(parseReleaseUsage(body.replace('"m2"', '"m1"'), 20), null);
});

test("the release keeps its raw token total when the split would exceed the comment limit", () => {
  const models = Array.from({ length: 1000 }, (_, index) => ({
    model: `model-${"x".repeat(65)}-${index}`,
    split: { input: 1, output: 1 },
  }));
  const body = renderReleaseComment({
    claim: "a",
    stage: "build",
    attempt: 1,
    outcome: "done",
    tokens: 2000,
    usage: { models, credential: "api-key" },
  });
  assert.equal(parseReleaseComment(body).tokens, 2000);
  assert.doesNotMatch(body, /factory:usage/);
});

test("the usage line reads back as the split, model and credential kind, with a reliability flag", () => {
  const usage = {
    split: { input: 3, cache_write: 7, cache_read: 11, output: 5 },
    model: "m-1",
    credential: "api-key",
  };
  const body = renderReleaseComment({
    claim: "a",
    stage: "build",
    attempt: 1,
    outcome: "done",
    tokens: 26,
    usage,
  });
  assert.deepEqual(parseReleaseUsage(body, 26), {
    split: { input: 3, cacheWrite: 7, cacheRead: 11, output: 5 },
    model: "m-1",
    credential: "api-key",
    reliable: true,
  });
  assert.equal(parseReleaseUsage(body, 27).reliable, false, "kinds that do not add up");
  assert.equal(parseReleaseUsage(body, "unknown").reliable, false, "no total to check");
  const openai = renderReleaseComment({
    claim: "a",
    stage: "build",
    attempt: 1,
    outcome: "done",
    tokens: 10,
    usage: { split: { input: 4, output: 6 }, model: "gpt-5.5", credential: "api-key" },
  });
  assert.deepEqual(parseReleaseUsage(openai, 10).split, {
    input: 4,
    cacheWrite: 0,
    cacheRead: 0,
    output: 6,
  });
});

test("only line 2 of a comment is a usage line, and a plain one", () => {
  const line = "<!-- factory:usage v=1 input=1 output=1 model=m credential=api-key -->";
  const marker = "<!-- factory:release v=1 claim=a stage=build attempt=1 outcome=done tokens=2 -->";
  assert.ok(parseReleaseUsage(`${marker}\n${line}\nsentence`, 2));
  assert.equal(parseReleaseUsage(`${marker}\nsentence\n${line}`, 2), null, "not on line 2");
  assert.equal(parseReleaseUsage(`${marker}\n${line.replace("v=1", "v=2")}`, 2), null);
  assert.equal(
    parseReleaseUsage(`${marker}\n${line.replace("credential=api-key", "credential=sk-ant-x")}`, 2),
    null,
  );
  assert.equal(parseReleaseUsage(`${marker}\n${line} trailing`, 2), null);
  assert.equal(parseReleaseUsage(`${marker}\nFactory release: build stage.`, 2), null);
  assert.equal(parseReleaseUsage(null, 2), null);
});

test("a usage file's split must add up to its total, or the file is no usage", () => {
  const file = {
    tokens: 4,
    stopped: null,
    split: { input: 1, output: 3 },
    model: "m",
    credential: "api-key",
  };
  assert.deepEqual(parseUsage(JSON.stringify(file)), file);
  for (const bad of [
    { ...file, tokens: 5 },
    { ...file, credential: "sk-secret" },
    { ...file, model: "has space" },
    { ...file, split: { input: 1, output: 3, cache_read: 0 } },
    { ...file, split: { input: 1, output: -3 } },
    { ...file, extra: 1 },
  ]) {
    assert.equal(parseUsage(JSON.stringify(bad)), null, JSON.stringify(bad));
  }
});

test("stage-release --refused reporting-eligibility writes tokens=0 and failed, whatever the exit code and usage say (#1172)", () => {
  const usage = JSON.stringify({ tokens: 2000000, stopped: "tokens" });
  for (const [exitCode, launcherCode] of [
    ["1", "20"],
    ["0", "20"],
    ["3", "3"],
  ]) {
    const t = tracker();
    const r = run(
      runStageRelease,
      ["--issue", "7", "--claim", "n7a1", "--attempt", "1", "--stage", "security"].concat([
        "--exit-code",
        exitCode,
        "--launcher-code",
        launcherCode,
        "--usage",
        "u.json",
        "--refused",
        "reporting-eligibility",
      ]),
      t,
      { readFile: () => Buffer.from(usage) },
    );
    assert.equal(r.code, 0, exitCode);
    const posted = parseReleaseComment(t.state.posted[0].body);
    assert.deepEqual(
      [posted.refused, posted.tokens, posted.outcome],
      ["reporting-eligibility", 0, "failed"],
      exitCode,
    );
  }
});
