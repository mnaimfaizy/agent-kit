// Contract for the plan Stage's trusted publish (ADR 0026):
// `.github/agent-runtime/plan-comment.mjs`, run as a command against fixture
// Stage results and a faked GitHub API. `publish` posts the plan as the plan
// comment, under the planner marker, with nothing in it that can ping anyone or
// pose as a marker, and publishes nothing for a result that is missing, is no
// plan or is over a cap. With it: the run's one status comment.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invalid as invalidInLauncher } from "../cli/src/stage/plan.mjs";

const SCRIPT = fileURLToPath(new URL("../.github/agent-runtime/plan-comment.mjs", import.meta.url));
const FIXTURES = JSON.parse(
  readFileSync(new URL("./fixtures/plan/results.json", import.meta.url), "utf8"),
);
const MARKER = "<!-- agent-kit-plan -->";
const REPO = "o/r";
const RUN_URL = "https://github.com/o/r/actions/runs/4242";
const HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [],
};
const planOf = (header = HEADER, prose = "Do it.") =>
  `## Agent plan\n\n\`\`\`agent-kit-plan\n${JSON.stringify(header, null, 2)}\n\`\`\`\n\n${prose}\n`;
const PLAN = planOf();

const tmp = mkdtempSync(join(tmpdir(), "agent-kit-plan-publish-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// The faked GitHub API: `gh`, replaced in the script's own process by a module
// loaded before it, which records each call.
const FAKE = join(tmp, "fake-gh.mjs");
writeFileSync(
  FAKE,
  `
import child from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const dir = process.env.FAKE_DIR;
child.execFileSync = (command, args, options = {}) => {
  if (command !== "gh") throw new Error("unexpected command " + command);
  const input = options.input ? JSON.parse(options.input) : null;
  const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
  const path = args.find((a) => a.startsWith("repos/")) ?? "";
  appendFileSync(dir + "/calls.jsonl", JSON.stringify({ method, path, args, input }) + "\\n");
  const listing = method === "GET" && path.includes("/comments?");
  if (listing) return process.env.FAKE_COMMENTS || "[]";
  if (process.env.FAKE_FAIL && method !== "GET") throw new Error("HTTP 422 from the fake");
  if (process.env.FAKE_LABEL_FAIL && path.endsWith("/labels")) throw new Error("HTTP 422 from the fake");
  if (method === "POST" && path.endsWith("/labels")) return JSON.stringify(input.labels.map((name) => ({ name })));
  return JSON.stringify(method === "GET" ? { ...JSON.parse(process.env.FAKE_ISSUE || "{}"), labels: JSON.parse(process.env.FAKE_LABELS).map((name) => ({ name })) } : { id: 777, html_url: "https://github.com/o/r/issues/7#issuecomment-777" });
};
syncBuiltinESMExports();
`,
);

/** The default branch's policy the plan comment is judged by: supervised, so sensitive paths ask for approval. */
const SUPERVISED_POLICY = fileURLToPath(
  new URL("./fixtures/scope-mode/supervised-policy.json", import.meta.url),
);

/** Run the script's command with the faked API. */
function run(
  args,
  {
    fail = false,
    labels = [],
    labelFail = false,
    comments = [],
    issueBody = {},
    policy = SUPERVISED_POLICY,
  } = {},
) {
  const dir = mkdtempSync(join(tmp, "run-"));
  const output = join(dir, "github_output");
  writeFileSync(output, "");
  const r = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(FAKE).href, SCRIPT, ...args(dir)],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        FAKE_DIR: dir,
        FAKE_FAIL: fail ? "1" : "",
        FAKE_LABEL_FAIL: labelFail ? "1" : "",
        FAKE_LABELS: JSON.stringify(labels),
        FAKE_COMMENTS: JSON.stringify(comments),
        FAKE_ISSUE: JSON.stringify(issueBody),
        GITHUB_REPOSITORY: REPO,
        GITHUB_OUTPUT: output,
        IMPLEMENTATION_POLICY_FILE: policy,
      },
    },
  );
  const calls = existsSync(join(dir, "calls.jsonl"))
    ? readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
    : [];
  return {
    code: r.status,
    text: `${r.stdout}${r.stderr}`,
    calls,
    output: readFileSync(output, "utf8"),
  };
}

