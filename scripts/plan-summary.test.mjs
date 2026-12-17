// The current issue summary: it leads with the next action, outcome,
// scope, risk, recovery and verification, folds the plan and earlier revisions,
// and keeps one line of progress through merge. Pure rendering over the shared
// evaluator's answer (cli/src/plan/evaluate.mjs), so each case runs a plan text
// through `evaluatePlanResult` first, as the normal path does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { evaluatePlanResult } from "../cli/src/stage/plan.mjs";
import {
  historyOf,
  initialProgress,
  parseProgress,
  PROGRESS_STATES,
  renderQuestionsSummary,
  renderSummary,
  revisionOf,
  STAGES,
  withProgress,
} from "../cli/src/plan/summary.mjs";

const header = (extra = {}) =>
  JSON.stringify(
    {
      plan_version: 1,
      risk: "medium",
      risk_reason: "Touches the publisher.",
      allowed_paths: ["cli/src/plan/**", "docs/**"],
      size: "m",
      qa: "none",
      test_plan: [{ criterion: "It works", check: "unit", how: "Run it." }],
      ...extra,
    },
    null,
    2,
  );
const plan = (
  extra,
  prose = "Report why implementation paused.\n\n## Diagnosis\n\nLong analysis.",
) => `## Agent plan\n\n\`\`\`agent-kit-plan\n${header(extra)}\n\`\`\`\n\n${prose}\n`;

const summaryOf = (text, n = 2, extra = {}) => {
  const evaluation = evaluatePlanResult(Buffer.from(text));
  const prose = evaluation.header ? text.replace(/```agent-kit-plan[\s\S]*?```\n*/, "") : text;
  return renderSummary({ n, evaluation, prose, ...extra });
};

describe("the lead", () => {
  it("shows eligibility, next action, outcome, scope, risk, recovery and verification before any fold", () => {
    const text = summaryOf(plan());
    const lead = text.slice(0, text.indexOf("<details>"));
    assert.match(lead, /^\*\*Plan 2 · Eligible\*\*/);
    for (const label of [
      "Next action",
      "Outcome",
      "Scope",
      "Risk tier",
      "Recovery",
      "Verification",
    ]) {
      assert.ok(lead.includes(`**${label}**`), label);
    }
    assert.match(lead, /\*\*Next action\*\* — Apply `agent:implement`/);
    assert.match(lead, /\*\*Scope\*\* — `cli\/src\/plan\/\*\*`, `docs\/\*\*`\./);
    assert.match(lead, /\*\*Risk tier\*\* — Medium\. Touches the publisher\./);
    assert.match(lead, /\*\*Outcome\*\* — Report why implementation paused\./);
    assert.ok(!lead.includes("Long analysis"), "the diagnosis is folded");
  });

  it("takes a Recovery or Outcome line the planner wrote", () => {
    const text = summaryOf(
      plan(
        {},
        "Intro.\n\n**Outcome** — The CLI reports why it paused.\n\nRecovery: A revert restores future runs.",
      ),
    );
    assert.match(text, /\*\*Outcome\*\* — The CLI reports why it paused\./);
    assert.match(text, /\*\*Recovery\*\* — A revert restores future runs\./);
  });

  it("reads a labelled line only as a whole line outside code, and caps it", () => {
    const prose = `Recovery-time objectives vary.\n\n\`\`\`\nRecovery: in a fence\n\`\`\`\n\nOutcome: ${"x".repeat(500)}`;
    const text = summaryOf(plan({}, prose));
    assert.match(text, /\*\*Recovery\*\* — Not stated by the planner/);
    const outcome = /\*\*Outcome\*\* — (.*)  /.exec(text)[1];
    assert.ok(outcome.length <= 301, outcome.length);
  });

  it("says recovery is unstated rather than inventing one", () => {
    assert.match(summaryOf(plan()), /\*\*Recovery\*\* — Not stated by the planner/);
  });

  it("names a high risk and its merge rule", () => {
    assert.match(summaryOf(plan({ risk: "high" })), /High\..*Human merge approval required\./);
  });

  it("folds the header, the plan and the earlier revisions", () => {
    const text = summaryOf(plan(), 3, {
      history: ["- Plan 2 · Approval required", "- Plan 1 · Eligible"],
      headerBlock: "```agent-kit-plan\n{}\n```",
    });
    assert.match(text, /<summary>Plan header<\/summary>/);
    assert.match(text, /<summary>Plan, diagnosis and alternatives<\/summary>/);
    assert.match(
      text,
      /<summary>Earlier revisions<\/summary>\n\n- Plan 2 · Approval required\n- Plan 1 · Eligible/,
    );
  });
});

