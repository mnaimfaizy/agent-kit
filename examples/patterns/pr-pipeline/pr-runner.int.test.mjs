// Runs pr-runner.sh, adopted into a temp repository with a bare origin, through each
// exit path. git is recorded and handed to the real git; gh is a fake that answers.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  adoptRunner,
  fakeBinDir,
  isolatedGitEnv,
  realGit,
  runScript,
} from "../../../scripts/fake-bin-fixtures.mjs";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "pr-runner.sh");
const NAME = "scripts/pr";
const URL = "https://github.com/o/r/pull/7";
const JQ = 'if length > 0 then "\\(.[0].number)\\t\\(.[0].url)" else empty end';

function ghRules({ auth = 0, existing = "", login = "me" } = {}) {
  return [
    {
      args: "^auth status$",
      status: auth,
      stderr: auth ? "You are not logged into any GitHub hosts.\n" : "",
    },
    { args: "^pr list ", stdout: existing },
    { args: "^api user ", stdout: `${login}\n` },
    { args: "^api -X (PATCH|POST) ", stdout: "{}\n" },
    { args: "^pr create ", stdout: `${URL}\n` },
  ];
}

function setup({ gh = ghRules(), git = true, originHead = true } = {}) {
  const bin = fakeBinDir("pr-runner-");
  const env = isolatedGitEnv(bin.root);
  const origin = join(bin.root, "origin.git");
  const repo = join(bin.root, "repo");
  mkdirSync(repo);
  realGit(bin.root, env, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  const g = (...args) => realGit(repo, env, ...args);
  const commit = (name) => {
    writeFileSync(join(repo, `${name}.txt`), `${name}\n`);
    g("add", `${name}.txt`);
    g("commit", "--quiet", "-m", name);
    return g("rev-parse", "HEAD");
  };
  g("init", "--quiet", "--initial-branch=main");
  g("remote", "add", "origin", origin);
  const base = commit("base");
  g("push", "--quiet", "origin", "main");
  if (originHead) g("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  g("checkout", "--quiet", "-b", "feature");
  commit("work");

  if (git) bin.fake("git", [], { passthrough: true });
  if (gh) bin.fake("gh", gh);
  const allowlist = join(bin.root, "labels.txt");
  writeFileSync(allowlist, "# labels the drafter may choose\nbug\nenhancement\n");
  const script = adoptRunner(RUNNER, join(bin.root, "pr-runner.sh"), {
    RUNNER: NAME,
    LABEL_ALLOWLIST: allowlist,
  });
  const body = join(bin.root, "body.md");
  writeFileSync(body, "## Why\n\nBecause.\n\n## Merge risk\n\n**Reversible:** yes — one revert\n");

  const args = (more = []) => [
    "--title",
    "Add work",
    "--body-file",
    body,
    "--merge-base",
    base,
    ...more,
  ];
  const run = (argv, { only = false } = {}) =>
    runScript(script, argv, { cwd: repo, env, path: bin.path({ only }) });
  return { bin, repo, origin, env, g, commit, base, body, allowlist, args, run };
}

const remoteHead = (t, branch) =>
  realGit(t.origin, t.env, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);

/** The git calls up to and including the merge-base proof, for base `main` found from origin/HEAD. */
const PROOF = (t) => [
  ["branch", "--show-current"],
  ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
  ["merge-base", "origin/main", "HEAD"],
  ["rev-list", `${t.base}..HEAD`],
];
const REMOTE_CHECK = [
  ["fetch", "--quiet", "origin", "feature"],
  ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/feature"],
];
const PR_LIST = [
  "pr",
  "list",
  "--head",
  "feature",
  "--base",
  "main",
  "--state",
  "open",
  "--json",
  "number,url",
  "--jq",
  JQ,
];

describe("pr-runner.sh", { skip: process.platform === "win32" }, () => {
  it("pushes a new branch and creates the pull request with labels, reviewers and --draft", () => {
    const t = setup();
    const r = t.run(t.args(["--label", "bug", "--reviewer", "octocat", "--draft"]));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trimEnd().split("\n").at(-1), URL, "the URL is the last line printed");
    assert.deepEqual(t.bin.calls("git"), [
      ...PROOF(t),
      ...REMOTE_CHECK,
      ["push", "--set-upstream", "origin", "HEAD:feature"],
    ]);
    assert.deepEqual(t.bin.calls("gh"), [
      ["auth", "status"],
      PR_LIST,
      [
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        "feature",
        "--title",
        "Add work",
        "--body-file",
        t.body,
        "--assignee",
        "@me",
        "--draft",
        "--label",
        "bug",
        "--reviewer",
        "octocat",
      ],
    ]);
    assert.equal(remoteHead(t, "feature"), t.g("rev-parse", "HEAD"));
  });

  it("uses the default base when the remote names none", () => {
    const t = setup({ originHead: false });
    const r = t.run(t.args());
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.bin.calls("git").slice(0, 3), PROOF(t).slice(0, 3));
    assert.deepEqual(t.bin.calls("gh").at(-1).slice(0, 4), ["pr", "create", "--base", "main"]);
  });

  it("pushes only the new commits of a branch that is already on the remote", () => {
    const t = setup();
    t.g("push", "--quiet", "origin", "feature");
    t.commit("more");
    const r = t.run(t.args());
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.bin.calls("git").slice(4), [
      ...REMOTE_CHECK,
      ["rev-list", "--left-right", "--count", "refs/remotes/origin/feature...HEAD"],
      ["push", "origin", "HEAD:feature"],
    ]);
    assert.equal(remoteHead(t, "feature"), t.g("rev-parse", "HEAD"));
  });

  it("pushes nothing when the remote branch is already up to date", () => {
    const t = setup();
    t.g("push", "--quiet", "origin", "feature");
    const r = t.run(t.args());
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.bin.calls("git").slice(4), [
      ...REMOTE_CHECK,
      ["rev-list", "--left-right", "--count", "refs/remotes/origin/feature...HEAD"],
    ]);
  });

  it("force-pushes a rebased branch with --force-with-lease pinned to the remote commit", () => {
    const t = setup();
    t.g("push", "--quiet", "origin", "feature");
    const old = remoteHead(t, "feature");
    t.g("commit", "--quiet", "--amend", "-m", "work, reworded");
    const r = t.run(t.args(["--force-with-lease"]));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(t.bin.calls("git").slice(-3), [
      ["rev-list", "--left-right", "--count", "refs/remotes/origin/feature...HEAD"],
      ["rev-parse", "refs/remotes/origin/feature"],
      ["push", `--force-with-lease=feature:${old}`, "origin", "HEAD:feature"],
    ]);
    assert.equal(remoteHead(t, "feature"), t.g("rev-parse", "HEAD"));
  });

  it("updates the open pull request for the branch through REST, and prints its URL", () => {
    const t = setup({ gh: ghRules({ existing: `7\t${URL}\n` }) });
    const r = t.run(t.args(["--label", "bug", "--label", "enhancement", "--reviewer", "octocat"]));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trimEnd().split("\n").at(-1), URL, "the URL is the last line printed");
    assert.deepEqual(t.bin.calls("gh"), [
      ["auth", "status"],
      PR_LIST,
      [
        "api",
        "-X",
        "PATCH",
        "repos/{owner}/{repo}/pulls/7",
        "-f",
        "title=Add work",
        "-F",
        `body=@${t.body}`,
      ],
      ["api", "user", "--jq", ".login"],
      ["api", "-X", "POST", "repos/{owner}/{repo}/issues/7/assignees", "-f", "assignees[]=me"],
      [
        "api",
        "-X",
        "POST",
        "repos/{owner}/{repo}/issues/7/labels",
        "-f",
        "labels[]=bug",
        "-f",
        "labels[]=enhancement",
      ],
      [
        "api",
        "-X",
        "POST",
        "repos/{owner}/{repo}/pulls/7/requested_reviewers",
        "-f",
        "reviewers[]=octocat",
      ],
    ]);
  });

  it("updates an open pull request without labels or reviewers when none are given", () => {
    const t = setup({ gh: ghRules({ existing: `7\t${URL}\n` }) });
    const r = t.run(t.args());
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      t.bin.calls("gh").map((c) => c.slice(0, 4).join(" ")),
      [
        "auth status",
        "pr list --head feature",
        "api -X PATCH repos/{owner}/{repo}/pulls/7",
        "api user --jq .login",
        "api -X POST repos/{owner}/{repo}/issues/7/assignees",
      ],
    );
  });

  /** A refusal: exit 1, the one message, no push and no pull request call. */
  function assertRefused(t, r, message) {
    assert.equal(r.status, 1, r.stdout);
    assert.equal(r.stdout, "");
    assert.ok(
      r.stderr.endsWith(`pr-runner: ${message}\n`),
      `expected the message ${JSON.stringify(message)}, got ${JSON.stringify(r.stderr)}`,
    );
    assert.ok(!t.bin.calls("git").some(([cmd]) => cmd === "push"), "nothing is pushed");
    assert.ok(
      !t.bin.calls("gh").some(([cmd]) => cmd === "pr" || cmd === "api"),
      "no pull request is read or written",
    );
    assert.equal(
      realGit(t.origin, t.env, "branch", "--list", "feature"),
      "",
      "origin has no feature branch",
    );
  }

  const argumentRefusals = [
    ["an unknown argument", (t) => [...t.args(), "--no-verify"], "unknown argument: --no-verify"],
    ["no title", (t) => t.args().slice(2), "--title is required."],
    [
      "no body file",
      (t) => t.args().filter((a, i, all) => a !== "--body-file" && all[i - 1] !== "--body-file"),
      "--body-file is required and must be readable.",
    ],
    [
      "an unreadable body file",
      (t) => ["--title", "T", "--body-file", join(t.repo, "nope.md"), "--merge-base", t.base],
      "--body-file is required and must be readable.",
    ],
    [
      "no merge base",
      (t) => t.args().slice(0, 4),
      "--merge-base is required: pass the MERGE-BASE: SHA from the draft. A draft without one was not read from the branch.",
    ],
  ];
  for (const [name, argv, message] of argumentRefusals) {
    it(`refuses ${name} before calling gh or git`, () => {
      const t = setup();
      const r = t.run(argv(t));
      assertRefused(t, r, message);
      assert.deepEqual(t.bin.calls(), []);
    });
  }

  it("refuses when gh is not installed, and says so", () => {
    const t = setup({ gh: null });
    t.bin.link("bash");
    const r = t.run(t.args(), { only: true });
    assertRefused(t, r, `gh is not installed. Install the GitHub CLI, then run ${NAME} again.`);
    assert.deepEqual(t.bin.calls(), []);
  });

  it("refuses when gh is not authenticated", () => {
    const t = setup({ gh: ghRules({ auth: 1 }) });
    const r = t.run(t.args());
    assertRefused(t, r, `gh is not authenticated. Run gh auth login, then ${NAME} again.`);
    assert.deepEqual(t.bin.calls(), [["gh", "auth", "status"]]);
  });

  it("refuses a detached HEAD", () => {
    const t = setup();
    t.g("checkout", "--quiet", "--detach");
    const r = t.run(t.args());
    assertRefused(t, r, "not on a branch.");
    assert.deepEqual(t.bin.calls("git"), [["branch", "--show-current"]]);
  });

  it("refuses to open a pull request from the base branch", () => {
    const t = setup();
    t.g("checkout", "--quiet", "main");
    const r = t.run(t.args());
    assertRefused(t, r, "refusing to open a pull request from the base branch 'main'.");
    assert.deepEqual(t.bin.calls("git"), PROOF(t).slice(0, 2));
  });

  it("refuses when the merge base with the base branch cannot be computed", () => {
    const t = setup();
    const r = t.run(t.args(["--base", "release"]));
    assertRefused(
      t,
      r,
      `cannot compute the merge base with 'release'. Fetch it with history, then ${NAME} again.`,
    );
    assert.deepEqual(t.bin.calls("git"), [
      ["branch", "--show-current"],
      ["merge-base", "origin/release", "HEAD"],
      ["merge-base", "release", "HEAD"],
    ]);
  });

  it("refuses an abbreviated merge base", () => {
    const t = setup();
    const short = t.base.slice(0, 12);
    const r = t.run(["--title", "T", "--body-file", t.body, "--merge-base", short]);
    assertRefused(
      t,
      r,
      `--merge-base '${short}' is not the full 40-character SHA git merge-base prints.`,
    );
  });

  it("accepts the merge base in upper case", () => {
    const t = setup();
    const r = t.run(["--title", "T", "--body-file", t.body, "--merge-base", t.base.toUpperCase()]);
    assert.equal(r.status, 0, r.stderr);
  });

  it("refuses a merge base that is not this branch's", () => {
    const t = setup();
    const other = t.g("rev-parse", "HEAD");
    const r = t.run(["--title", "T", "--body-file", t.body, "--merge-base", other]);
    assertRefused(
      t,
      r,
      `--merge-base ${other} does not match this branch's merge base ${t.base}. The draft describes another branch, or was written without inspecting it. Draft again.`,
    );
    assert.deepEqual(t.bin.calls("git"), PROOF(t).slice(0, 3));
  });

  it("refuses a branch with no commits beyond the base", () => {
    const t = setup();
    t.g("checkout", "--quiet", "-b", "empty", "main");
    const r = t.run(t.args());
    assertRefused(t, r, "no commits between 'main' and 'empty'.");
  });

  it("refuses a body without a readable Reversible line", () => {
    const t = setup();
    writeFileSync(t.body, "## Merge risk\n\nReversible: probably\n");
    const r = t.run(t.args());
    assertRefused(
      t,
      r,
      "the body has no readable '**Reversible:** yes|no' line. Send the draft back to the drafter with this message.",
    );
    assert.deepEqual(t.bin.calls("git"), PROOF(t));
  });

  it("refuses a label that is not on the allowlist, comment lines included", () => {
    const t = setup();
    const r = t.run(t.args(["--label", "bug", "--label", "# labels the drafter may choose"]));
    assertRefused(
      t,
      r,
      `'# labels the drafter may choose' is not on the label allowlist ${t.allowlist}.`,
    );
  });

  it("refuses labels when the allowlist cannot be read", () => {
    const t = setup();
    const missing = join(t.repo, "missing-labels.txt");
    adoptRunner(RUNNER, join(t.bin.root, "pr-runner.sh"), {
      RUNNER: NAME,
      LABEL_ALLOWLIST: missing,
    });
    const r = t.run(t.args(["--label", "bug"]));
    assertRefused(t, r, `cannot read the label allowlist ${missing}.`);
  });

  it("refuses a diverged remote branch without --force-with-lease", () => {
    const t = setup();
    t.g("push", "--quiet", "origin", "feature");
    const old = remoteHead(t, "feature");
    t.g("commit", "--quiet", "--amend", "-m", "work, reworded");
    const r = t.run(t.args());
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `pr-runner: origin/feature has commits this branch does not. After a rebase, run ${NAME} again with --force-with-lease. Never force-push.\n`,
    );
    assert.ok(!t.bin.calls("git").some(([cmd]) => cmd === "push"));
    assert.equal(remoteHead(t, "feature"), old);
    assert.deepEqual(t.bin.calls("gh"), [["auth", "status"]]);
  });

  it("refuses when the remote branch is ahead", () => {
    const t = setup();
    t.commit("more");
    t.g("push", "--quiet", "origin", "feature");
    t.g("reset", "--quiet", "--hard", "HEAD~1");
    const r = t.run(t.args());
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      "pr-runner: origin/feature is ahead of this branch. Pull or rebase first.\n",
    );
    assert.ok(!t.bin.calls("git").some(([cmd]) => cmd === "push"));
    assert.deepEqual(t.bin.calls("gh"), [["auth", "status"]]);
  });
});
