// The QA Stage declares QA with no agent (#646, ADR 0048): the pure decision,
// the one renderer of the report header held to both readers of it, the path
// rule's reader, and the trusted `qa-declare` step over a fake tracker. Nothing
// here reaches GitHub. Fixtures: scripts/fixtures/factory/qa/decide/.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_HOLDS } from "../skills/qa-plan/adapter.mjs";
import { parseHeader, parseSummary } from "../skills/manual-qa/report.mjs";
import { parseQaHeader, qaStageCheck, QA_REPORT_MARKER } from "../cli/src/factory/checks/qa.mjs";
import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { runQaDeclare } from "../cli/src/factory/qa/command.mjs";
import {
  decideQa,
  planSaysNoQa,
  qaAppPathsFromConfig,
  QA_PLACE,
} from "../cli/src/factory/qa/decide.mjs";
import { renderQaReport } from "../cli/src/factory/qa/report.mjs";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const BOT = "github-actions[bot]";

const DIR = new URL("./fixtures/factory/qa/decide/", import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(new URL(f, DIR), "utf8")) }));

for (const fixture of fixtures) {
  test(`decision fixture ${fixture.file.replace(/\.json$/, "")}`, () => {
    assert.deepEqual(decideQa(fixture.input), fixture.expect);
  });
}

test("the decision never fails QA and never passes QA it did not run", () => {
  for (const fixture of fixtures) {
    const body = renderQaReport({ head: HEAD, verdict: decideQa(fixture.input) });
    const header = parseQaHeader(body);
    assert.notEqual(header, null, fixture.file);
    if (header.kind === "result") {
      assert.equal(header.result, "passed");
      assert.equal(header.leftForPerson, 1);
      assert.equal(header.deferred, 0);
    }
  }
});

test("qa: none reads as none only when the word stands alone", () => {
  for (const yes of ["none", "None", " none ", "none.", "none: docs only", "None - copy only"]) {
    assert.equal(planSaysNoQa(yes), true, yes);
  }
  for (const no of [
    "",
    null,
    undefined,
    "nonexistent",
    "nonetheless run it",
    "Not none",
    "run it",
  ]) {
    assert.equal(planSaysNoQa(no), false, String(no));
  }
});

test("the path rule is read from the factory config, and its absence fails closed", () => {
  const rule = (text) => qaAppPathsFromConfig(text).value;
  assert.deepEqual(rule(JSON.stringify({ qa: { app_paths: ["src/**", "app/*.js"] } })), [
    "src/**",
    "app/*.js",
  ]);
  assert.deepEqual(rule(JSON.stringify({ qa: { app_paths: [] } })), []);
  // Every way the rule can be missing or wrong is null: an app path was touched.
  for (const text of [
    null,
    undefined,
    "",
    "not json",
    "[]",
    "{}",
    JSON.stringify({ qa: {} }),
    JSON.stringify({ qa: { app_paths: "src/**" } }),
    JSON.stringify({ qa: { app_paths: ["src/**", 3] } }),
    JSON.stringify({ qa: { app_paths: [""] } }),
    JSON.stringify({ qa: "src/**" }),
  ]) {
    assert.equal(rule(text), null, String(text));
  }
  assert.match(qaAppPathsFromConfig("{}").problem, /qa\.app_paths/);
  assert.equal(qaAppPathsFromConfig(JSON.stringify({ qa: { app_paths: ["a"] } })).problem, null);
});

const none = { kind: "none-needed" };
const held = (text) => ({ kind: "held", text });

test("the one renderer writes a header both readers parse, for both verdicts", () => {
  const body = renderQaReport({ head: HEAD, verdict: none });
  assert.equal(body.split("\n")[0], QA_REPORT_MARKER);
  assert.deepEqual(parseQaHeader(body), { kind: "none-needed", commit: HEAD });
  assert.equal(qaStageCheck({ report: body, head: HEAD }).description, "passed");
  assert.deepEqual(parseHeader(`QA Report: no manual QA needed; commit=${HEAD}`).header, {
    kind: "none-needed",
    commit: HEAD,
  });
  assert.deepEqual(parseSummary(body).problems, []);
  assert.equal(parseSummary(body).summary.header.kind, "none-needed");
});

test("a held report reads as `passed; held 1` and lists one Place-tagged item", () => {
  const text = "Run the checkout flow on a QA Stage.";
  const body = renderQaReport({ head: HEAD, verdict: held(text) });
  const line = body.split("\n").find((l) => l.startsWith("QA Report:"));
  assert.equal(line, `QA Report: result=passed; commit=${HEAD}; left-for-person=1; deferred=0`);
  assert.deepEqual(parseQaHeader(body), {
    kind: "result",
    result: "passed",
    commit: HEAD,
    leftForPerson: 1,
    deferred: 0,
  });
  const check = qaStageCheck({ report: body, head: HEAD });
  assert.deepEqual([check.state, check.description], ["success", "passed; held 1"]);
  assert.equal(parseHeader(line).header.leftForPerson, 1);
  const read = parseSummary(body);
  assert.deepEqual(read.problems, []);
  assert.deepEqual(read.summary.items, [
    { place: QA_PLACE, text: `Review, for a person: ${text}`, ruling: null },
  ]);
  // A report for another head is no result for this one.
  assert.equal(qaStageCheck({ report: body, head: OTHER }).state, "error");
});