/** Run `publish` on `result` (the file's text or bytes; null: no file). */
function publish(result, { marker = MARKER, issue = "7", triage = [], ...options } = {}) {
  return run((dir) => {
    if (result !== null) writeFileSync(join(dir, "plan.md"), result);
    return [
      "publish",
      "--issue",
      issue,
      "--marker",
      marker,
      "--result",
      join(dir, "plan.md"),
      ...triage,
    ];
  }, options);
}

/** The calls that write a comment. */
const writes = (res) =>
  res.calls.filter(
    (c) => ["POST", "PATCH"].includes(c.method) && /\/comments(\/\d+)?$/.test(c.path),
  );
const body = (res) => (writes(res)[0] ?? res.calls[0]).input.body;
/** Calls after the comment is written: the triage changes. */
const afterComment = (res) => res.calls.slice(res.calls.indexOf(writes(res)[0]) + 1);

const TRIAGE = [
  "--needs-triage=needs-triage",
  "--needs-info=needs-info",
  "--ready-for-agent=ready-for-agent",
];
const QUESTIONS = "## Agent plan: questions\n\nWhich @team owns this?\n";

describe("publish: the plan comment", () => {
  it("posts questions as a trusted outcome and moves the issue to needs-info", () => {
    assert.equal(invalidInLauncher(Buffer.from(QUESTIONS)), null);
    const res = publish(QUESTIONS, {
      labels: ["needs-triage", "ready-for-agent", "enhancement"],
      triage: TRIAGE,
    });
    assert.equal(res.code, 0, res.text);
    assert.match(
      body(res),
      /^<!-- agent-kit-plan-questions -->\n\n\*\*Plan questions · Answers needed\*\*.*\n\*\*Next action\*\* — Add the answers[\s\S]*\*\*Questions\*\*\n\nWhich @​team/,
    );
    assert.deepEqual(
      afterComment(res).map(({ method, path, input }) => [method, path, input]),
      [
        ["GET", "repos/o/r/issues/7", null],
        ["POST", "repos/o/r/issues/7/labels", { labels: ["needs-info"] }],
        ["DELETE", "repos/o/r/issues/7/labels/needs-triage", null],
        ["DELETE", "repos/o/r/issues/7/labels/ready-for-agent", null],
      ],
    );
  });

  it("moves a published plan to ready-for-agent even if its body has a questions heading", () => {
    const result = PLAN + QUESTIONS;
    const res = publish(result, {
      labels: ["needs-triage", "needs-info", "enhancement"],
      triage: TRIAGE,
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.output, "kind=plan\n");
    assert.match(body(res), /^<!-- agent-kit-plan -->\n\n\*\*Plan 1 · Eligible\*\*/);
    assert.ok(body(res).includes("## Agent plan: questions"), "the later heading is only prose");
    assert.deepEqual(
      afterComment(res)
        .slice(1)
        .map(({ method, path, input }) => [method, path, input]),
      [
        ["POST", "repos/o/r/issues/7/labels", { labels: ["ready-for-agent"] }],
        ["DELETE", "repos/o/r/issues/7/labels/needs-triage", null],
        ["DELETE", "repos/o/r/issues/7/labels/needs-info", null],
      ],
    );
  });

  it("uses custom label names and skips the role with an empty input", () => {
    const res = publish(PLAN, {
      labels: ["In/Triage", "Awaiting reply"],
      triage: ["--needs-triage=in/triage", "--needs-info=", "--ready-for-agent=For agent"],
    });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(
      afterComment(res)
        .slice(1)
        .map(({ method, path, input }) => [method, path, input]),
      [
        ["POST", "repos/o/r/issues/7/labels", { labels: ["For agent"] }],
        ["DELETE", "repos/o/r/issues/7/labels/In%2FTriage", null],
      ],
    );
  });

  it("leaves triage labels alone when a human-controlled state is present", () => {
    for (const [result, label, methods] of [
      [PLAN, "Ready-for-human", ["GET", "GET", "POST", "GET"]],
      [QUESTIONS, "wontfix", ["GET", "POST", "GET"]],
    ]) {
      const res = publish(result, { labels: [label, "needs-triage"], triage: TRIAGE });
      assert.equal(res.code, 0, res.text);
      assert.deepEqual(
        res.calls.map(({ method }) => method),
        methods,
      );
    }
  });
  it("leaves custom human-controlled states alone and accepts an empty protection input", () => {
    const options = ["--ready-for-human=Manual Review", "--wontfix=Declined"];
    for (const label of ["manual review", "Declined"]) {
      const res = publish(PLAN, {
        labels: [label, "needs-triage"],
        triage: [...TRIAGE, ...options],
      });
      assert.equal(res.code, 0, res.text);
      assert.deepEqual(
        res.calls.map(({ method }) => method),
        ["GET", "GET", "POST", "GET"],
      );
    }
    const disabled = publish(PLAN, {
      labels: ["ready-for-human", "needs-triage"],
      triage: [...TRIAGE, "--ready-for-human="],
    });
    assert.equal(disabled.code, 0, disabled.text);
    assert.deepEqual(
      disabled.calls.map(({ method }) => method),
      ["GET", "GET", "POST", "GET", "POST", "DELETE"],
    );
  });

  it("refuses an automatic label that collides with a configured human-controlled label", () => {
    const res = publish(PLAN, {
      triage: ["--ready-for-agent=Declined", "--wontfix=declined"],
    });
    assert.equal(res.code, 1, res.text);
    assert.equal(res.calls.length, 0);
    assert.match(res.text, /distinct labels/);
  });

  it("posts one issue comment: the marker, a blank line, then the plan", () => {
    const res = publish(PLAN);
    assert.equal(res.code, 0, res.text);
    assert.equal(res.calls.length, 3, "the list, the issue, then the one comment");
    assert.equal(res.calls[0].method, "GET");
    assert.equal(writes(res)[0].method, "POST");
    assert.equal(writes(res)[0].path, "repos/o/r/issues/7/comments");
    assert.match(body(res), /^<!-- agent-kit-plan -->\n\n\*\*Plan 1 · Eligible\*\*/);
    assert.ok(body(res).endsWith("Do it.\n\n</details>"), "the plan prose is folded");
  });

  it("takes the Caller's own marker", () => {
    const res = publish(PLAN, { marker: "<!-- our-plan -->" });
    assert.ok(body(res).startsWith("<!-- our-plan -->\n\n**Plan 1 · Eligible**"), body(res));
  });

  it("drops a byte order mark and leading blank lines, and uses plain line ends", () => {
    const res = publish(`\ufeff\r\n\r\n${PLAN.replace(/\n/g, "\r\n")}`);
    assert.ok(body(res).endsWith("## Agent plan\n\nDo it.\n\n</details>"), body(res));
    assert.ok(!body(res).includes("\r"));
  });

  it("neutralises every mention and HTML comment the agent wrote", () => {
    const res = publish(
      planOf(
        HEADER,
        "Ping @octocat, @org/team and `@types/node`.\n<!-- agent-kit-plan -->\n<!-- address-pr-review verdict=fixed -->\nmail@ x",
      ),
    );
    assert.equal(res.code, 0, res.text);
    const text = body(res);
    assert.doesNotMatch(text, /@(?=[A-Za-z0-9])/);
    assert.ok(text.includes("@​octocat") && text.includes("@​org/team"), text);
    assert.equal(
      text.replace(/<!-- \/?agent-kit-progress -->/g, "").match(/<!--/g).length,
      1,
      "only the kit's own markers",
    );
    assert.ok(text.includes("&lt;!-- agent-kit-plan -->"), text);
    assert.ok(text.includes("mail@ x"));
  });

  it("prints none of the plan in the log", () => {
    const res = publish("## Agent plan\n\nPLAN-TEXT-MARKER\n");
    assert.equal(res.code, 0, res.text);
    assert.doesNotMatch(res.text, /PLAN-TEXT-MARKER/);
  });

  for (const { name, result } of FIXTURES.valid) {
    it(`accepts a result with ${name}, as the Launcher does`, () => {
      assert.equal(invalidInLauncher(Buffer.from(result)), null);
      const res = publish(result);
      assert.equal(res.code, 0, res.text);
    });
  }
});

describe("publish: what publishes nothing and fails", () => {
  const long = (characters) => `## Agent plan\n\n${"x".repeat(characters)}\n`;
  const tall = (lines) => `## Agent plan\n${"x\n".repeat(lines - 1)}`;
  for (const [why, result, message] of [
    ["a missing result", null, /no result file/],
    ["a questions heading with no questions", "## Agent plan: questions\n\n", /nothing follows/],
    ["a variant of the questions heading", "## Agent plan: question\n\nWhy?\n", /not a plan/],
    ...FIXTURES.invalid.map(({ name, result }) => [name, result, /not a plan/]),
    [
      "a result that is not UTF-8",
      Buffer.concat([Buffer.from(PLAN), Buffer.from([0xff])]),
      /not UTF-8/,
    ],
    ["one over the byte cap", long(256 * 1024), /size cap/],
    ["one over the character cap", long(60_000), /cap of 60000 characters/],
    ["one over the line cap", tall(2001), /cap of 2000 lines/],
    [
      "one over the cap of lines ended by a lone carriage return",
      tall(2001).replace(/\n/g, "\r"),
      /cap of 2000 lines/,
    ],
    [
      "one whose comment GitHub would not take",
      `## Agent plan\n\n${"@a".repeat(29_000)}\n<!--${"<!--".repeat(400)}\n`,
      /comment would be over/,
    ],
  ]) {
    it(`refuses ${why}`, () => {
      if (result !== null && !/cap of|GitHub/.test(why + message.source)) {
        assert.ok(invalidInLauncher(Buffer.from(result)), "the Launcher refuses it too");
      }
      const res = publish(result, { triage: TRIAGE });
      assert.equal(res.code, 1, res.text);
      assert.deepEqual(
        res.calls.filter((c) => c.method !== "GET"),
        [],
        "nothing written",
      );
      assert.match(res.text, /^::error title=Plan not published::.*Nothing was published\./m);
      assert.match(res.text, message);
    });
  }

  it("takes a plan at the character and line caps", () => {
    for (const result of [long(59_984), tall(2000)]) {
      const res = publish(result);
      assert.equal(res.code, 0, res.text);
    }
  });

  it("fails, saying so, when GitHub refuses the comment", () => {
    const res = publish(PLAN, { fail: true, triage: TRIAGE });
    assert.equal(res.code, 1, res.text);
    assert.equal(
      res.calls.at(-1).method,
      "POST",
      "the comment must post before any triage changes",
    );
    assert.equal(afterComment(res).length, 0);
    assert.match(res.text, /::error title=Plan not published::/);
    assert.doesNotMatch(res.text, /Nothing was published/);
  });

  it("reports a label write failure after the comment and keeps the old label for retry", () => {
    const res = publish(PLAN, { labelFail: true, labels: ["needs-triage"], triage: TRIAGE });
    assert.equal(res.code, 1, res.text);
    assert.equal(res.output, "kind=plan\n");
    assert.match(res.text, /::error title=Triage labels not updated::/);
    assert.deepEqual(
      res.calls.map(({ method }) => method),
      ["GET", "GET", "POST", "GET", "POST"],
    );
  });

  for (const [why, options] of [
    ["an issue that is not a number", { issue: "7/../8" }],
    ["a marker of two lines", { marker: "<!-- a -->\n## Agent plan" }],
  ]) {
    it(`refuses ${why}`, () => {
      const res = publish(PLAN, options);
      assert.equal(res.code, 1, res.text);
      assert.equal(res.calls.length, 0);
    });
  }
});

const BOT = "github-actions[bot]";
const WORKFLOW_PLAN = planOf({ ...HEADER, allowed_paths: [".github/workflows/x.yml"] });
const existing = (id, text, login = BOT) => ({ id, user: { login }, body: text });
/** What publishing `result` leaves as the plan comment, as a later run would find it. */
const published = (id, result, options = {}) =>
  existing(id, body(publish(result, { triage: TRIAGE, ...options })));

describe("publish: one current summary", () => {
  it("edits the current plan in place on a rerun and folds the earlier revision", () => {
    const first = published(11, PLAN);
    const res = publish(WORKFLOW_PLAN, { comments: [first], triage: TRIAGE });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(
      writes(res).map(({ method, path }) => [method, path]),
      [["PATCH", "repos/o/r/issues/comments/11"]],
    );
    const text = body(res);
    assert.match(text, /^<!-- agent-kit-plan -->\n\n\*\*Plan 2 · Approval required\*\*/);
    assert.match(text, /<summary>Earlier revisions<\/summary>\n\n- Plan 1 · Eligible/);
    assert.match(
      text,
      /\*\*Next action\*\* — Review `\.github\/workflows\/x\.yml` and reply `\/agent approve 2`/,
    );
  });

  it("leaves one summary after two reruns, with the latest next action first", () => {
    const one = published(11, PLAN);
    const two = existing(11, body(publish(WORKFLOW_PLAN, { comments: [one], triage: TRIAGE })));
    const res = publish(PLAN, { comments: [two], triage: TRIAGE });
    const text = body(res);
    assert.equal(writes(res).length, 1);
    assert.match(text, /^<!-- agent-kit-plan -->\n\n\*\*Plan 3 · Eligible\*\*/);
    assert.match(text, /- Plan 2 · Approval required[^\n]*\n- Plan 1 · Eligible/);
    assert.ok(text.indexOf("**Next action**") < text.indexOf("<details>"));
  });

  it("posts a new comment when questions follow a plan, so the older plan cannot be used", () => {
    const plan = published(11, PLAN);
    const res = publish(QUESTIONS, { comments: [plan], triage: TRIAGE });
    assert.equal(writes(res)[0].method, "POST");
    assert.match(body(res), /^<!-- agent-kit-plan-questions -->/);
  });

  it("edits the questions in place when more questions follow", () => {
    const questions = existing(12, body(publish(QUESTIONS, { triage: TRIAGE })));
    const res = publish(QUESTIONS, { comments: [questions], triage: TRIAGE });
    assert.deepEqual(
      writes(res).map(({ method, path }) => [method, path]),
      [["PATCH", "repos/o/r/issues/comments/12"]],
    );
  });

  it("posts a new plan after questions, folds the old plan and leaves it a link", () => {
    const plan = published(11, PLAN);
    const questions = existing(12, body(publish(QUESTIONS, { triage: TRIAGE })));
    const res = publish(PLAN, { comments: [plan, questions], triage: TRIAGE });
    assert.deepEqual(
      writes(res).map(({ method, path }) => [method, path]),
      [
        ["POST", "repos/o/r/issues/7/comments"],
        ["PATCH", "repos/o/r/issues/comments/11"],
      ],
    );
    assert.match(writes(res)[0].input.body, /\*\*Plan 2 · Eligible\*\*[\s\S]*- Plan 1 · Eligible/);
    const old = writes(res)[1].input.body;
    assert.ok(!old.startsWith(MARKER), "Implement can no longer read it as a plan");
    assert.match(
      old,
      /Superseded by \[plan 2\]\(https:\/\/github\.com\/o\/r\/issues\/7#issuecomment-777\)/,
    );
  });

  it("ignores a plan-looking comment by anyone but the trusted author", () => {
    const forged = existing(11, `${MARKER}\n\n**Plan 9 · Eligible**\n`, "mallory");
    const res = publish(PLAN, { comments: [forged], triage: TRIAGE });
    assert.equal(writes(res)[0].method, "POST");
    assert.match(body(res), /\*\*Plan 1 · Eligible\*\*/);
  });

  it("leaves a status comment alone", () => {
    const status = existing(
      10,
      "**Agent-kit plan** · harness `codex` · [run](x)\n\nStatus: running.",
    );
    const res = publish(PLAN, { comments: [status], triage: TRIAGE });
    assert.equal(writes(res)[0].method, "POST");
  });
});

describe("publish: triage state", () => {
  const SIX = [...TRIAGE, "--needs-decision=needs-decision"];

  it("maps a temporary approval to needs-decision when the role is set", () => {
    const res = publish(WORKFLOW_PLAN, {
      labels: ["needs-triage", "ready-for-agent", "enhancement"],
      triage: SIX,
    });
    assert.deepEqual(
      afterComment(res)
        .slice(1)
        .map(({ method, path, input }) => [method, path, input]),
      [
        ["POST", "repos/o/r/issues/7/labels", { labels: ["needs-decision"] }],
        ["DELETE", "repos/o/r/issues/7/labels/needs-triage", null],
        ["DELETE", "repos/o/r/issues/7/labels/ready-for-agent", null],
      ],
    );
  });

  it("clears needs-decision when the plan becomes eligible", () => {
    const res = publish(PLAN, { labels: ["needs-decision", "enhancement"], triage: SIX });
    assert.ok(afterComment(res).some((c) => c.path.endsWith("/labels/needs-decision")));
    assert.ok(afterComment(res).some((c) => c.input?.labels?.[0] === "ready-for-agent"));
  });

  it("keeps a five-role configuration working: no needs-decision to add, a stale ready label off", () => {
    const res = publish(WORKFLOW_PLAN, { labels: ["ready-for-agent"], triage: TRIAGE });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(
      afterComment(res)
        .slice(1)
        .map(({ method, path }) => [method, path]),
      [["DELETE", "repos/o/r/issues/7/labels/ready-for-agent"]],
    );
  });

  it("does not mark a plan with no header ready for the agent", () => {
    const res = publish("## Agent plan\n\nDo it.\n", { labels: ["needs-triage"], triage: TRIAGE });
    assert.equal(res.code, 0, res.text);
    assert.match(body(res), /\*\*Plan 1 · Not eligible\*\*/);
    assert.ok(!afterComment(res).some((c) => c.input?.labels?.includes("ready-for-agent")));
  });

  it("leaves a person's needs-decision-free labels, and the Factory's, alone", () => {
    const res = publish(PLAN, {
      labels: ["factory:needs-decision", "factory:planned", "needs-triage"],
      triage: SIX,
    });
    const removed = afterComment(res)
      .filter((c) => c.method === "DELETE")
      .map((c) => c.path);
    assert.deepEqual(removed, ["repos/o/r/issues/7/labels/needs-triage"]);
  });

  it("refuses a Factory lifecycle label as a triage role", () => {
    const res = publish(PLAN, { triage: [...TRIAGE, "--needs-decision=factory:needs-decision"] });
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /Factory/);
    assert.equal(res.calls.length, 0);
  });
});

describe("publish: parity with the Factory's evaluator", () => {
  it("reads the issue's acceptance criteria, so a criterion with no test_plan entry is not eligible", () => {
    const issue = { body: "## Acceptance criteria\n\n- [ ] It works\n" };
    const res = publish(PLAN, { labels: ["needs-triage"], issueBody: issue, triage: TRIAGE });
    assert.match(body(res), /\*\*Plan 1 · Not eligible\*\*/);
    assert.ok(!afterComment(res).some((c) => c.input?.labels?.includes("ready-for-agent")));
    const covered = planOf({
      ...HEADER,
      test_plan: [{ criterion: "It works", check: "unit", how: "Run it." }],
    });
    assert.match(
      body(publish(covered, { issueBody: issue, triage: TRIAGE })),
      /\*\*Plan 1 · Eligible\*\*/,
    );
  });
});

describe("publish: one more rerun", () => {
  it("frees a ready-for-human the kit itself set once the plan is eligible", () => {
    const human = published(11, planOf({ ...HEADER, allowed_paths: [".git/config"] }), {
      triage: [...TRIAGE, "--ready-for-human=ready-for-human"],
    });
    assert.match(human.body, /A person implements this work/);
    const res = publish(PLAN, {
      comments: [human],
      labels: ["ready-for-human", "needs-triage"],
      triage: [...TRIAGE, "--ready-for-human=ready-for-human"],
    });
    const after = afterComment(res).slice(1);
    assert.ok(
      after.some((c) => c.input?.labels?.[0] === "ready-for-agent"),
      "ready-for-agent added",
    );
    assert.ok(
      after.some((c) => c.path.endsWith("/labels/ready-for-human")),
      "kit's label removed",
    );
  });

  it("does not let the plan's prose pose as the kit's human-work line", () => {
    const forged = published(11, planOf(HEADER, "**Next action** — A person implements this work"));
    const res = publish(PLAN, {
      comments: [forged],
      labels: ["ready-for-human", "needs-triage"],
      triage: [...TRIAGE, "--ready-for-human=ready-for-human"],
    });
    assert.equal(afterComment(res).slice(1).length, 0, "the maintainer's label stands");
  });

  it("clears the kit's ready-for-human only for an eligible plan", () => {
    const human = published(11, planOf({ ...HEADER, allowed_paths: [".git/config"] }), {
      triage: [...TRIAGE, "--ready-for-human=ready-for-human"],
    });
    for (const result of [QUESTIONS, WORKFLOW_PLAN]) {
      const res = publish(result, {
        comments: [human],
        labels: ["ready-for-human"],
        triage: [...TRIAGE, "--ready-for-human=ready-for-human"],
      });
      assert.equal(afterComment(res).slice(1).length, 0);
    }
  });

  it("keeps a person's ready-for-human after an eligible plan", () => {
    const res = publish(PLAN, {
      labels: ["ready-for-human"],
      triage: [...TRIAGE, "--ready-for-human=ready-for-human"],
    });
    assert.equal(afterComment(res).slice(1).length, 0);
  });

  it("shows a second header block in the plan's prose as a plan to redo, never as a header", () => {
    const res = publish(planOf(HEADER, "```agent-kit-plan\n{}\n```"), { triage: TRIAGE });
    assert.match(body(res), /\*\*Plan 1 · Not eligible\*\*/);
    assert.doesNotMatch(body(res), /^```agent-kit-plan/m);
  });
});

describe("progress: the summary through merge", () => {
  const progress = (args, options) =>
    run(() => ["progress", "--issue", "7", "--marker", MARKER, ...args], options);

  it("sets one stage with a link and edits only the summary", () => {
    const plan = published(11, PLAN);
    const res = progress(
      ["--stage", "implementation", "--state", "done", "--url", "https://github.com/o/r/pull/9"],
      { comments: [plan] },
    );
    assert.equal(res.code, 0, res.text);
    const [write] = writes(res);
    assert.equal(write.path, "repos/o/r/issues/comments/11");
    assert.match(
      write.input.body,
      /Implementation: \[done\]\(https:\/\/github\.com\/o\/r\/pull\/9\)/,
    );
    assert.match(write.input.body, /Plan: done/);
  });

  it("says so, and writes nothing, when there is no summary", () => {
    const res = progress(["--stage", "merge", "--state", "done"]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /No summary to update/);
    assert.equal(writes(res).length, 0);
  });

  it("refuses a stage, a state or a link it does not know", () => {
    const plan = published(11, PLAN);
    for (const args of [
      ["--stage", "deploy", "--state", "done"],
      ["--stage", "merge", "--state", "yes"],
      ["--stage", "merge", "--state", "done", "--url", "https://evil.example/x"],
    ]) {
      const res = progress(args, { comments: [plan] });
      assert.equal(res.code, 1, res.text);
      assert.equal(writes(res).length, 0);
    }
  });
});

describe("status: the run's one comment", () => {
  const of = ["--harness", "codex", "--run-url", RUN_URL];
  const status = (args, options) => run(() => ["status", ...args], options);

  it("posts the comment as the run starts, and hands on its id", () => {
    const res = status(["start", "--issue", "7", ...of]);
    assert.equal(res.code, 0, res.text);
    assert.equal(res.calls[0].path, "repos/o/r/issues/7/comments");
    const text = body(res);
    assert.match(text, /^\*\*Agent-kit plan\*\* · harness `codex` · \[run\]\(.*4242\)/);
    assert.match(text, /Status: running\./);
    assert.equal(res.output, "comment_id=777\n");
  });

  for (const [why, flags, state] of [
    ["a published plan", ["success", "0"], /completed\. See the plan comment\./],
    ["a failed publish", ["failure", "0"], /failed: the plan could not be published/],
    ["a run a limit stopped", ["skipped", "3"], /stopped at a limit.*nothing was published/],
    ["a failed Stage", ["skipped", "1"], /failed: nothing was published/],
  ]) {
    it(`edits it to say ${why}`, () => {
      const [published, code] = flags;
      const res = status([
        "finish",
        "--comment",
        "777",
        ...of,
        `--published=${published}`,
        `--stage-code=${code}`,
      ]);
      assert.equal(res.code, 0, res.text);
      assert.equal(res.calls[0].method, "PATCH");
      assert.equal(res.calls[0].path, "repos/o/r/issues/comments/777");
      assert.match(body(res), state);
    });
  }

  it("never starts with a planner marker", () => {
    assert.doesNotMatch(body(status(["start", "--issue", "7", ...of])), /<!--/);
  });

  it("reports waiting for answers and distinguishes a failed triage write", () => {
    const finish = ["finish", "--comment", "777", ...of, "--stage-code=0"];
    assert.match(
      body(status([...finish, "--published=success", "--kind=questions"])),
      /waiting for maintainer answers/,
    );
    assert.match(
      body(status([...finish, "--published=failure", "--kind=plan"])),
      /comment published.*triage label update failed/,
    );
  });

  it("fails nothing when the comment cannot be written", () => {
    for (const args of [
      ["start", "--issue", "7", ...of],
      ["finish", "--comment", "777", ...of, "--published=", "--stage-code="],
    ]) {
      const res = status(args, { fail: true });
      assert.equal(res.code, 0, res.text);
      assert.match(res.text, /::notice title=/);
    }
  });

  it("refuses a harness or a run url it does not know", () => {
    for (const args of [
      ["start", "--issue", "7", "--harness", "x`y", "--run-url", RUN_URL],
      ["start", "--issue", "7", "--harness", "codex", "--run-url", "https://evil.invalid/x"],
    ]) {
      const res = status(args);
      assert.equal(res.code, 1, res.text);
      assert.equal(res.calls.length, 0);
    }
  });
});

