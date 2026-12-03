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
  parseUsage,
  renderReleaseComment,
} from "../cli/src/factory/claims/release.mjs";
import { checkFactoryHarness, PROXY_FRONTED } from "../cli/src/factory/limits/harness.mjs";
import { limitFlags, stageLimits, taskSizeOf } from "../cli/src/factory/limits/limits.mjs";
import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { renderDecisionRequest } from "../cli/src/factory/decision/request.mjs";
import { REPO_ROOT } from "../cli/src/factory/bundle.mjs";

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
  for (const stage of ["review", "qa", "security"]) {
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