describe("the next action follows the evaluator's outcome", () => {
  const cases = [
    ["eligible", plan(), /Apply `agent:implement`/, /^\*\*Plan 2 · Eligible/],
    [
      "approval_required",
      plan({ allowed_paths: [".github/workflows/x.yml"] }),
      /Review `\.github\/workflows\/x\.yml` and reply `\/agent approve 2`/,
      /Approval required/,
    ],
    [
      "clarification_required",
      plan({
        questions: [
          { question: "Which one?", options: ["a", "b"], recommendation: "a", evidence: "e" },
        ],
      }),
      /Answer the open questions/,
      /Questions open/,
    ],
    [
      "split_required",
      plan({
        split: [
          { title: "One", summary: "s", allowed_paths: ["docs/**"], blocked_by: [] },
          { title: "Two", summary: "s", allowed_paths: ["docs/**"], blocked_by: ["One"] },
        ],
      }),
      /Review the proposed split/,
      /Split required/,
    ],
    [
      "ineligible",
      "## Agent plan\n\nNo header.\n",
      /Revise the issue or plan, then apply `agent:plan` again/,
      /Not eligible/,
    ],
  ];
  for (const [outcome, text, action, label] of cases) {
    it(outcome, () => {
      assert.equal(evaluatePlanResult(Buffer.from(text)).outcome, outcome);
      const out = summaryOf(text);
      assert.match(out, action);
      assert.match(out, label);
    });
  }

  it("shows each proposed split and question among the decisions", () => {
    const out = summaryOf(
      plan({
        split: [
          { title: "One", summary: "s", allowed_paths: ["docs/**"], blocked_by: [] },
          { title: "Two", summary: "s", allowed_paths: ["docs/**"], blocked_by: ["One"] },
        ],
      }),
    );
    assert.match(out, /- Proposed sub-issue: One\n- Proposed sub-issue: Two/);
  });
});

describe("history", () => {
  it("keeps one line per earlier revision, newest first, from the summary it replaces", () => {
    const first = summaryOf(plan({ risk: "low" }), 1);
    const second = summaryOf(plan({ allowed_paths: [".github/workflows/x.yml"] }), 2, {
      history: historyOf(first),
    });
    const third = summaryOf(plan(), 3, { history: historyOf(second) });
    assert.equal(revisionOf(third), 3);
    assert.deepEqual(
      historyOf(third).map((l) => l.slice(0, 40)),
      [
        "- Plan 3 · Eligible · risk Medium. Touch",
        "- Plan 2 · Approval required · risk Medi",
        "- Plan 1 · Eligible · risk Low. Touches ",
      ],
    );
  });

  it("counts a revision whose number sits in a bare Factory title", () => {
    assert.equal(revisionOf("<!-- agent-kit-plan v=1 plan=3 claim=c -->**Plan 3**\n"), 3);
  });

  it("is empty for a body that is no summary", () => {
    assert.deepEqual(historyOf("## Agent plan\n\nold"), []);
    assert.equal(revisionOf("nothing"), 0);
  });
});

describe("progress", () => {
  it("starts with the plan done and the approval stage set by the outcome", () => {
    assert.equal(parseProgress(summaryOf(plan())).approval.state, "not needed");
    assert.equal(
      parseProgress(summaryOf(plan({ allowed_paths: [".github/workflows/x.yml"] }))).approval.state,
      "waiting",
    );
    assert.equal(parseProgress(summaryOf(plan())).plan.state, "done");
  });

  it("sets one stage with a link and leaves the rest of the comment as it was", () => {
    const body = summaryOf(plan());
    const url = "https://github.com/o/r/pull/12";
    const next = withProgress(body, "implementation", "done", url);
    assert.deepEqual(parseProgress(next).implementation, { state: "done", url });
    assert.equal(
      next.replace(/<!-- agent-kit-progress -->[\s\S]*?<!-- \/agent-kit-progress -->/, ""),
      body.replace(/<!-- agent-kit-progress -->[\s\S]*?<!-- \/agent-kit-progress -->/, ""),
    );
    const merged = withProgress(withProgress(next, "review", "done"), "merge", "done", url);
    assert.equal(parseProgress(merged).merge.state, "done");
    assert.equal(parseProgress(merged).implementation.url, url);
  });

  it("refuses a stage, a state or a link outside the closed sets", () => {
    const body = summaryOf(plan());
    assert.throws(() => withProgress(body, "deploy", "done"), /not a stage/);
    assert.throws(() => withProgress(body, "merge", "yes"), /not a state/);
    assert.throws(
      () => withProgress(body, "merge", "done", "http://github.com/o/r/pull/1"),
      /https:\/\/github\.com/,
    );
    assert.throws(
      () => withProgress(body, "merge", "done", "https://evil.example/x"),
      /https:\/\/github\.com/,
    );
  });

  it("returns null for a body with no progress line", () => {
    assert.equal(withProgress("hello", "merge", "done"), null);
    assert.equal(parseProgress("hello"), null);
  });

  it("round-trips the initial progress of every outcome", () => {
    for (const outcome of ["eligible", "approval_required", "split_required", "ineligible"]) {
      const body = renderSummary({ n: 1, evaluation: { outcome }, prose: "p" });
      assert.deepEqual(parseProgress(body), initialProgress(outcome));
    }
  });
});

describe("questions", () => {
  it("leads with the answer to give and blocks the use of an older plan", () => {
    const out = renderQuestionsSummary({ questions: "1. Which one?" });
    assert.match(out, /^\*\*Plan questions · Answers needed\*\*/);
    assert.match(out, /no earlier plan can be used/);
    assert.ok(out.endsWith("1. Which one?"));
  });
});

describe("the Factory guide's progress vocabulary", () => {
  const guide = readFileSync(new URL("../docs/factory/plan.md", import.meta.url), "utf8");

  it("names every stage and state the summary tracks", () => {
    for (const stage of STAGES) {
      assert.ok(guide.includes(stage[0].toUpperCase() + stage.slice(1)), stage);
    }
    for (const state of PROGRESS_STATES) assert.ok(guide.includes(`\`${state}\``), state);
  });
});
