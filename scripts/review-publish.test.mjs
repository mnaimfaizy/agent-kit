// Contract for the review Stage's trusted publish (ADR 0026):
// `.github/agent-runtime/review-threads.mjs publish`, run as a command against
// fixture Stage results and a faked GitHub API. It posts every new entry as one
// pull request review, moves an anchor that is not in the diff to the first
// changed line under a note of the kit's, writes the Review report from the
// threads it posted, shortens a summary or note over its cap and keeps its
// whole text in a collapsed section of the report, and publishes nothing for a
// result over any other cap or one that names a thread that is not the
// reviewer's. With it: the open threads it lists for the brief, and the
// status comment.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseReviewHeader } from "../cli/src/factory/checks/review.mjs";
import { invalid as invalidInLauncher } from "../cli/src/stage/review.mjs";
import { checkReport } from "../.github/agent-runtime/review-threads.mjs";

const SCRIPT = fileURLToPath(
  new URL("../.github/agent-runtime/review-threads.mjs", import.meta.url),
);
const FIXTURES = JSON.parse(
  readFileSync(new URL("./fixtures/review/results.json", import.meta.url), "utf8"),
);

const HEAD = "a".repeat(40);
const REPO = "o/r";
const PR_URL = "https://github.com/o/r/pull/7";
const RUN_URL = "https://github.com/o/r/actions/runs/4242";
const threadUrl = (id) => `${PR_URL}#discussion_r${id}`;

/** A diff: two lines changed in app.js, a file with a space, a deleted one. */
const DIFF = [
  "diff --git a/src/logo.bin b/src/logo.bin",
  "index 1111111..2222222 100644",
  "--- a/src/logo.bin",
  "+++ b/src/logo.bin",
  "@@ -1 +1 @@",
  "-\u0000old",
  "+\u0000new",
  "diff --git a/src/app.js b/src/app.js",
  "index 3333333..4444444 100644",
  "--- a/src/app.js",
  "+++ b/src/app.js",
  "@@ -1,3 +1,4 @@",
  " const one = 1;",
  "-const two = 2;",
  "+const value2 = 2;",
  "+++ added, and no header",
  " export { one };",
  "@@ -20,2 +21,2 @@ function far() {",
  " // context",
  "-return a;",
  "+return b;",
  "diff --git a/a b.txt b/a b.txt",
  "new file mode 100644",
  "index 0000000..5555555",
  "--- /dev/null",
  "+++ b/a b.txt\t",
  "@@ -0,0 +1 @@",
  "+spaced",
  "\\ No newline at end of file",
  "diff --git a/gone.js b/gone.js",
  "deleted file mode 100644",
  "index 6666666..0000000",
  "--- a/gone.js",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-a",
  "-b",
  'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
  "index 7777777..8888888 100644",
  '--- "a/caf\\303\\251.txt"',
  '+++ "b/caf\\303\\251.txt"',
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "",
].join("\n");

const bot = { login: "github-actions", __typename: "Bot" };
const thread = (id, { resolved = false, author = bot, replies = [], path = "src/old.js" } = {}) => {
  const root = { databaseId: id, url: threadUrl(id), body: "Earlier finding.", author };
  return {
    isResolved: resolved,
    path,
    line: 5,
    originalLine: 5,
    root: { nodes: [root] },
    recent: { nodes: [root, ...replies] },
  };
};
const declined = {
  databaseId: 900,
  url: threadUrl(900),
  body: "No.\n\n<!-- address-pr-review verdict=declined -->",
  author: bot,
};
/** The reviewer's: 11 open and answered, 12 resolved. 13 is a person's. */
const THREADS = [
  thread(11, { replies: [declined] }),
  thread(12, { resolved: true }),
  thread(13, { author: { login: "mallory", __typename: "User" } }),
];

const tmp = mkdtempSync(join(tmpdir(), "agent-kit-review-publish-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// The faked GitHub API: `gh`, replaced in the script's own process by a module
// loaded before it, which records each call and answers from the fixtures.
const FAKE = join(tmp, "fake-gh.mjs");
writeFileSync(
  FAKE,
  `
import child from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const dir = process.env.FAKE_DIR;
const state = () => JSON.parse(readFileSync(dir + "/state.json", "utf8"));
child.execFileSync = (command, args, options = {}) => {
  if (command !== "gh") throw new Error("unexpected command " + command);
  const input = options.input ? JSON.parse(options.input) : null;
  const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : input ? "POST" : "GET";
  const path = args.find((a) => a.startsWith("repos/")) ?? "graphql";
  appendFileSync(dir + "/calls.jsonl", JSON.stringify({ method, path, args, input }) + "\\n");
  const s = state();
  if (s.fail && path.endsWith(s.fail)) throw new Error("HTTP 422 from the fake");
  if (path.startsWith("repos/o/r/collaborators/")) {
    const login = path.split("/")[4];
    if (!s.permissions || !(login in s.permissions)) throw new Error("HTTP 404 Not Found");
    return JSON.stringify({ permission: s.permissions[login] });
  }
  if (method === "GET" && path === "repos/o/r/pulls/7") {
    return JSON.stringify({ number: 7, body: s.prBody ?? "" });
  }
  if (path === "graphql") {
    return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
      pageInfo: { hasNextPage: false, endCursor: null }, nodes: s.threads } } } } });
  }
  if (method === "POST" && path.endsWith("/reviews")) {
    // GitHub lists a review's comments in no promised order.
    s.comments = input.comments
      .map((c, i) => ({ id: 100 + i, pull_request_review_id: 555, path: c.path, body: c.body,
        line: c.line, side: c.side, html_url: "${PR_URL}#discussion_r" + (100 + i),
        user: { login: "github-actions[bot]" } }))
      .reverse();
    writeFileSync(dir + "/state.json", JSON.stringify(s));
    s.reviews = [{ id: 555, body: input.body, user: { login: "github-actions[bot]" } }];
    writeFileSync(dir + "/state.json", JSON.stringify(s));
    return JSON.stringify({ id: 555 });
  }
  if (method === "GET" && path.endsWith("/pulls/7/reviews")) {
    return JSON.stringify([s.reviews ?? []]);
  }
  if (method === "GET" && path.endsWith("/issues/7/comments")) {
    return JSON.stringify([s.reports ?? []]);
  }
  if (method === "GET" && path.endsWith("/pulls/7/comments")) {
    return JSON.stringify([[{ id: 1, pull_request_review_id: 1, path: "x", body: "old" }], s.comments ?? []]);
  }
  if (method === "POST" && path.endsWith("/issues/7/comments")) {
    s.reports = [{ body: input.body, user: { login: "github-actions[bot]" } }];
    writeFileSync(dir + "/state.json", JSON.stringify(s));
    return args.includes("--jq") ? "777\\n" : JSON.stringify({ id: 777 });
  }
  return "{}";
};
syncBuiltinESMExports();
`,
);

/** Run the script's command with the faked API. */
function run(args, { threads = THREADS, prBody, permissions, fail, env = {}, again } = {}) {
  // `again` runs on the GitHub an earlier run left behind, nothing failing.
  const dir = again?.dir ?? mkdtempSync(join(tmp, "run-"));
  const left = again
    ? JSON.parse(readFileSync(join(dir, "state.json"), "utf8"))
    : { threads, prBody, permissions };
  rmSync(join(dir, "calls.jsonl"), { force: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ ...left, fail }));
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
        GITHUB_REPOSITORY: REPO,
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_OUTPUT: output,
        ...env,
      },
    },
  );
  const calls = existsSync(join(dir, "calls.jsonl"))
    ? readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
    : [];
  return {
    code: r.status,
    text: `${r.stdout}${r.stderr}`,
    dir,
    calls,
    writes: calls.filter((c) => c.method !== "GET" && c.path !== "graphql"),
    output: readFileSync(output, "utf8"),
  };
}

