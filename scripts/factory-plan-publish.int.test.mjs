// The plan Stage's trusted step (#502), driven through its public input over a
// fake `gh`: a valid Stage result becomes the numbered plan comment (the Risk
// tier the higher of the planner's and the base branch's rules, a raise
// recorded), a new plan supersedes the old comment, and a result that is
// missing or malformed leaves one failure note and no plan. It also runs the
// committed bundle as a process, with only `node` and a fake `gh` on PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { parsePlanComment, renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import {
  publishFactoryPlan,
  RISK_RULES_PATH,
  RESULT_BYTES_CAP,
} from "../cli/src/factory/plan/publish.mjs";
import { REPO_ROOT } from "../cli/src/factory/bundle.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";

const BLUEPRINT = readFileSync(join(REPO_ROOT, "examples/factory/risk-rules.json"), "utf8");
const BOT = "github-actions[bot]";
const HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "The page exists", check: "manual", how: "Open it." }],
};
const resultOf = (header = HEADER, prose = "## Agent plan\n\nWrite the page.") =>
  Buffer.from(
    `${prose.split("\n")[0]}\n\n\`\`\`agent-kit-plan\n${JSON.stringify(header)}\n\`\`\`\n\n${prose.split("\n").slice(1).join("\n")}\n`,
  );

