// Contract for the weekly audit's tickets, with `gh` faked.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fileTickets } from "../../../skills/comment-audit/tickets.mjs";
import { makeRepo } from "./make-repo.mjs";

const CONFIG = "rules:\n  references:\n    severity: fail\n  restates-name:\n    severity: warn\n";

/** A repository on GitHub: its labels, and the open issues the workflow's bot opened. */
function makeGitHub({ labels = ["needs-triage"], issues = [] } = {}) {
  const calls = [];
  const state = { labels: [...labels], issues: [...issues] };
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  const gh = (args, stdin) => {
    calls.push(args);
    const flag = (name) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []));
    const command = args.slice(0, 2).join(" ");
    if (command === "label list") return ok(JSON.stringify(state.labels.map((name) => ({ name }))));
    if (command === "label create") {
      state.labels.push(args[2]);
      return ok();
    }
    if (command === "issue list") {
      assert.deepEqual(flag("--author"), ["app/github-actions"]);
      assert.deepEqual(flag("--state"), ["open"]);
      return ok(JSON.stringify(state.issues));
    }
    if (command === "issue create") {
      const issue = { title: flag("--title")[0], body: stdin, labels: flag("--label") };
      state.issues.push(issue);
      return ok(`https://github.test/issues/${state.issues.length}\n`);
    }
    return { status: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
  };
  const created = () => state.issues.slice(issues.length);
  const titles = () => created().map((issue) => issue.title);
  return { gh, calls, state, created, titles };
}

function run(files, github = makeGitHub(), options = {}) {
  const repo = makeRepo(files);
  const log = [];
  fileTickets({ repoDir: repo.dir, gh: github.gh, log: (line) => log.push(line), ...options });
  return { github, repo, log: log.join("\n") };
}

/** A file with `count` comments the `references` rule flags. */
const flagged = (count = 1) => "x();\n// See #7.\n".repeat(count);

const filesIn = (folder, count, lines = 1) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `${folder}/f${String(i + 1).padStart(2, "0")}.mjs`,
      flagged(lines),
    ]),
  );

/** The files a ticket's body lists a comment in. */
const listed = (issue) => [...new Set(issue.body.match(/^\S+\.mjs(?=:\d+ )/gm))];

describe("no config", () => {
  it("makes the command exit 0 and say so", () => {
    const { code, output } = makeRepo({ "src/a.mjs": flagged() }).run("tickets.mjs");
    assert.equal(code, 0, output);
    assert.match(output, /no comment-audit config, so no ticket is filed/);
  });

  it("files nothing and never calls GitHub", () => {
    const { github, log } = run({ "src/a.mjs": flagged() });
    assert.deepEqual(github.calls, []);
    assert.match(log, /no comment-audit config/);
  });

  it("refuses a broken config before calling GitHub", () => {
    const github = makeGitHub();
    assert.throws(() => run({ "comment-audit.config.yml": "rulez:\n" }, github), /unknown key/);
    assert.deepEqual(github.calls, []);
  });
});

describe("one ticket per area", () => {
  it("files a ticket per folder, largest first, with both labels", () => {
    const { github } = run({
      "comment-audit.config.yml": CONFIG,
      "lib/a.mjs": flagged(1),
      "src/b.mjs": flagged(3),
      "src/clean.mjs": "x();\n",
      "top.mjs": flagged(2),
    });
    assert.deepEqual(github.titles(), [
      "Comment audit: src",
      "Comment audit: .",
      "Comment audit: lib",
    ]);
    for (const issue of github.created())
      assert.deepEqual(issue.labels, ["comment-audit", "needs-triage"]);
    assert.deepEqual(listed(github.created()[0]), ["src/b.mjs"]);
  });

  it("files nothing and creates no label when nothing is flagged", () => {
    const { github, log } = run({ "comment-audit.config.yml": CONFIG, "src/a.mjs": "x();\n" });
    assert.deepEqual(github.calls, []);
    assert.match(log, /nothing flagged/);
  });

  it("leaves out the folders the caller says to skip", () => {
    const files = {
      "comment-audit.config.yml": CONFIG,
      "vendored/tool/a.mjs": flagged(),
      "vendored-not/a.mjs": flagged(),
    };
    const { github } = run(files, makeGitHub(), { skip: ["vendored/"] });
    assert.deepEqual(github.titles(), ["Comment audit: vendored-not"]);
  });

  it("ranks by flagged lines, counting a line once and no candidate", () => {
    const config = [
      "rules:",
      "  references:",
      "    severity: fail",
      "  history:",
      "    severity: fail",
      "  restates-name:",
      "    severity: warn",
      "",
    ].join("\n");
    const { github } = run({
      "comment-audit.config.yml": config,
      // One line that two rules flag.
      "a/x.mjs": "x();\n// previously #7\n",
      "b/x.mjs": flagged(2),
      "c/x.mjs": "// load user\nfunction loadUser() {}\n".repeat(5),
    });
    assert.deepEqual(github.titles(), ["Comment audit: b", "Comment audit: a", "Comment audit: c"]);
  });

  it("leaves out excluded files", () => {
    const { github } = run({
      "comment-audit.config.yml": `exclude:\n  - gen/**\n${CONFIG}`,
      "gen/a.mjs": flagged(),
    });
    assert.deepEqual(github.titles(), []);
  });
});