/** Run `publish` on `result` (an object, or the file's text). */
function publish(result, { listed = [threadUrl(11)], diff = DIFF, extra = [], ...options } = {}) {
  return run((dir) => {
    writeFileSync(
      join(dir, "result.json"),
      typeof result === "string" ? result : JSON.stringify(result),
    );
    writeFileSync(join(dir, "diff.patch"), diff);
    writeFileSync(join(dir, "listed.json"), JSON.stringify(listed));
    return [
      "publish",
      "--pr",
      "7",
      "--head",
      HEAD,
      "--result",
      join(dir, "result.json"),
      "--diff",
      join(dir, "diff.patch"),
      "--listed",
      join(dir, "listed.json"),
      "--harness",
      "codex",
      "--run-url",
      RUN_URL,
      ...extra,
    ];
  }, options);
}

const empty = { entries: [], fixed: {}, checked: {}, replies: [] };
const finding = (path, line, extra = {}) => ({
  axis: "correctness",
  severity: "blocking",
  path,
  line,
  summary: `at ${path}:${line}`,
  body: `Body of ${path}:${line}.`,
  ...extra,
});
const review = (res) => res.writes.find((c) => c.path.endsWith("/reviews"))?.input;
const report = (res) => res.writes.find((c) => c.path.endsWith("/issues/7/comments"))?.input.body;
const replies = (res) => res.writes.filter((c) => c.path.endsWith("/replies"));
/** The kit's first two lines of a finding's comment: its severity's mark and label. */
const SEVERITY_HEAD = {
  blocking: "<!-- agent-kit-severity=blocking -->\n**Blocking**\n\n",
  nit: "<!-- agent-kit-severity=nit -->\n**Nit**\n\n",
};
/** A finding's comment without the kit's severity lines. */
const bodyOf = (comment) => comment.body.split("\n").slice(3).join("\n");

