// The Verified plan comment (#502): `plan=<n>`, the header as a fenced
// `agent-kit-plan` block, then the prose; a new plan supersedes the previous
// comment by its first line; only the highest `n` of the engine's own comments
// is read; free text cannot ping, pose as a marker or break out of the fence.
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkPlanHeader } from "../cli/src/factory/checks/plan-header.mjs";
import {
  latestPlan,
  nextPlanNumber,
  parsePlanComment,
  planFailureFor,
  renderPlanComment,
  renderPlanFailure,
  supersededBody,
} from "../cli/src/factory/plan/comment.mjs";

const BOT = "github-actions[bot]";
const isEngine = (login) => login === BOT;
const header = {
  plan_version: 1,
  risk: "medium",
  risk_reason: "Touches a manifest.",
  allowed_paths: ["cli/package.json"],
  size: "m",
  qa: "none",
  test_plan: [{ criterion: "It works", check: "unit", how: "Run it." }],
  risk_raised_by: ["dependencies"],
};
const body = (n = 1, claim = "c1", prose = "## Agent plan\n\nDo it.") =>
  renderPlanComment({ n, claim, header, prose });

test("a plan comment is the marker with plan=n, the fenced header, then the prose", () => {
  const text = body(2, "c9");
  const lines = text.split("\n");
  assert.equal(lines[0], "<!-- agent-kit-plan v=1 plan=2 claim=c9 -->**Plan 2**");
  assert.equal(lines[1], "```agent-kit-plan");
  assert.ok(lines.indexOf("```", 2) > 2);
  assert.ok(text.endsWith("## Agent plan\n\nDo it."));
  const parsed = parsePlanComment(text);
  assert.equal(parsed.n, 2);
  assert.equal(parsed.claim, "c9");
  assert.deepEqual(parsed.data, header);
  assert.equal(checkPlanHeader(parsed.data, { trusted: true }).ok, true);
  assert.equal(checkPlanHeader(parsed.data).ok, false, "a planner may not write risk_raised_by");
});

test("a body with another marker, or none, is no plan comment", () => {
  assert.equal(parsePlanComment("<!-- agent-kit-plan -->\n## Agent plan"), null);
  assert.equal(parsePlanComment("hello"), null);
  assert.equal(parsePlanComment("text <!-- agent-kit-plan plan=1 claim=c -->"), null);
  assert.equal(parsePlanComment("<!-- agent-kit-plan plan=0 claim=c -->"), null);
});