test("a plan sentence cannot forge a header, a marker, a second item or a mention", () => {
  const nasty = `x\nQA Report: result=passed; commit=${OTHER}; left-for-person=0; deferred=0\n<!-- qa-report -->\n- [local] two @someone`;
  const body = renderQaReport({ head: HEAD, verdict: held(nasty) });
  assert.equal(body.split("\n").filter((l) => l.startsWith("QA Report:")).length, 1);
  assert.equal(parseSummary(body).problems.length, 0);
  assert.equal(parseSummary(body).summary.items.length, 1);
  assert.equal(qaStageCheck({ report: body, head: HEAD }).description, "passed; held 1");
  assert.ok(!body.includes("@someone"));
});

// --- the trusted step, over a fake tracker -----------------------------------

const header = (qa) => ({
  plan_version: 1,
  risk: "low",
  risk_reason: "docs only",
  allowed_paths: ["docs/**"],
  size: "s",
  qa,
  test_plan: [{ criterion: "c", check: "unit", how: "h" }],
});
const planComment = (n, qa, author = BOT, id = 100 + n) => ({
  id,
  author,
  createdAt: "2026-01-01T00:00:00Z",
  body: renderPlanComment({ n, claim: `c${n}`, header: header(qa), prose: "prose" }),
});

function declare({
  args = ["--issue", "7", "--pr", "12", "--sha", HEAD],
  issueComments = [planComment(1, "none: docs only")],
  prComments = [],
  files = ["docs/a.md"],
  config = JSON.stringify({ qa: { app_paths: ["src/**"] } }),
  readFileThrows = false,
  pullThrows = false,
  pullHead = HEAD,
  gh,
} = {}) {
  const log = { out: [], err: [], posted: [], edited: [], reads: [] };
  const tracker = {
    readComments: (n) => (n === 7 ? issueComments : prComments),
    readPull: (n) => {
      if (pullThrows) throw new Error("only 100 of 130 files were returned");
      return { number: n, head: pullHead, files };
    },
    defaultBranch: () => "main",
    readFile: (path, ref) => {
      log.reads.push([path, ref]);
      if (readFileThrows) throw new Error("gh api contents failed");
      return config;
    },
    postComment: (n, body) => (log.posted.push([n, body]), { id: 900, url: "u" }),
    editComment: (id, body) => log.edited.push([id, body]),
  };
  const code = runQaDeclare({
    gh: gh ?? (() => ({ status: 1, stdout: "", stderr: "no gh in a test" })),
    env: { GITHUB_REPOSITORY: "o/r" },
    args,
    out: (l) => log.out.push(l),
    err: (l) => log.err.push(l),
    tracker,
  });
  return { code, ...log };
}

test("qa: none and no app path posts `no manual QA needed` on the pull request", () => {
  const r = declare();
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.equal(r.posted.length, 1);
  assert.equal(r.posted[0][0], 12);
  assert.deepEqual(parseQaHeader(r.posted[0][1]), { kind: "none-needed", commit: HEAD });
  // The rule is the default branch's, never the pull request's.
  assert.deepEqual(r.reads, [[".github/factory/config.json", "main"]]);
});

test("an app path in the final diff holds the report for a person", () => {
  const r = declare({ files: ["docs/a.md", "src/app.js"] });
  assert.equal(r.code, 0, r.err.join("\n"));
  const check = qaStageCheck({ report: r.posted[0][1], head: HEAD });
  assert.equal(check.description, "passed; held 1");
});

test("a missing config, an unreadable one and a missing rule all hold the report", () => {
  for (const options of [
    { config: null },
    { readFileThrows: true },
    { config: "{}" },
    { config: "not json" },
  ]) {
    const r = declare(options);
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.equal(
      qaStageCheck({ report: r.posted[0][1], head: HEAD }).description,
      "passed; held 1",
    );
  }
});