describe("publish: the review", () => {
  it("posts every new entry as one pull request review on the reviewed head", () => {
    const res = publish({
      ...empty,
      entries: [finding("src/app.js", 2), finding("a b.txt", 1, { axis: "standards" })],
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.writes.filter((c) => c.path.endsWith("/reviews")).length, 1);
    const posted = review(res);
    assert.equal(posted.commit_id, HEAD);
    assert.equal(posted.event, "COMMENT");
    assert.ok(posted.body.trim());
    assert.deepEqual(
      posted.comments.map(({ path, line, side, body }) => [path, line, side, body]),
      [
        ["src/app.js", 2, "RIGHT", `${SEVERITY_HEAD.blocking}Body of src/app.js:2.`],
        ["a b.txt", 1, "RIGHT", `${SEVERITY_HEAD.blocking}Body of a b.txt:1.`],
      ],
    );
  });

  for (const [why, path, line] of [
    ["a context line of a hunk", "src/app.js", 1],
    ["an added line that looks like a header", "src/app.js", 3],
    ["a line of a later hunk", "src/app.js", 22],
    ["a path git quotes", "café.txt", 1],
  ]) {
    it(`keeps an anchor on ${why}`, () => {
      const res = publish({ ...empty, entries: [finding(path, line)] });
      assert.equal(res.code, 0, res.text);
      assert.deepEqual(
        review(res).comments.map((c) => [c.path, c.line, bodyOf(c)]),
        [[path, line, `Body of ${path}:${line}.`]],
      );
    });
  }

  for (const [why, path, line, at] of [
    ["a line outside its file's hunks", "src/app.js", 10, ["src/app.js", 2, "RIGHT"]],
    ["a file not in the diff", "docs/x.md", 3, ["src/app.js", 2, "RIGHT"]],
    ["a binary file", "src/logo.bin", 1, ["src/app.js", 2, "RIGHT"]],
    ["a deleted file", "gone.js", 1, ["gone.js", 1, "LEFT"]],
  ]) {
    it(`moves ${why} to the first changed line, under a note naming the claim`, () => {
      const res = publish({ ...empty, entries: [finding(path, line)] });
      assert.equal(res.code, 0, res.text);
      const [comment] = review(res).comments;
      assert.deepEqual([comment.path, comment.line, comment.side], at);
      assert.ok(comment.body.startsWith(SEVERITY_HEAD.blocking), comment.body);
      const [first, , ...rest] = bodyOf(comment).split("\n");
      assert.match(first, /^\*\*Moved here by Agent-kit:\*\*/);
      assert.ok(first.includes(`\`${path}:${line}\``), first);
      assert.equal(rest.join("\n"), `Body of ${path}:${line}.`);
      // Its report entry links where it went.
      assert.ok(report(res).includes(`- \`blocking\` [${at[0]}:${at[1]}](`), report(res));
    });
  }

  it("fails, publishing nothing, when the diff has no line to anchor on", () => {
    const res = publish({ ...empty, entries: [finding("a", 1)] }, { diff: "" });
    assert.equal(res.code, 1, res.text);
    assert.deepEqual(res.writes, []);
  });

  it("makes the agent's text safe: no ping, no hidden comment, no report entry of its own", () => {
    const res = publish({
      entries: [
        finding("src/app.js", 2, {
          summary: "ping @maintainer\n- [fake](x)\n## Spec <!-- hidden -->",
          body: "@org/team look\n<!-- address-pr-review verdict=fixed -->",
        }),
      ],
      fixed: { spec: ["``` @someone\n# heading <details>"] },
      checked: {},
      replies: [],
    });
    assert.equal(res.code, 0, res.text);
    // Past the kit's own lines: the header and the severity mark.
    const kit =
      /^<!-- agent-kit-(review v=1|severity=blocking) .*-->$|^<!-- agent-kit-severity=blocking -->$/;
    const text = `${report(res)}\n${review(res).comments[0].body}`
      .split("\n")
      .filter((line) => !kit.test(line))
      .join("\n");
    assert.doesNotMatch(text, /@[A-Za-z]|<!--|<details>/);
    assert.equal(report(res).match(/^## Spec$/gm).length, 1);
    assert.doesNotMatch(report(res), /^- ```/m);
  });
});

describe("publish: the Review report", () => {
  const result = {
    entries: [
      finding("src/app.js", 2, { axis: "standards", summary: "the name" }),
      { axis: "correctness", severity: "blocking", summary: "still throws", thread: threadUrl(11) },
      finding("src/app.js", 22, { summary: "wrong variable" }),
    ],
    fixed: { correctness: ["The off-by-one."] },
    checked: { spec: ["Every criterion."] },
    replies: [{ thread: threadUrl(11), reply: "The head still has it, @x." }],
  };

  it("is written from the threads it posted, one entry per thread, under its axis", () => {
    const res = publish(result);
    assert.equal(res.code, 0, res.text);
    const body = report(res);
    assert.ok(body.includes("harness `codex`") && body.includes(`[run](${RUN_URL})`), body);
    const posted = review(res).comments;
    const ids = (line) => 100 + posted.findIndex((c) => c.line === line);
    const sections = Object.fromEntries(
      body
        .split(/^## /m)
        .slice(1)
        .map((s) => [s.split("\n")[0], s]),
    );
    assert.ok(
      sections.Standards.includes(`- \`blocking\` [src/app.js:2](${threadUrl(ids(2))}) — the name`),
    );
    assert.ok(
      sections.Correctness.includes(
        `- \`blocking\` [src/old.js:5](${threadUrl(11)}) — still throws`,
      ),
    );
    assert.ok(
      sections.Correctness.includes(
        `- \`blocking\` [src/app.js:22](${threadUrl(ids(22))}) — wrong variable`,
      ),
    );
    assert.match(sections.Correctness, /### Fixed\n\n- The off-by-one\./);
    assert.match(sections.Spec, /No findings\./);
    assert.match(sections.Spec, /### Checked\n\n- Every criterion\./);
    // The report is the one the action path's check accepts.
    const checked = checkReport(
      body,
      [...posted.map((_, i) => 100 + i), 11].map((id) => ({
        id,
        user: { login: "github-actions[bot]" },
      })),
      { serverUrl: "https://github.com", repository: REPO, pr: 7 },
    );
    assert.deepEqual(checked.problems, []);
    assert.equal(checked.entries, 3);
  });

  it("is posted after the review, and the replies after it", () => {
    const res = publish(result);
    assert.deepEqual(
      res.writes.map((c) => c.path.replace(/^repos\/o\/r\//, "")),
      ["pulls/7/reviews", "issues/7/comments", "pulls/7/comments/11/replies"],
    );
    assert.match(replies(res)[0].input.body, /disagrees\*\* with the `declined` Verdict/);
    assert.doesNotMatch(replies(res)[0].input.body, /@x/);
  });

  it("posts a report and no review when there is no new entry", () => {
    const res = publish(empty);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(
      res.writes.map((c) => c.path),
      ["repos/o/r/issues/7/comments"],
    );
    for (const axis of ["Standards", "Spec", "Correctness"]) {
      assert.match(report(res), new RegExp(`## ${axis}\\n\\nNo findings\\.`));
    }
  });

  it("is not posted when the review is refused", () => {
    const res = publish({ ...empty, entries: [finding("src/app.js", 2)] }, { fail: "/reviews" });
    assert.equal(res.code, 1, res.text);
    assert.equal(report(res), undefined);
  });

  it("posts no thread twice when the job is run again after the report failed", () => {
    const first = publish(result, { fail: "/issues/7/comments" });
    assert.equal(first.code, 1, first.text);
    const second = publish(result, { again: first });
    assert.equal(second.code, 0, second.text);
    assert.equal(review(second), undefined);
    assert.match(report(second), /- `blocking` \[src\/app\.js:2\]\(/);
    const third = publish(result, { again: second });
    assert.equal(third.code, 0, third.text);
    assert.equal(review(third), undefined);
    assert.equal(report(third), undefined);
  });

  it("keeps a path with a line break on its entry's line", () => {
    const diff = [
      'diff --git "a/x\\n## Spec" "b/x\\n## Spec"',
      "--- /dev/null",
      '+++ "b/x\\n## Spec"',
      "@@ -0,0 +1 @@",
      "+y",
      "",
    ].join("\n");
    const res = publish({ ...empty, entries: [finding("other", 3)] }, { diff });
    assert.equal(res.code, 0, res.text);
    assert.equal(report(res).match(/^## Spec$/gm).length, 1);
    assert.match(report(res), /^- `blocking` \[x ## Spec:1\]\(/m);
  });

  it("refuses a reply on a thread with no Verdict, with a warning", () => {
    const res = publish(
      { ...empty, replies: [{ thread: threadUrl(11), reply: "why" }] },
      { threads: [thread(11)] },
    );
    assert.equal(res.code, 0, res.text);
    assert.equal(replies(res).length, 0);
    assert.match(res.text, /::warning title=Reply not posted::/);
  });
});

describe("publish: the Review result and severity (ADR 0035, ADR 0054)", () => {
  const HEADER =
    /^<!-- agent-kit-review v=1 result=(pass|fail) head=([0-9a-f]{40}) blocking=(\d+) -->$/m;
  const fresh = [
    finding("src/app.js", 2, { summary: "a bug", body: "A bug." }),
    finding("src/app.js", 22, { severity: "nit", summary: "a nit", body: "A name." }),
  ];

  it("writes the header and the headline without the flag too", () => {
    const res = publish({ ...empty, entries: fresh }, { threads: [] });
    assert.equal(res.code, 0, res.text);
    const match = HEADER.exec(report(res));
    assert.deepEqual(match.slice(1), ["fail", HEAD, "1"]);
    assert.equal(report(res).split("\n")[1], match[0]);
    assert.ok(report(res).includes("> ### ❌ Changes requested: 1 blocking finding, 1 nit"));
    assert.ok(report(res).includes("where the Review responder is set up"));
    assert.ok(
      report(res)
        .split("\n")[0]
        .endsWith(`· head \`${HEAD.slice(0, 7)}\``),
    );
  });

  describe("with --factory, the Rulings in the pull request body (ADR 0040)", () => {
    const SHA = "d".repeat(40);
    const block = (...rulings) =>
      [
        `<!-- factory:rulings v=1 count=${rulings.length} -->`,
        "## Rulings",
        "",
        ...rulings.flatMap(([id, evidence]) => [
          `### ${id}: Which store?`,
          "",
          "- **Options:** file | db",
          "- **Choice:** file",
          "- **Reason:** The ADR says so.",
          `- **Evidence:** ${evidence}`,
          "",
        ]),
        "<!-- /factory:rulings -->",
      ].join("\n");

    it("count a Ruling whose evidence GitHub does not show, and list it", () => {
      const prBody = `## Issues\n\nCloses #5\n\n${block(["R1", "tests passed locally"], ["R2", `a.md:1@${SHA}`])}\n`;
      const res = publish(empty, { extra: ["--factory"], threads: [], prBody });
      assert.equal(res.code, 0, res.text);
      const text = report(res);
      assert.deepEqual(HEADER.exec(text).slice(1), ["fail", HEAD, "1"]);
      assert.ok(text.includes("> ### ❌ Changes requested: 1 Ruling not held"), text);
      assert.ok(text.includes("## Rulings not held"));
      assert.ok(
        text.includes("- `R1` — cites tests, which is not evidence GitHub still shows"),
        text,
      );
      assert.ok(!text.includes("`R2`"));
      assert.ok(text.includes("Also counted: 1 Ruling not held"));
      // No thread holds a Ruling, so the Review responder is not the next step.
      assert.ok(!text.includes("The Review responder answers"), text);
      assert.ok(text.includes("the Review responder cannot clear it: the Chief of Staff"), text);
    });

    it("name both next steps when blocking findings and Rulings hold the result", () => {
      const prBody = `Closes #5

${block(["R1", "tests passed locally"])}
`;
      const res = publish(
        { ...empty, entries: [fresh[0]] },
        { extra: ["--factory"], threads: [], prBody },
      );
      assert.equal(res.code, 0, res.text);
      const text = report(res);
      assert.deepEqual(HEADER.exec(text).slice(1), ["fail", HEAD, "2"]);
      assert.ok(text.includes("> ### ❌ Changes requested: 1 blocking finding, 1 Ruling not held"));
      assert.ok(text.includes("The Review responder answers the blocking threads next"), text);
      assert.ok(text.includes("for each one the Chief of Staff must make it again"), text);
    });

    it("pass when every Ruling holds, and read no body without --factory", () => {
      const prBody = `Closes #5\n\n${block(["R1", `a.md:1@${SHA}`], ["R2", "R1"])}\n`;
      const held = publish(empty, { extra: ["--factory"], threads: [], prBody });
      assert.deepEqual(HEADER.exec(report(held)).slice(1), ["pass", HEAD, "0"]);
      assert.ok(!report(held).includes("Rulings not held"));
      const plain = publish(empty, { threads: [], prBody: block(["R1", "local"]) });
      assert.deepEqual(HEADER.exec(report(plain)).slice(1), ["pass", HEAD, "0"]);
      assert.ok(!plain.calls.some((c) => c.path === "repos/o/r/pulls/7"));
    });
  });

  describe("with --factory, a declined Blocking thread holds", () => {
    const mallory = { login: "mallory", __typename: "User" };
    const alice = { login: "alice", __typename: "User" };
    const person = (id, author, body = "I disagree with the responder.") => ({
      databaseId: id,
      url: threadUrl(id),
      body,
      author,
    });
    const HELD = /<!-- factory:review-held v=1 count=(\d+) -->/;
    // Thread 11 is the reviewer's Blocking finding, declined, and left unlisted
    // so the reviewer's silence would settle it.
    const run1 = (threads, options = {}) =>
      publish(empty, { extra: ["--factory"], listed: [], threads, ...options });
    const fails = (res) => {
      assert.equal(res.code, 0, res.text);
      return HEADER.exec(report(res)).slice(1);
    };

    it("counts in the header, fails the result and is listed in the report", () => {
      const res = run1([thread(11, { replies: [declined] })]);
      assert.deepEqual(fails(res), ["fail", HEAD, "1"]);
      const text = report(res);
      assert.ok(text.includes("> ### ❌ Changes requested: 1 blocking finding"), text);
      assert.ok(text.includes("## Held declined threads"), text);
      assert.ok(text.includes(`](${threadUrl(11)})`), text);
      assert.ok(text.includes("**1 finding**: 1 blocking, 0 nits"), text);
      assert.deepEqual(HELD.exec(text).slice(1), ["1"]);
      assert.deepEqual(parseReviewHeader(text), {
        result: "fail",
        head: HEAD,
        blocking: 1,
        held: 1,
      });
    });

    it("does not say the responder answers a held-only report next", () => {
      const text = report(run1([thread(11, { replies: [declined] })]));
      assert.ok(text.includes("so it does not answer them again"), text);
      assert.ok(!text.includes("answers these next"), text);
      assert.ok(!text.includes("answers the others"), text);
      // Beside another blocker, the responder answers the others.
      const mixed = report(
        publish(
          { ...empty, entries: [finding("src/app.js", 1)] },
          { extra: ["--factory"], listed: [], threads: [thread(11, { replies: [declined] })] },
        ),
      );
      assert.ok(mixed.includes("The Review responder answers the others next."), mixed);
      assert.ok(mixed.includes("so it does not answer them again"), mixed);
    });

    it("does not count without --factory", () => {
      const res = publish(empty, { listed: [], threads: [thread(11, { replies: [declined] })] });
      assert.deepEqual(fails(res), ["pass", HEAD, "0"]);
      assert.ok(!report(res).includes("Held declined"));
      assert.ok(!HELD.test(report(res)));
    });

    it("stops counting on a later reply from a person with write access", () => {
      const res = run1([thread(11, { replies: [declined, person(901, alice)] })], {
        permissions: { alice: "write" },
      });
      assert.deepEqual(fails(res), ["pass", HEAD, "0"]);
      assert.ok(!HELD.test(report(res)));
    });

    it("counts an admin's reply too, and a maintainer's does not need the reviewer's marker", () => {
      const res = run1([thread(11, { replies: [declined, person(901, alice)] })], {
        permissions: { alice: "admin" },
      });
      assert.deepEqual(fails(res), ["pass", HEAD, "0"]);
    });

    it("keeps counting on a reply from someone without write access", () => {
      for (const permissions of [{ mallory: "read" }, { mallory: "triage" }, {}]) {
        const res = run1([thread(11, { replies: [declined, person(901, mallory)] })], {
          permissions,
        });
        assert.deepEqual(fails(res), ["fail", HEAD, "1"], JSON.stringify(permissions));
      }
    });

    it("keeps counting on a Bot's reply, though a User of the same name has write access", () => {
      const sameName = { login: "alice", __typename: "Bot" };
      const res = run1([thread(11, { replies: [declined, person(901, sameName)] })], {
        permissions: { alice: "write" },
      });
      assert.deepEqual(fails(res), ["fail", HEAD, "1"]);
    });

    it("keeps counting when the permission cannot be read", () => {
      const res = run1([thread(11, { replies: [declined, person(901, alice)] })], {
        permissions: { alice: "write" },
        fail: "/collaborators/alice/permission",
      });
      assert.deepEqual(fails(res), ["fail", HEAD, "1"]);
    });

    it("is not released by a reply that came before the Verdict", () => {
      const res = run1([thread(11, { replies: [person(901, alice), declined] })], {
        permissions: { alice: "write" },
      });
      assert.deepEqual(fails(res), ["fail", HEAD, "1"]);
    });

    it("stops counting when the thread is resolved", () => {
      const res = run1([thread(11, { resolved: true, replies: [declined] })]);
      assert.deepEqual(fails(res), ["pass", HEAD, "0"]);
    });

    it("does not count fixed, addressed, or a declined Nit", () => {
      const verdict = (id, v) => ({
        databaseId: id,
        url: threadUrl(id),
        body: `Done.\n\n<!-- address-pr-review verdict=${v} -->`,
        author: bot,
      });
      const nit = thread(13, { replies: [declined] });
      nit.root.nodes[0].body = "<!-- agent-kit-severity=nit -->\n**Nit**\n\nRename it.";
      nit.recent.nodes[0] = nit.root.nodes[0];
      const res = run1([
        thread(11, { replies: [verdict(902, "fixed")] }),
        thread(12, { replies: [verdict(903, "addressed")] }),
        nit,
      ]);
      assert.deepEqual(fails(res), ["pass", HEAD, "0"]);
    });

    it("counts a thread once, and the signal needs the held threads to be all that fail it", () => {
      const only = run1([thread(11, { replies: [declined] }), thread(12, { replies: [declined] })]);
      assert.deepEqual(fails(only), ["fail", HEAD, "2"]);
      assert.deepEqual(HELD.exec(report(only)).slice(1), ["2"]);
      // A new Blocking finding beside them: the result fails for more than the held ones.
      const mixed = publish(
        { ...empty, entries: [finding("src/app.js", 1)] },
        { extra: ["--factory"], listed: [], threads: [thread(11, { replies: [declined] })] },
      );
      assert.deepEqual(fails(mixed), ["fail", HEAD, "2"]);
      assert.ok(!HELD.test(report(mixed)));
      assert.deepEqual(parseReviewHeader(report(mixed)), {
        result: "fail",
        head: HEAD,
        blocking: 2,
      });
      // The reviewer's own entry on the thread counts it once, and is not held.
      const named = publish(
        {
          ...empty,
          entries: [
            {
              axis: "correctness",
              severity: "blocking",
              summary: "Still wrong.",
              thread: threadUrl(11),
            },
          ],
        },
        {
          extra: ["--factory"],
          listed: [threadUrl(11)],
          threads: [thread(11, { replies: [declined] })],
        },
      );
      assert.deepEqual(fails(named), ["fail", HEAD, "1"]);
      assert.ok(!HELD.test(report(named)));
    });
  });

  it("says the merge gate decides with --factory", () => {
    const res = publish({ ...empty, entries: [fresh[1]] }, { extra: ["--factory"], threads: [] });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(HEADER.exec(report(res)).slice(1), ["pass", HEAD, "0"]);
    assert.ok(report(res).includes("> ### ✅ No blocking findings: 1 nit"));
    assert.ok(report(res).includes("> The merge gate decides the merge."));
    const failed = publish({ ...empty, entries: fresh }, { extra: ["--factory"], threads: [] });
    assert.ok(report(failed).includes("> `factory/review` fails on this head"));
    assert.ok(report(failed).includes("The Review responder answers these next."));
    assert.ok(review(res).comments[0].body.startsWith(SEVERITY_HEAD.nit));
  });

  it("counts an open thread the brief did not list, and lists it, as no entry names it", () => {
    // Thread 11 here is the reviewer's, open, with no Verdict, and no mark: blocking.
    const older = publish(empty, { threads: [thread(11)], listed: [] });
    assert.equal(older.code, 0, older.text);
    assert.deepEqual(HEADER.exec(report(older)).slice(1), ["fail", HEAD, "1"]);
    assert.ok(report(older).includes("## Still open from earlier reviews"));
    assert.ok(
      report(older).includes(`- \`blocking\` [src/old.js:5](${threadUrl(11)}) — Earlier finding.`),
    );
    assert.ok(report(older).includes("Also counted: 1 still open from earlier reviews"));
    // A declined one the reviewer left silent is not counted.
    const settled = publish(empty, { threads: [thread(11, { replies: [declined] })], listed: [] });
    assert.deepEqual(HEADER.exec(report(settled)).slice(1), ["pass", HEAD, "0"]);
  });

  it("lets a listed thread the head fixed stop counting: no entry, a fixed note (re-review rule 2)", () => {
    const res = publish(
      { ...empty, fixed: { correctness: ["The earlier finding is fixed."] } },
      { threads: [thread(11)] },
    );
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(HEADER.exec(report(res)).slice(1), ["pass", HEAD, "0"]);
    assert.ok(!report(res).includes("Still open from earlier reviews"));
  });

  it("lists no thread of its own as still open when run again after a partial publish", () => {
    const res = { ...empty, entries: [fresh[0]] };
    const first = publish(res, { threads: [], fail: "/issues/7/comments" });
    assert.equal(first.code, 1, first.text);
    // GitHub now holds the thread the first run posted, as the reviewer's and unresolved.
    const statePath = join(first.dir, "state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    const [posted] = state.comments;
    state.threads = [
      {
        isResolved: false,
        path: posted.path,
        line: posted.line,
        originalLine: posted.line,
        root: {
          nodes: [{ databaseId: posted.id, url: posted.html_url, body: posted.body, author: bot }],
        },
        recent: { nodes: [] },
      },
    ];
    writeFileSync(statePath, JSON.stringify(state));
    const again = publish(res, { again: first });
    assert.equal(again.code, 0, again.text);
    assert.deepEqual(HEADER.exec(report(again)).slice(1), ["fail", HEAD, "1"]);
    assert.ok(!report(again).includes("Still open from earlier reviews"), report(again));
    assert.ok(report(again).includes("**1 finding**: 1 blocking, 0 nits"));
  });

  it("counts a thread whose Verdict the reviewer left silent as settled, whatever the Verdict", () => {
    const addressed = {
      ...declined,
      body: "Handled.\n\n<!-- address-pr-review verdict=addressed -->",
    };
    const res = publish(empty, { threads: [thread(11, { replies: [addressed] })] });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(HEADER.exec(report(res)).slice(1), ["pass", HEAD, "0"]);
  });

  it("changes an existing thread's severity with one kit reply, after the report", () => {
    const entry = { axis: "correctness", severity: "nit", summary: "small", thread: threadUrl(11) };
    const res = publish({ ...empty, entries: [entry] }, { threads: [thread(11)] });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(HEADER.exec(report(res)).slice(1), ["pass", HEAD, "0"]);
    assert.deepEqual(
      res.writes.map((c) => c.path.replace(/^repos\/o\/r\//, "")),
      ["issues/7/comments", "pulls/7/comments/11/replies"],
    );
    assert.equal(
      replies(res)[0].input.body,
      "**The reviewer now rates this finding a Nit.**\n\n<!-- agent-kit-severity=nit -->",
    );
    // The same severity as the thread's posts nothing more.
    const same = publish(
      { ...empty, entries: [{ ...entry, severity: "blocking" }] },
      { threads: [thread(11)] },
    );
    assert.equal(replies(same).length, 0);
  });
});

describe("publish: a summary or note over its cap", () => {
  const CUT = "… [cut by Agent-kit]";
  /** A run of `char` cut to the cap: 500 characters in all, ending in the mark. */
  const cut = (char) => `${char.repeat(500 - CUT.length)}${CUT}`;

  it("shortens a note to the cap, with a mark, and publishes the rest", () => {
    const res = publish({
      ...empty,
      fixed: { spec: ["f".repeat(501)] },
      checked: { standards: ["c".repeat(2000), "short"] },
    });
    assert.equal(res.code, 0, res.text);
    const lines = report(res).split("\n");
    assert.ok(lines.includes(`- ${cut("f")}`), report(res));
    assert.ok(lines.includes(`- ${cut("c")}`), report(res));
    assert.ok(lines.includes("- short"), report(res));
  });

  it("shortens a summary the same way, and keeps the finding's body whole", () => {
    const res = publish({
      ...empty,
      entries: [finding("src/app.js", 2, { summary: "s".repeat(501), body: "b".repeat(600) })],
    });
    assert.equal(res.code, 0, res.text);
    assert.ok(report(res).includes(`— ${cut("s")}\n`), report(res));
    assert.equal(bodyOf(review(res).comments[0]), "b".repeat(600));
  });

  it("leaves a note at the cap as it is", () => {
    const res = publish({ ...empty, fixed: { spec: ["n".repeat(500)] } });
    assert.equal(res.code, 0, res.text);
    assert.ok(
      report(res)
        .split("\n")
        .includes(`- ${"n".repeat(500)}`),
      report(res),
    );
  });

  it("measures a note as the report shows it, its whitespace collapsed", () => {
    const res = publish({
      ...empty,
      fixed: { spec: [`${" ".repeat(500)}real text`, `x${" ".repeat(600)}y`] },
    });
    assert.equal(res.code, 0, res.text);
    const lines = report(res).split("\n");
    assert.ok(lines.includes("- real text"), report(res));
    assert.ok(lines.includes("- x y"), report(res));
  });

  it("does not split a character in two at the cut", () => {
    const keep = "n".repeat(500 - CUT.length - 1);
    const res = publish({ ...empty, fixed: { spec: [`${keep}${"😀".repeat(40)}`] } });
    assert.equal(res.code, 0, res.text);
    assert.ok(report(res).split("\n").includes(`- ${keep}${CUT}`), report(res));
  });

  /** The report's collapsed section of whole texts: its summary line and its list. */
  const wholeOf = (text) =>
    /\n<details>\n<summary>(.*)<\/summary>\n\n([\s\S]*?)\n\n<\/details>\n/.exec(text);

  it("keeps each shortened line's whole text in a collapsed section of the report", () => {
    const note = "n".repeat(600);
    const res = publish({
      ...empty,
      entries: [
        finding("src/app.js", 2, { summary: "s".repeat(501) }),
        { axis: "spec", severity: "nit", summary: "t".repeat(700), thread: threadUrl(11) },
      ],
      fixed: { spec: ["short", note] },
      checked: { standards: ["c".repeat(501)] },
    });
    assert.equal(res.code, 0, res.text);
    assert.ok(
      report(res)
        .split("\n")
        .includes(`- ${cut("n")}`),
      report(res),
    );
    const [, title, list] = wholeOf(report(res));
    assert.equal(title, "Full text of 4 shortened lines");
    assert.deepEqual(list.split("\n"), [
      `- Standards · Checked: ${"c".repeat(501)}`,
      `- Spec · [src/old.js:5](${threadUrl(11)}): ${"t".repeat(700)}`,
      `- Spec · Fixed: ${note}`,
      `- Correctness · [src/app.js:2](${threadUrl(100)}): ${"s".repeat(501)}`,
    ]);
  });

  it("has no such section when nothing was shortened", () => {
    const res = publish({ ...empty, fixed: { spec: ["n".repeat(500)] } });
    assert.equal(res.code, 0, res.text);
    assert.ok(!report(res).includes("<details>"), report(res));
  });

  it("neutralises the whole text too, so it cannot close the section or ping anyone", () => {
    const res = publish({
      ...empty,
      fixed: { spec: [`${"n".repeat(500)} </details> <!-- x --> @octocat`] },
    });
    assert.equal(res.code, 0, res.text);
    const [, , list] = wholeOf(report(res));
    assert.ok(list.endsWith(" &lt;/details> &lt;!-- x --> @\u200boctocat"), list);
    assert.equal(report(res).split("</details>").length, 2, report(res));
  });

  it("keeps the report's header readable when agent text names its marker", () => {
    const named = "see the agent-kit-review-thread marker";
    const res = publish({
      ...empty,
      entries: [finding("docs/agent-kit-review.md", 1, { summary: named })],
      checked: { spec: [`${"n".repeat(500)} ${named}`] },
    });
    assert.equal(res.code, 0, res.text);
    assert.ok(wholeOf(report(res)), report(res));
    assert.deepEqual(parseReviewHeader(report(res)), {
      result: "fail",
      head: HEAD,
      blocking: 1,
    });
  });

  it("leaves the section out, publishing the rest, when it would pass the report's cap", () => {
    const res = publish({
      ...empty,
      fixed: { spec: Array.from({ length: 40 }, () => "n".repeat(2000)) },
    });
    assert.equal(res.code, 0, res.text);
    assert.ok(
      report(res)
        .split("\n")
        .includes(`- ${cut("n")}`),
      report(res),
    );
    assert.ok(!report(res).includes("<details>"), report(res));
    assert.match(res.text, /::notice title=Full text left out::/);
  });
});

describe("publish: nothing is published", () => {
  const nothing = (res, why) => {
    assert.equal(res.code, 1, res.text);
    assert.deepEqual(res.writes, [], res.text);
    assert.match(res.text, /::error title=Review not published::/);
    if (why) assert.match(res.text, why);
  };
  const existing = (url) => ({ axis: "spec", severity: "blocking", summary: "s", thread: url });

  for (const [why, url, listed] of [
    ["not listed in the brief", threadUrl(11), []],
    ["resolved, so not an open one", threadUrl(12), [threadUrl(11)]],
    ["another author's, listed or not", threadUrl(13), [threadUrl(13)]],
    ["on another pull request", "https://github.com/o/r/pull/8#discussion_r11", undefined],
    ["no thread at all", threadUrl(999), [threadUrl(999)]],
  ]) {
    it(`for an existing entry naming a thread that is ${why}`, () => {
      nothing(
        publish(
          { ...empty, entries: [finding("src/app.js", 2), existing(url)] },
          { ...(listed ? { listed } : {}) },
        ),
        /open threads/,
      );
    });
  }

  it("for a reply naming a thread that is not one of the listed ones", () => {
    nothing(
      publish({ ...empty, replies: [{ thread: threadUrl(13), reply: "r" }] }),
      /open threads/,
    );
  });

  const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  for (const [why, result] of [
    ["entries", { ...empty, entries: many(101, () => finding("src/app.js", 2)) }],
    ["replies", { ...empty, replies: many(101, () => ({ thread: threadUrl(11), reply: "r" })) }],
    ["notes in a list", { ...empty, checked: { spec: many(51, () => "n") } }],
    ["a body", { ...empty, entries: [finding("a", 1, { body: "b".repeat(10_001) })] }],
    // Copied into the move note, a long path would pass GitHub's comment limit.
    ["a path", { ...empty, entries: [finding("p".repeat(1001), 1, { summary: "s", body: "b" })] }],
    ["a reply", { ...empty, replies: [{ thread: threadUrl(11), reply: "r".repeat(4001) }] }],
    ["the file", `${JSON.stringify(empty)}${" ".repeat(256 * 1024)}`],
    [
      "the report",
      {
        ...empty,
        fixed: Object.fromEntries(
          ["standards", "spec", "correctness"].map((a) => [a, many(50, () => "n".repeat(500))]),
        ),
      },
    ],
  ]) {
    it(`for a result over the cap on ${why}`, () => {
      nothing(publish(result), /cap/);
    });
  }

  for (const { name, result } of FIXTURES.invalid) {
    it(`for ${name}`, () => nothing(publish(result)));
  }

  it("moves a finding whose path is at its cap, the comment within GitHub's limit", () => {
    const res = publish({
      ...empty,
      entries: [finding("@".repeat(1000), 1, { summary: "s", body: "@a".repeat(5000) })],
    });
    assert.equal(res.code, 0, res.text);
    assert.ok(review(res).comments[0].body.length < 65536);
  });

  it("takes the shapes the Launcher takes, and no others", () => {
    for (const { result, name } of FIXTURES.valid) {
      assert.equal(invalidInLauncher(Buffer.from(JSON.stringify(result))), null, name);
      assert.equal(publish(result).code, 0, name);
    }
    for (const { result, name } of FIXTURES.invalid) {
      assert.ok(invalidInLauncher(Buffer.from(JSON.stringify(result))), name);
    }
  });

  it("names no text of the agent's in why", () => {
    const res = publish('{"entries": "::stop-commands::AGENT-TEXT"}');
    nothing(res);
    assert.doesNotMatch(res.text, /AGENT-TEXT/);
  });
});

describe("publish: whether it began to write", () => {
  const one = { ...empty, entries: [finding("src/app.js", 2)] };

  it("says so before its first write, even one GitHub refuses", () => {
    for (const options of [{}, { fail: "/reviews" }, { fail: "/issues/7/comments" }]) {
      const res = publish(one, options);
      assert.match(res.output, /^wrote=true$/m, res.text);
    }
    assert.match(publish(empty).output, /^wrote=true$/m);
  });

  it("says nothing of it when it refuses before writing", () => {
    for (const result of [
      "no JSON",
      { ...empty, replies: [{ thread: threadUrl(13), reply: "r" }] },
    ]) {
      const res = publish(result);
      assert.equal(res.code, 1, res.text);
      assert.deepEqual(res.writes, []);
      assert.equal(res.output, "");
    }
  });
});

describe("open-threads --list", () => {
  it("writes the urls of the reviewer's open threads, beside the brief's block", () => {
    const res = run((dir) => ["open-threads", "--pr", "7", "--list", join(dir, "listed.json")]);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(JSON.parse(readFileSync(join(res.dir, "listed.json"), "utf8")), [
      threadUrl(11),
    ]);
    assert.match(res.text, /untrusted_open_review_threads/);
  });
});

describe("status: the one kit-written comment of a run", () => {
  const shared = ["--harness", "codex", "--run-url", RUN_URL];

  it("is posted when the run starts, and its id handed on", () => {
    const res = run(() => ["status", "start", "--pr", "7", ...shared]);
    assert.equal(res.code, 0, res.text);
    assert.equal(res.output, "comment_id=777\n");
    assert.equal(
      res.writes[0].input.body,
      `**Agent-kit review** · harness \`codex\` · [run](${RUN_URL})\n\nStatus: running.`,
    );
  });

  for (const [published, code, outcome, wrote = ""] of [
    ["success", "0", /completed\. See the Review report/, "true"],
    ["failure", "0", /failed while publishing the review; part of it may be posted/, "true"],
    ["failure", "0", /failed: the review could not be published, and nothing was posted/],
    ["", "3", /stopped at a limit .* nothing was published/],
    ["", "1", /failed: nothing was published/],
    ["", "", /failed: nothing was published/],
  ]) {
    it(`is edited to the outcome (publish ${published || "skipped"}, exit ${code || "none"}, ${wrote ? "writes begun" : "no write"})`, () => {
      const res = run(() => [
        "status",
        "finish",
        "--comment",
        "777",
        ...shared,
        `--published=${published}`,
        `--stage-code=${code}`,
        `--wrote=${wrote}`,
      ]);
      assert.equal(res.code, 0, res.text);
      assert.equal(res.writes[0].method, "PATCH");
      assert.equal(res.writes[0].path, "repos/o/r/issues/comments/777");
      assert.match(res.writes[0].input.body, outcome);
    });
  }

  it("never fails the run when it cannot be posted", () => {
    const res = run(() => ["status", "start", "--pr", "7", ...shared], { fail: "/comments" });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.output, "");
    assert.match(res.text, /::notice title=No status comment::/);
  });

  it("refuses a harness that is none", () => {
    const res = run(() => [
      "status",
      "start",
      "--pr",
      "7",
      "--harness",
      "x`@y",
      "--run-url",
      RUN_URL,
    ]);
    assert.equal(res.code, 1, res.text);
    assert.deepEqual(res.writes, []);
  });
});