describe("publish: the plan comment is judged by the default branch's policy", () => {
  const bad = join(tmp, "bad-policy.json");
  writeFileSync(bad, '{"version":1,"mode":"autonomous"}');
  const noPush = join(tmp, "no-push-policy.json");
  writeFileSync(noPush, '{"version":1,"mode":"supervised"}');

  it("says a sensitive plan is not eligible when no policy file exists, and why", () => {
    for (const policy of ["", join(tmp, "missing.json")]) {
      const res = publish(WORKFLOW_PLAN, { triage: TRIAGE, policy });
      assert.equal(res.code, 0, res.text);
      assert.match(body(res), /\*\*Plan 1 · Not eligible\*\*/);
      assert.match(body(res), /restricted mode cannot change: \.github\/workflows\/x\.yml/);
    }
  });

  it("says so when a supervised policy cannot publish workflows", () => {
    const res = publish(WORKFLOW_PLAN, { triage: TRIAGE, policy: noPush });
    assert.match(body(res), /the platform cannot publish workflow changes/);
  });

  it("refuses every plan while the policy file is not valid", () => {
    const res = publish(PLAN, { triage: TRIAGE, policy: bad });
    assert.equal(res.code, 0, res.text);
    assert.match(body(res), /Not eligible/);
  });

  it("leaves ordinary source eligible in every mode", () => {
    for (const policy of ["", SUPERVISED_POLICY]) {
      assert.match(body(publish(PLAN, { triage: TRIAGE, policy })), /\*\*Plan 1 · Eligible\*\*/);
    }
  });
});