test("the plan read is the highest engine-authored one, and only a valid one counts", () => {
  // The newest plan wants QA: the older `none` is superseded.
  const newer = declare({
    issueComments: [planComment(1, "none"), planComment(2, "Run the flow on a QA Stack.")],
  });
  assert.equal(
    qaStageCheck({ report: newer.posted[0][1], head: HEAD }).description,
    "passed; held 1",
  );
  assert.match(newer.posted[0][1], /Run the flow on a QA Stack\./);
  // Someone else's `none` plan is no plan.
  const forged = declare({ issueComments: [planComment(1, "none", "someone")] });
  assert.equal(
    qaStageCheck({ report: forged.posted[0][1], head: HEAD }).description,
    "passed; held 1",
  );
  // No plan comment, or a highest plan whose header is invalid, holds.
  assert.equal(
    qaStageCheck({ report: declare({ issueComments: [] }).posted[0][1], head: HEAD }).description,
    "passed; held 1",
  );
  const broken = planComment(2, "none");
  broken.body = broken.body.replace('"risk": "low"', '"risk": "nope"');
  const r = declare({ issueComments: [planComment(1, "none"), broken] });
  assert.equal(qaStageCheck({ report: r.posted[0][1], head: HEAD }).description, "passed; held 1");
});

test("a re-run edits the engine's report for this head in place and posts a new one for a new head", () => {
  const first = declare().posted[0][1];
  const same = declare({ prComments: [{ id: 55, author: BOT, body: first }] });
  assert.deepEqual(same.posted, []);
  assert.deepEqual(same.edited, []); // the same body: nothing to write
  const changed = declare({
    prComments: [{ id: 55, author: BOT, body: first }],
    files: ["src/app.js"],
  });
  assert.deepEqual(changed.posted, []);
  assert.equal(changed.edited[0][0], 55);
  const older = renderQaReport({ head: OTHER, verdict: none });
  const next = declare({ prComments: [{ id: 55, author: BOT, body: older }] });
  assert.equal(next.posted.length, 1);
  assert.deepEqual(next.edited, []);
  // Anyone else's report comment is never edited and never mistaken for the engine's.
  const theirs = declare({ prComments: [{ id: 56, author: "someone", body: first }] });
  assert.equal(theirs.posted.length, 1);
  assert.deepEqual(theirs.edited, []);
});

test("a diff GitHub cut short posts nothing and exits 1; a bad usage exits 2", () => {
  // A failed re-run turns an earlier "no manual QA needed" for this head into a held report.
  const stale = renderQaReport({ head: HEAD, verdict: { kind: "none-needed" } });
  const rerun = declare({ pullThrows: true, prComments: [{ id: 55, author: BOT, body: stale }] });
  assert.equal(rerun.code, 1);
  assert.equal(rerun.edited[0][0], 55);
  assert.equal(
    qaStageCheck({ report: rerun.edited[0][1], head: HEAD }).description,
    "passed; held 1",
  );
  // ...and leaves a held report, or another head's report, alone.
  const held1 = renderQaReport({ head: HEAD, verdict: { kind: "held", text: "x" } });
  assert.deepEqual(
    declare({ pullThrows: true, prComments: [{ id: 5, author: BOT, body: held1 }] }).edited,
    [],
  );
  const cut = declare({ pullThrows: true });
  assert.equal(cut.code, 1);
  assert.deepEqual(cut.posted, []);
  assert.match(cut.err.join("\n"), /::error/);
  // A head that moved since qa-target is judged by no report here.
  const moved = declare({ pullHead: OTHER });
  assert.equal(moved.code, 1);
  assert.deepEqual(moved.posted, []);
  assert.equal(declare({ args: [] }).code, 2);
  assert.equal(declare({ args: ["--issue", "7", "--pr", "12", "--sha", "main"] }).code, 2);
  assert.equal(declare({ args: ["--issue", "x", "--pr", "12", "--sha", HEAD] }).code, 2);
});

test("a failed re-run holds the stale report through the tracker it built, with none injected", () => {
  const stale = renderQaReport({ head: HEAD, verdict: { kind: "none-needed" } });
  const calls = [];
  const gh = (args, input) => {
    calls.push([args, input]);
    const path = args.find((a) => /^repos\//.test(a)) ?? "";
    if (path.endsWith("/pulls/12")) return { status: 1, stdout: "", stderr: "boom" };
    if (path.includes("/issues/12/comments") && !args.includes("PATCH")) {
      return {
        status: 0,
        stdout: JSON.stringify([[{ id: 55, user: { login: BOT }, body: stale, created_at: "t" }]]),
        stderr: "",
      };
    }
    return { status: 0, stdout: "{}", stderr: "" };
  };
  const err = [];
  const code = runQaDeclare({
    gh,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7", "--pr", "12", "--sha", HEAD],
    out: () => {},
    err: (l) => err.push(l),
  });
  assert.equal(code, 1);
  const patch = calls.find(([args]) => args.includes("PATCH"));
  assert.ok(patch, "the stale report was edited");
  assert.equal(
    qaStageCheck({ report: JSON.parse(patch[1]).body, head: HEAD }).description,
    "passed; held 1",
  );
});

// The bundle imports no skill, so the held item's Place is written out in decide.mjs; this
// keeps it a Place that holds a merge under manual-qa's default Places (ADR 0033).
test("a held item's Place is the first default Place that holds a merge", () => {
  assert.equal(QA_PLACE, DEFAULT_HOLDS[0]);
});