/** A fake GitHub: an issue, its comments and the base branch's files; records every write. */
function fakeGithub({
  body = "## Acceptance criteria\n- [ ] The page exists\n",
  labels = [],
  comments = [],
  rules = BLUEPRINT,
  issueFields = {},
  events = labels.map((name) => ({
    event: "labeled",
    label: { name },
    created_at: "2026-12-01T00:00:00Z",
  })),
} = {}) {
  const state = { comments: [...comments], writes: [], nextId: 1000 };
  const gh = (args, input) => {
    const joined = args.join(" ");
    const write = args.includes("POST") || args.includes("PATCH");
    if (write) {
      const parsed = JSON.parse(input);
      state.writes.push({
        method: args.includes("PATCH") ? "PATCH" : "POST",
        path: args.find((a) => a.startsWith("repos/")),
        body: parsed.body,
      });
      if (args.includes("POST")) {
        const id = state.nextId++;
        state.comments.push({ id, user: { login: BOT }, body: parsed.body });
        return {
          status: 0,
          stdout: JSON.stringify({
            id,
            html_url: `https://github.com/o/r/issues/7#issuecomment-${id}`,
          }),
          stderr: "",
        };
      }
      const id = Number(
        args
          .find((a) => a.startsWith("repos/"))
          .split("/")
          .at(-1),
      );
      state.comments.find((c) => c.id === id).body = parsed.body;
      return { status: 0, stdout: "{}", stderr: "" };
    }
    if (joined.includes("/contents/")) {
      assert.ok(joined.includes(RISK_RULES_PATH), joined);
      assert.ok(joined.includes("ref=main"), "the rules are read from the base branch");
      if (rules === "unreadable") return { status: 1, stdout: "", stderr: "HTTP 500 server error" };
      return rules === null
        ? { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
        : { status: 0, stdout: rules, stderr: "" };
    }
    if (joined.endsWith("--jq .default_branch")) return { status: 0, stdout: "main\n", stderr: "" };
    if (joined.includes("/comments"))
      return { status: 0, stdout: JSON.stringify([state.comments]), stderr: "" };
    if (joined.includes("/issues/7/events"))
      return { status: 0, stdout: JSON.stringify([events]), stderr: "" };
    if (joined.includes("/issues/7"))
      return {
        status: 0,
        stdout: JSON.stringify({ body, labels: labels.map((name) => ({ name })), ...issueFields }),
        stderr: "",
      };
    return { status: 1, stdout: "", stderr: `unexpected gh ${joined}` };
  };
  return { gh, state };
}

const run = (github, over = {}) =>
  publishFactoryPlan({
    tracker: createGithubTracker({ gh: github.gh, repo: "o/r" }),
    issue: 7,
    claim: "c7",
    attempt: 1,
    result: resultOf(),
    log: () => {},
    ...over,
  });
const posted = (github) => github.state.writes.filter((w) => w.method === "POST");

test("a valid result is posted as plan 1, with the header as a fenced block", () => {
  const github = fakeGithub();
  assert.deepEqual(run(github), { outcome: "published", n: 1 });
  const [write] = posted(github);
  assert.equal(write.path, "repos/o/r/issues/7/comments");
  const plan = parsePlanComment(write.body);
  assert.equal(plan.n, 1);
  assert.equal(plan.claim, "c7");
  assert.equal(plan.data.risk, "low");
  assert.equal("risk_raised_by" in plan.data, false);
  assert.match(write.body, /^<!-- agent-kit-plan v=1 plan=1 claim=c7 -->\*\*Plan 1 · Eligible\*\*/);
  assert.match(write.body, /\*\*Next action\*\* — Apply `agent:implement`/);
  assert.match(write.body, /Write the page\.\n\n<\/details>$/);
});

test("the comment's lead is the shared evaluator's answer, whatever the risk rules raise", () => {
  const github = fakeGithub();
  run(github, { result: resultOf({ ...HEADER, allowed_paths: [".github/workflows/ci.yml"] }) });
  const body = posted(github)[0].body;
  assert.match(body, /\*\*Plan 1 · Approval required\*\*/);
  assert.match(body, /\*\*Risk tier\*\* — High\./);
});

test("the next plan folds the first into its earlier revisions and marks it superseded", () => {
  const github = fakeGithub();
  run(github);
  run(github, { claim: "c8" });
  const [, second] = posted(github);
  assert.match(second.body, /<summary>Earlier revisions<\/summary>\n\n- Plan 1 · Eligible/);
  assert.match(github.state.comments[0].body, /\[Superseded by plan 2\]/);
  assert.ok(!github.state.comments[0].body.includes("**Next action**"));
});

test("the Risk tier is the higher of the planner's and the base branch's rules, and the raise is recorded", () => {
  const github = fakeGithub();
  run(github, { result: resultOf({ ...HEADER, allowed_paths: [".github/workflows/ci.yml"] }) });
  const plan = parsePlanComment(posted(github)[0].body);
  assert.equal(plan.data.risk, "high");
  assert.deepEqual(plan.data.risk_raised_by, ["workflows"]);
});

test("a planner that says high stays high with nothing raised", () => {
  const github = fakeGithub();
  run(github, { result: resultOf({ ...HEADER, risk: "high" }) });
  const plan = parsePlanComment(posted(github)[0].body);
  assert.equal(plan.data.risk, "high");
  assert.equal("risk_raised_by" in plan.data, false);
});

test("an issue label can raise the tier through a label rule", () => {
  const github = fakeGithub({ labels: ["security"] });
  run(github);
  assert.deepEqual(parsePlanComment(posted(github)[0].body).data.risk_raised_by, [
    "security-label",
  ]);
});

test("a missing risk rules file makes the plan high", () => {
  const github = fakeGithub({ rules: null });
  run(github);
  const plan = parsePlanComment(posted(github)[0].body);
  assert.equal(plan.data.risk, "high");
  assert.deepEqual(plan.data.risk_raised_by, ["risk-rules-missing"]);
});

test("an unreadable risk rules file makes the plan high", () => {
  for (const rules of ["unreadable", "{not json", "[]"]) {
    const github = fakeGithub({ rules });
    run(github);
    const plan = parsePlanComment(posted(github)[0].body);
    assert.equal(plan.data.risk, "high", rules);
    assert.deepEqual(plan.data.risk_raised_by, ["risk-rules-unreadable"], rules);
  }
});

test("a new plan is plan n+1, and the previous comment's first line becomes a link", () => {
  const old = renderPlanComment({
    n: 1,
    claim: "c0",
    header: HEADER,
    prose: "## Agent plan\n\nOld.",
  });
  const github = fakeGithub({
    comments: [
      { id: 5, user: { login: BOT }, body: old },
      { id: 6, user: { login: "mallory" }, body: old.replace("plan=1", "plan=9") },
    ],
  });
  assert.deepEqual(run(github, { attempt: 2, claim: "c8" }), { outcome: "published", n: 2 });
  const [write] = posted(github);
  assert.equal(parsePlanComment(write.body).n, 2);
  const patch = github.state.writes.find((w) => w.method === "PATCH");
  assert.equal(patch.path, "repos/o/r/issues/comments/5");
  assert.equal(
    patch.body.split("\n")[0],
    "<!-- agent-kit-plan v=1 plan=1 claim=c0 superseded_by=2 -->[Superseded by plan 2](https://github.com/o/r/issues/7#issuecomment-1000)",
  );
});

test("a malformed header is one failure note and no plan", () => {
  const github = fakeGithub();
  const out = run(github, { result: resultOf({ ...HEADER, size: "xl", extra: 1 }) });
  assert.equal(out.outcome, "failed");
  assert.equal(posted(github).length, 1);
  const note = posted(github)[0].body;
  assert.match(note, /^<!-- factory:plan-failed v=1 claim=c7 -->/);
  assert.doesNotMatch(note, /agent-kit-plan plan=/);
  assert.match(note, /unknown key/);
});

test("no result, a result with no header block, and a result that is too big each fail the Attempt", () => {
  for (const result of [
    null,
    Buffer.from("## Agent plan\n\nProse only.\n"),
    Buffer.alloc(RESULT_BYTES_CAP + 1, "a"),
    Buffer.from([0xff, 0xfe]),
  ]) {
    const github = fakeGithub();
    assert.equal(run(github, { result }).outcome, "failed");
    assert.equal(posted(github).length, 1);
    assert.match(posted(github)[0].body, /^<!-- factory:plan-failed v=1 claim=c7 -->/);
  }
});

test("a criterion with no test plan entry fails the Attempt, naming it", () => {
  const github = fakeGithub({
    body: "## Acceptance criteria\n- [ ] The page exists\n- [ ] It links back\n",
  });
  const out = run(github);
  assert.equal(out.outcome, "failed");
  assert.match(out.reasons.join("\n"), /It links back/);
});

test("free text is published defused: no ping, no marker, capped", () => {
  const github = fakeGithub();
  run(github, {
    result: resultOf(
      { ...HEADER, risk_reason: `Ping @octocat <!-- factory:claim --> ${"x".repeat(900)}` },
      "## Agent plan\n\nAlso @team.",
    ),
  });
  const body = posted(github)[0].body;
  assert.doesNotMatch(body, /@o|@t/);
  assert.equal(body.replace(/<!-- \/?agent-kit-progress -->/g, "").match(/<!--/g).length, 1);
  assert.ok(parsePlanComment(body).data.risk_reason.length <= 500);
});

test("a claim that is not a plain value is refused before any write", () => {
  const github = fakeGithub();
  assert.throws(() => run(github, { claim: "c7 --> <b>" }), /plain value/);
  assert.equal(github.state.writes.length, 0);
});

// The committed bundle, run as a process by `node` alone, over a fake `gh` on PATH.
test("the bundle runs by node alone and posts the plan through gh", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-plan-publish-"));
  const log = join(dir, "calls.jsonl");
  const resultFile = join(dir, "plan.md");
  writeFileSync(resultFile, resultOf());
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + "\\n");
const joined = args.join(" ");
if (joined.includes("/contents/")) { process.stdout.write(${JSON.stringify(BLUEPRINT)}); }
else if (joined.endsWith("--jq .default_branch")) { process.stdout.write("main\\n"); }
else if (joined.includes("--paginate")) { process.stdout.write("[[]]"); }
else if (args.includes("POST")) { process.stdout.write(JSON.stringify({ id: 1, html_url: "https://github.com/o/r/issues/7#issuecomment-1" })); }
else { process.stdout.write(JSON.stringify({ body: "## Acceptance criteria\\n- [ ] The page exists\\n", labels: [] })); }
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const r = spawnSync(
    process.execPath,
    [
      join(REPO_ROOT, ".github/agent-factory/sweep.mjs"),
      "plan-publish",
      "--issue",
      "7",
      "--claim",
      "c7",
      "--attempt",
      "1",
      "--result",
      resultFile,
    ],
    {
      encoding: "utf8",
      env: { PATH: `${dir}:${dirname(process.execPath)}`, GITHUB_REPOSITORY: "o/r" },
    },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Plan 1 published/);
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const post = calls.find((c) => c.args.includes("POST"));
  assert.equal(parsePlanComment(JSON.parse(post.input).body).n, 1);
});