describe("the per-area cap", () => {
  it("splits a folder of more than 10 files into parts", () => {
    const { github } = run({ "comment-audit.config.yml": CONFIG, ...filesIn("src", 23) });
    assert.deepEqual(github.titles(), [
      "Comment audit: src (part 1)",
      "Comment audit: src (part 2)",
      "Comment audit: src (part 3)",
    ]);
    assert.deepEqual(
      github.created().map((issue) => listed(issue).length),
      [10, 10, 3],
    );
  });

  it("splits a folder past 300 flagged lines", () => {
    const { github } = run({ "comment-audit.config.yml": CONFIG, ...filesIn("src", 3, 150) });
    assert.deepEqual(github.titles(), [
      "Comment audit: src (part 1)",
      "Comment audit: src (part 2)",
    ]);
    assert.deepEqual(listed(github.created()[0]), ["src/f01.mjs", "src/f02.mjs"]);
  });

  it("gives a file past 300 lines a ticket of its own, and keeps the body postable", () => {
    const { github } = run({ "comment-audit.config.yml": CONFIG, "src/big.mjs": flagged(3000) });
    assert.deepEqual(github.titles(), ["Comment audit: src"]);
    const [{ body }] = github.created();
    assert.ok(body.length < 65_536, `body is ${body.length} characters`);
    assert.match(body, /\d+ more not listed/);
  });
});

describe("the per-run cap", () => {
  const folders = Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [`d${i}/a.mjs`, flagged()]),
  );

  it("files at most 5 tickets by default", () => {
    const { github, log } = run({ "comment-audit.config.yml": CONFIG, ...folders });
    assert.equal(github.created().length, 5);
    assert.match(log, /3 more areas wait/);
  });

  it("takes the cap from max_tickets_per_run", () => {
    const { github } = run({
      "comment-audit.config.yml": `max_tickets_per_run: 2\n${CONFIG}`,
      ...folders,
    });
    assert.equal(github.created().length, 2);
  });
});

describe("areas with an open ticket", () => {
  it("files no duplicate on a second run, and moves on to the next areas", () => {
    const files = {
      "comment-audit.config.yml": `max_tickets_per_run: 2\n${CONFIG}`,
      "a/x.mjs": flagged(),
      "b/x.mjs": flagged(),
      "c/x.mjs": flagged(),
    };
    const github = makeGitHub();
    run(files, github);
    run(files, github);
    run(files, github);
    assert.deepEqual(github.titles(), ["Comment audit: a", "Comment audit: b", "Comment audit: c"]);
  });

  it("skips a folder whose whole-folder ticket is open, even once it has grown", () => {
    const github = makeGitHub({ issues: [{ title: "Comment audit: src", body: "" }] });
    run({ "comment-audit.config.yml": CONFIG, ...filesIn("src", 12) }, github);
    assert.deepEqual(github.titles(), []);
  });

  it("matches the title exactly", () => {
    const github = makeGitHub({ issues: [{ title: "Comment audit: src/deep", body: "" }] });
    run({ "comment-audit.config.yml": CONFIG, "src/a.mjs": flagged() }, github);
    assert.deepEqual(github.titles(), ["Comment audit: src"]);
  });

  it("never gives a file to two open parts when the parts shift", () => {
    const github = makeGitHub();
    const config = { "comment-audit.config.yml": CONFIG };
    run({ ...config, ...filesIn("src", 23) }, github);
    // Part 1's ticket is closed with its files cleaned up, and new files arrive.
    github.state.issues.splice(0, 1);
    const later = filesIn("src", 25);
    for (const path of Object.keys(later).slice(0, 10)) delete later[path];
    run({ ...config, ...later }, github);
    const added = github.state.issues.at(-1);
    assert.equal(added.title, "Comment audit: src (part 1)");
    assert.deepEqual(listed(added), ["src/f24.mjs", "src/f25.mjs"]);
    assert.equal(github.state.issues.length, 3);
  });

  it("skips a folder when an open part no longer says which files it covers", () => {
    const github = makeGitHub({
      issues: [{ title: "Comment audit: src (part 1)", body: "edited" }],
    });
    run({ "comment-audit.config.yml": CONFIG, ...filesIn("src", 12) }, github);
    assert.deepEqual(github.titles(), []);
  });
});