test("free text cannot ping, pose as a marker or open a second header block", () => {
  const text = body(
    1,
    "c1",
    [
      "## Agent plan",
      "Ping @octocat and <!-- factory:claim v=1 engine=workflow -->",
      "```agent-kit-plan",
      '{"plan_version": 1}',
      "```",
    ].join("\n"),
  );
  assert.doesNotMatch(text, /@o/);
  assert.equal(text.match(/<!--/g).length, 1, "only the plan marker is an HTML comment");
  assert.equal(text.match(/^```agent-kit-plan/gm).length, 1);
  assert.deepEqual(parsePlanComment(text).data, header);
});

test("a backtick or angle bracket in the header cannot close its fence", () => {
  const nasty = { ...header, risk_reason: "a ``` b </div> <!-- x -->" };
  const text = renderPlanComment({ n: 1, claim: "c1", header: nasty, prose: "p" });
  const parsed = parsePlanComment(text);
  assert.equal(parsed.blockError, undefined);
  assert.equal(parsed.data.risk_reason, "a ``` b </div> <!-- x -->");
  assert.equal(text.match(/^```/gm).length, 2);
});

test("only the highest plan number the engine wrote is read, and anyone else's comment is no plan", () => {
  const comments = [
    { id: 1, author: BOT, body: body(1, "c1") },
    { id: 2, author: "mallory", body: body(9, "evil") },
    { id: 3, author: BOT, body: body(3, "c3") },
    { id: 4, author: BOT, body: body(2, "c2") },
    { id: 5, author: BOT, body: "chatter" },
  ];
  const plan = latestPlan(comments, isEngine);
  assert.equal(plan.n, 3);
  assert.equal(plan.claim, "c3");
  assert.equal(plan.commentId, 3);
  assert.equal(nextPlanNumber(comments, isEngine), 4);
  assert.equal(nextPlanNumber([], isEngine), 1);
  assert.equal(latestPlan([], isEngine), null);
});

test("a new plan marks the previous comment superseded in its first line, with a link", () => {
  const old = body(1, "c1");
  const url = "https://github.com/o/r/issues/7#issuecomment-99";
  const next = supersededBody(old, 2, url);
  assert.equal(
    next.split("\n")[0],
    `<!-- agent-kit-plan v=1 plan=1 claim=c1 superseded_by=2 -->[Superseded by plan 2](${url})`,
  );
  const parsed = parsePlanComment(next);
  assert.equal(parsed.n, 1);
  assert.equal(parsed.supersededBy, 2);
  assert.equal(parsed.data.superseded_by, 2);
  assert.equal(checkPlanHeader(parsed.data, { trusted: true }).ok, true);
  assert.ok(next.endsWith("## Agent plan\n\nDo it."), "the prose is kept");
  assert.equal(supersededBody(next, 3, url), null, "a superseded plan is not superseded twice");
  assert.equal(supersededBody("not a plan", 2, url), null);
  assert.throws(() => supersededBody(old, 2, "javascript:alert(1)"), /not a comment url/);
});

test("a superseded plan is still the highest if nothing newer exists", () => {
  const comments = [
    {
      id: 1,
      author: BOT,
      body: supersededBody(body(1, "c1"), 2, "https://github.com/o/r/issues/1#issuecomment-2"),
    },
  ];
  assert.equal(latestPlan(comments, isEngine).n, 1);
});

test("the failure note names its Claim, holds only defused text and is read back", () => {
  const note = renderPlanFailure({
    claim: "c4",
    attempt: 2,
    reasons: [
      "unknown key `@octocat` <!-- x -->",
      ...Array.from({ length: 20 }, (_, i) => `r${i}`),
    ],
  });
  assert.doesNotMatch(note, /@o/);
  assert.equal(note.match(/<!--/g).length, 1);
  assert.equal(note.split("\n").filter((l) => l.startsWith("- ")).length, 10);
  const comments = [{ id: 8, author: BOT, body: note }];
  assert.deepEqual(planFailureFor(comments, isEngine, "c4"), { commentId: 8 });
  assert.equal(planFailureFor(comments, isEngine, "c5"), null);
  assert.equal(planFailureFor([{ ...comments[0], author: "mallory" }], isEngine, "c4"), null);
});

const evaluation = {
  outcome: "approval_required",
  replan: false,
  sensitivePaths: [".github/workflows/x.yml"],
};

test("with the evaluator's answer, the comment leads with the summary and folds the header and prose", () => {
  const text = renderPlanComment({
    n: 2,
    claim: "c9",
    header: { ...header, allowed_paths: [".github/workflows/x.yml"] },
    prose: "## Agent plan\n\nDo it.",
    evaluation,
    runUrl: "https://github.com/o/r/actions/runs/1",
  });
  const lines = text.split("\n");
  assert.equal(
    lines[0],
    "<!-- agent-kit-plan v=1 plan=2 claim=c9 -->**Plan 2 · Approval required**  ",
  );
  assert.match(
    lines[1],
    /^\*\*Next action\*\* — Review `\.github\/workflows\/x\.yml` and reply `\/agent approve 2`/,
  );
  assert.ok(
    text.indexOf("**Verification**") < text.indexOf("```agent-kit-plan"),
    "the lead comes first",
  );
  assert.match(text, /\[Plan run\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/1\)/);
  const parsed = parsePlanComment(text);
  assert.equal(parsed.n, 2);
  assert.equal(parsed.data.allowed_paths[0], ".github/workflows/x.yml");
  assert.equal(checkPlanHeader(parsed.data, { trusted: true }).ok, true);
});

test("a new plan folds the one it replaces into its earlier revisions", () => {
  const one = renderPlanComment({
    n: 1,
    claim: "c1",
    header,
    prose: "## Agent plan\n\nA.",
    evaluation: { outcome: "eligible" },
  });
  const two = renderPlanComment({
    n: 2,
    claim: "c2",
    header,
    prose: "## Agent plan\n\nB.",
    evaluation,
    previousBody: one,
  });
  assert.match(two, /<summary>Earlier revisions<\/summary>\n\n- Plan 1 · Eligible · risk Medium/);
});

test("a superseded summary drops its lead and keeps the header and prose", () => {
  const one = renderPlanComment({
    n: 1,
    claim: "c1",
    header,
    prose: "## Agent plan\n\nA.",
    evaluation: { outcome: "eligible" },
  });
  const marked = supersededBody(one, 2, "https://github.com/o/r/issues/1#issuecomment-2");
  assert.ok(
    marked.startsWith(
      "<!-- agent-kit-plan v=1 plan=1 claim=c1 superseded_by=2 -->[Superseded by plan 2]",
    ),
  );
  assert.ok(!marked.includes("**Next action**"), "the old next action is gone");
  assert.match(marked, /"superseded_by": 2/);
  assert.match(marked, /\n\nA\./);
  assert.equal(parsePlanComment(marked).supersededBy, 2);
});