test("the bundle with no result file records one failed Attempt and exits 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-plan-publish-"));
  const log = join(dir, "calls.jsonl");
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + "\\n");
process.stdout.write(args.includes("POST") ? JSON.stringify({ id: 1, html_url: "https://github.com/o/r/issues/7#issuecomment-1" }) : JSON.stringify({ body: "", labels: [] }));
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const r = spawnSync(
    process.execPath,
    [
      join(REPO_ROOT, ".github/agent-factory/sweep.mjs"),
      "plan-publish",
      "--issue",
      "7",
      "--claim",
      "c7",
      "--attempt",
      "1",
      "--result",
      join(dir, "missing.md"),
    ],
    {
      encoding: "utf8",
      env: { PATH: `${dir}:${dirname(process.execPath)}`, GITHUB_REPOSITORY: "o/r" },
    },
  );
  assert.equal(r.status, 1);
  const posts = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((c) => c.args.includes("POST"));
  assert.equal(posts.length, 1);
  assert.match(JSON.parse(posts[0].input).body, /^<!-- factory:plan-failed v=1 claim=c7 -->/);
});

test("the command refuses a missing repository and a bad option before any write", async () => {
  const { runPlanPublish } = await import("../cli/src/factory/plan/command.mjs");
  const run = (env, args) => {
    const lines = [];
    const gh = () => {
      throw new Error("no gh call is expected");
    };
    const code = runPlanPublish({
      gh,
      env,
      args,
      readResult: () => null,
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
    });
    return { code, lines };
  };
  assert.equal(run({}, ["--issue", "7", "--claim", "c", "--attempt", "1"]).code, 2);
  const bad = run({ GITHUB_REPOSITORY: "o/r" }, ["--issue", "x", "--claim", "c", "--attempt", "1"]);
  assert.equal(bad.code, 2);
  assert.match(bad.lines.join("\n"), /usage: plan-publish/);
  assert.equal(run({ GITHUB_REPOSITORY: "o/r" }, ["--issue", "7", "--attempt", "1"]).code, 2);
});