describe("labels", () => {
  const files = { "comment-audit.config.yml": CONFIG, "src/a.mjs": flagged() };

  it("creates comment-audit only when it is missing", () => {
    const first = run(files).github;
    assert.ok(first.state.labels.includes("comment-audit"));
    const has = makeGitHub({ labels: ["needs-triage", "Comment-Audit"] });
    run(files, has);
    assert.ok(!has.calls.some((args) => args[1] === "create" && args[0] === "label"));
  });

  it("uses the repository's own triage label", () => {
    const github = makeGitHub({ labels: ["triage: new"] });
    run(files, github, { triageLabel: "triage: new" });
    assert.deepEqual(github.created()[0].labels, ["comment-audit", "triage: new"]);
  });

  it("stops before filing when the triage label does not exist", () => {
    const github = makeGitHub({ labels: [] });
    assert.throws(() => run(files, github), /no label "needs-triage"/);
    assert.deepEqual(github.titles(), []);
  });

  for (const label of ["ready-for-agent", "factory:queued", "Ready-For-Agent"])
    it(`never adds ${label}`, () => {
      const github = makeGitHub({ labels: [label] });
      assert.throws(() => run(files, github, { triageLabel: label }), /never queues/);
      assert.deepEqual(github.calls, []);
    });

  it("reports what gh said when it fails", () => {
    const gh = () => ({ status: 1, stdout: "", stderr: "HTTP 403" });
    assert.throws(() => run(files, { gh }), /gh label list failed: HTTP 403/);
  });
});

describe("the ticket body", () => {
  const { github } = run({
    "comment-audit.config.yml": CONFIG,
    "src/a.mjs": "x();\n// See #7, @octocat, [here](https://evil.test).\n",
    "src/b.mjs": "x();\n// load user\nfunction loadUser() {}\n",
  });
  const [{ body }] = github.created();

  it("lists each comment with its place, rule and whether it is a candidate", () => {
    assert.match(body, /^src\/a\.mjs:2 {2}references {2}finding$/m);
    assert.match(body, /^src\/b\.mjs:2 {2}restates-name {2}candidate$/m);
  });

  it("states the rule, the ledger commands, the allowed path and one pull request", () => {
    assert.match(body, /Reason comment/);
    assert.match(body, /ledger\.mjs' add <path>:<line> --reason/);
    assert.match(body, /ledger\.mjs' prune/);
    assert.match(body, /only the rows for the allowed path/i);
    assert.match(body, /Allowed path/);
    assert.match(body, /^src$/m);
    assert.match(body, /one pull request/i);
  });

  it("holds none of the comment's own text", () => {
    assert.doesNotMatch(body, /octocat|evil\.test/);
  });

  it("gives the shell a folder name as one literal word", () => {
    const [issue] = run({
      "comment-audit.config.yml": CONFIG,
      "it's $(id)/a.mjs": flagged(),
    }).github.created();
    assert.ok(issue.body.includes(`audit.mjs' 'it'\\''s $(id)'\n`), issue.body);
  });

  it("keeps a hostile file name inside the code fence", () => {
    const hostile = "src/```@octocat [x](y).mjs";
    const [issue] = run({
      "comment-audit.config.yml": CONFIG,
      [hostile]: flagged(),
    }).github.created();
    const outside = issue.body.replace(/^(`{3,})[^\n]*\n[\s\S]*?\n\1$/gm, "");
    assert.doesNotMatch(outside, /octocat|\[x\]/);
    assert.match(issue.body, /^````/m);
  });
});