test("a very long plan is published cut to fit one comment", () => {
  const github = fakeGithub();
  const out = run(github, { result: resultOf(HEADER, `## Agent plan\n\n${"x\n".repeat(30_000)}`) });
  assert.equal(out.outcome, "published");
  assert.ok(posted(github)[0].body.length <= 65_536);
});

const SPEC_PLAN = {
  ...HEADER,
  test_plan: [],
  split: [
    {
      title: "One",
      summary: "First.\n\n## Acceptance criteria\n\n- [ ] It works",
      allowed_paths: ["a/**"],
      blocked_by: [],
    },
    {
      title: "Two",
      summary: "Second.\n\n## Acceptance criteria\n\n- [ ] It works",
      allowed_paths: ["b/**"],
      blocked_by: ["One"],
    },
  ],
};
const specIssue = (over = {}) => ({
  labels: ["factory:spec"],
  body: "A long spec with no checklist.",
  issueFields: { sub_issues_summary: { total: 0 }, parent_issue_url: null, ...over },
});

test("a marked issue with no sub-issues and no parent is a Spec plan: it needs a split, and no test plan for the spec's criteria", () => {
  const github = fakeGithub(specIssue({}));
  assert.deepEqual(run(github, { result: resultOf(SPEC_PLAN) }), { outcome: "published", n: 1 });

  const bad = fakeGithub(specIssue({}));
  const failed = run(bad, { result: resultOf(HEADER) });
  assert.equal(failed.outcome, "failed");
  assert.ok(
    failed.reasons.some((r) => r.includes("a Spec plan must split")),
    failed.reasons.join(),
  );

  const ticked = fakeGithub({
    ...specIssue({}),
    body: "## Acceptance criteria\n- [ ] The spec itself\n",
  });
  assert.equal(run(ticked, { result: resultOf(SPEC_PLAN) }).outcome, "published");
});

test("a marked issue that has sub-issues or a parent is no Spec plan", () => {
  for (const over of [
    { sub_issues_summary: { total: 3 } },
    { parent_issue_url: "https://api.github.com/repos/o/r/issues/1" },
  ]) {
    const github = fakeGithub({
      ...specIssue(over),
      body: "## Acceptance criteria\n- [ ] The page exists\n",
    });
    assert.equal(run(github).outcome, "published", JSON.stringify(over));
  }
});

test("a task labelled as a spec after it had a state is no Spec plan, as the sweep leaves it running", () => {
  const github = fakeGithub({
    ...specIssue({}),
    labels: ["factory:spec", "factory:planning"],
    body: "## Acceptance criteria\n- [ ] The page exists\n",
    events: [
      { event: "labeled", label: { name: "factory:queued" }, created_at: "2026-12-01T00:00:00Z" },
      { event: "labeled", label: { name: "factory:spec" }, created_at: "2026-12-02T00:00:00Z" },
      { event: "labeled", label: { name: "factory:planning" }, created_at: "2026-12-02T01:00:00Z" },
    ],
  });
  assert.equal(run(github).outcome, "published", "it is planned and checked as a task");
});

test("the engine's own re-add of factory:spec after a revert leaves a Spec plan a Spec plan", () => {
  const event = (name, at, actor, kind = "labeled") => ({
    event: kind,
    label: { name },
    created_at: at,
    actor: { login: actor },
  });
  const github = fakeGithub({
    ...specIssue({}),
    labels: ["factory:spec", "factory:planning"],
    events: [
      event("factory:spec", "2026-12-02T00:00:00Z", "alice"),
      event("factory:planning", "2026-12-02T01:00:00Z", "github-actions[bot]"),
      event("factory:spec", "2026-12-02T02:00:00Z", "bob", "unlabeled"),
      event("factory:spec", "2026-12-02T03:00:00Z", "github-actions[bot]"),
    ],
  });
  const failed = run(github, { result: resultOf(HEADER) });
  assert.equal(failed.outcome, "failed");
  assert.ok(failed.reasons.some((r) => r.includes("a Spec plan must split")));
});

test("an issue opened with a state and factory:spec in the same second is no Spec plan", () => {
  const at = "2026-12-02T00:00:00Z";
  const github = fakeGithub({
    ...specIssue({}),
    labels: ["factory:spec", "factory:queued"],
    body: "## Acceptance criteria\n- [ ] The page exists\n",
    events: [
      { event: "labeled", label: { name: "factory:spec" }, created_at: at },
      { event: "labeled", label: { name: "factory:queued" }, created_at: at },
    ],
  });
  assert.equal(run(github).outcome, "published");
});

test("publish reads the last 100 label events, as the sweep and the briefs do", () => {
  const noise = Array.from({ length: 100 }, (_, i) => ({
    event: i % 2 ? "unlabeled" : "labeled",
    label: { name: "bug" },
    created_at: `2026-12-03T00:${String(i % 60).padStart(2, "0")}:00Z`,
  }));
  const github = fakeGithub({
    ...specIssue({}),
    body: "## Acceptance criteria\n- [ ] The page exists\n",
    events: [
      { event: "labeled", label: { name: "factory:spec" }, created_at: "2026-12-01T00:00:00Z" },
      ...noise,
    ],
  });
  // The add fell out of the window: a task, as the sweep and the brief see it.
  assert.equal(run(github).outcome, "published");
});

test("a marked issue whose label events were not read fails the Attempt instead of passing as a task", () => {
  const github = fakeGithub({ ...specIssue({}), events: [] });
  const failed = run(github, { result: resultOf(SPEC_PLAN) });
  assert.equal(failed.outcome, "failed");
  assert.ok(failed.reasons.some((r) => r.includes("could not be read")));
});

test("a marked issue whose sub-issues were not read fails the Attempt instead of passing as a task", () => {
  const github = fakeGithub({
    labels: ["factory:spec"],
    issueFields: { parent_issue_url: null },
  });
  const failed = run(github);
  assert.equal(failed.outcome, "failed");
  assert.ok(failed.reasons.some((r) => r.includes("could not be read")));
});
