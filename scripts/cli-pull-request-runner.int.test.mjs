// The pull request runner and its two entry points (ADR 0050), over a real git
// repository with a bare origin and a fake `gh`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { runOpenPr } from "../cli/src/pull-request/command.mjs";
import { readState } from "../cli/src/pull-request/refresh.mjs";
import { renderStageResult } from "../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";

const BODY = [
  "## Why\n\nw\n",
  "## Summary\n\ns\n",
  "## Changes\n\nc\n",
  "## Issues\n\nCloses #1\n",
  "## Test plan\n\nt\n",
  "## Merge risk\n\n**Reversible:** yes — a revert undoes it.\n",
].join("\n");

const made = [];
afterEach(() => {
  while (made.length) rmSync(made.pop(), { recursive: true, force: true });
});

function gitIn(cwd) {
  return (args) => {
    const r = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
}

/** A clone on branch `feat/x`, one commit ahead of origin's main. */
function repository({ config, push = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agent-kit-pr-"));
  made.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  mkdirSync(work);
  const git = gitIn(work);
  const must = (...args) => {
    const r = git(args);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (name) => {
    writeFileSync(join(work, name), name);
    must("add", "-A");
    must("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", name);
    return must("rev-parse", "HEAD");
  };
  gitIn(root)(["init", "-q", "--bare", "-b", "main", origin]);
  must("init", "-q", "-b", "main");
  must("remote", "add", "origin", origin);
  if (config !== undefined) {
    mkdirSync(join(work, ".github", "agent-kit"), { recursive: true });
    writeFileSync(join(work, ".github", "agent-kit", "pull-request.yml"), config);
  }
  const base = commit("base");
  must("push", "-q", "origin", "main");
  must("switch", "-q", "-c", "feat/x");
  const head = commit("change");
  if (push) must("push", "-q", "origin", "feat/x");
  const remoteHead = () =>
    gitIn(origin)(["rev-parse", "--verify", "-q", "refs/heads/feat/x"]).stdout.trim();
  return { work, git, must, commit, base, head, remoteHead };
}

function fakeGh({ existing = [], fail = "" } = {}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input: input === undefined ? undefined : JSON.parse(input) });
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
    if (fail && path.endsWith(fail)) return { status: 1, stdout: "", stderr: "HTTP 422: nope" };
    if (args[0] === "repo") return { status: 0, stdout: "o/r\n", stderr: "" };
    if (path.includes("/pulls?")) return ok(existing);
    return ok({ number: 9, html_url: "https://github.com/o/r/pull/9" });
  };
  const writes = () => calls.filter((c) => c.input !== undefined);
  return { gh, calls, writes };
}

function run(repo, args = [], { gh = fakeGh(), body = BODY, mergeBase = repo.base } = {}) {
  const out = [];
  const err = [];
  const outputs = [];
  writeFileSync(join(repo.work, "..", "body.md"), body);
  const code = runOpenPr({
    gh: gh.gh,
    git: repo.git,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      "--title",
      "feat: x",
      "--body-file",
      join(repo.work, "..", "body.md"),
      "--merge-base",
      mergeBase,
      "--base",
      "main",
      ...args,
    ],
    readFile: (path) => {
      try {
        return statSync(path).isFile() ? readFileSync(path) : null;
      } catch {
        return null;
      }
    },
    appendOutput: (l) => outputs.push(l),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n"), outputs, gh };
}

test("it pushes the branch, opens the pull request and reports it", () => {
  const repo = repository();
  const r = run(repo, ["--draft"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(repo.remoteHead(), repo.head);
  assert.deepEqual(
    r.gh.writes().map((c) => c.input),
    [{ title: "feat: x", body: BODY, head: "feat/x", base: "main", draft: true }],
  );
  assert.deepEqual(r.outputs, ["number=9", "url=https://github.com/o/r/pull/9"]);
  assert.match(r.out, /pull\/9/);
});

test("it requests no reviewer and sets no label unless asked", () => {
  const r = run(repository());
  assert.equal(r.gh.writes().length, 1);
});

test("a merge base that is not this branch's is refused before anything is pushed", () => {
  const repo = repository();
  const r = run(repo, [], { mergeBase: repo.head });
  assert.equal(r.code, 1);
  assert.match(r.err, /merge base/);
  assert.equal(repo.remoteHead(), "");
  assert.equal(r.gh.calls.length, 0);
});

test("a stale merge base is refused: origin's base is fetched first", () => {
  const repo = repository();
  repo.must("switch", "-q", "main");
  const newer = repo.commit("newer");
  repo.must("push", "-q", "origin", "main");
  repo.must("update-ref", "refs/remotes/origin/main", repo.base);
  repo.must("switch", "-q", "feat/x");
  repo.must("-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", newer);
  const r = run(repo);
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(newer));
});

test("an abbreviated merge base is refused", () => {
  const repo = repository();
  const r = run(repo, [], { mergeBase: repo.base.slice(0, 12) });
  assert.equal(r.code, 1);
  assert.match(r.err, /40/);
});

test("a body the checker refuses opens nothing", () => {
  const repo = repository();
  const r = run(repo, [], { body: "## Why\n\nonly\n" });
  assert.equal(r.code, 1);
  assert.match(r.err, /Merge risk/);
  assert.equal(r.gh.calls.length, 0);
  assert.equal(repo.remoteHead(), "");
});

test("with no config file every label is refused", () => {
  const repo = repository();
  const r = run(repo, ["--label", "bug"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /"bug".*pull-request\.yml/);
  assert.equal(r.gh.calls.length, 0);
});

test("a malformed config stops only a run that asks for a label", () => {
  const repo = repository({ config: "labels: [bug]\n" });
  const refused = run(repo, ["--label", "bug"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /pull-request\.yml/);
  assert.equal(refused.gh.calls.length, 0);
  const r = run(repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.gh.writes().length, 1);
});

test("a label outside the allowlist is refused, one on it is set", () => {
  const repo = repository({ config: "labels:\n  - bug\n" });
  const refused = run(repo, ["--label", "bug", "--label", "agent:review"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /agent:review/);
  assert.equal(refused.gh.calls.length, 0);
  const r = run(repo, ["--label", "bug", "--reviewer", "octocat"]);
  assert.equal(r.code, 0, r.err);
  const [, labels, reviewers] = r.gh.writes();
  assert.deepEqual(labels.input, { labels: ["bug"] });
  assert.ok(labels.args.includes("repos/o/r/issues/9/labels"));
  assert.deepEqual(reviewers.input, { reviewers: ["octocat"] });
});

test("an open pull request for the branch is updated, not opened twice", () => {
  const gh = fakeGh({ existing: [{ number: 9, html_url: "https://github.com/o/r/pull/9" }] });
  const r = run(repository(), [], { gh });
  assert.equal(r.code, 0, r.err);
  const [write] = r.gh.writes();
  assert.ok(write.args.includes("PATCH") && write.args.includes("repos/o/r/pulls/9"));
  assert.deepEqual(write.input, { title: "feat: x", body: BODY });
});

test("a rewritten branch is pushed only with --force-with-lease", () => {
  const repo = repository({ push: true });
  repo.must("reset", "-q", "--hard", repo.base);
  const rewritten = repo.commit("rewritten");
  const refused = run(repo);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /--force-with-lease/);
  assert.equal(repo.remoteHead(), repo.head);
  const r = run(repo, ["--force-with-lease"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(repo.remoteHead(), rewritten);
});

test("a branch behind its remote is refused", () => {
  const repo = repository();
  repo.commit("more");
  repo.must("push", "-q", "origin", "feat/x");
  repo.must("reset", "-q", "--hard", repo.head);
  const r = run(repo, ["--force-with-lease"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /ahead/);
});

test("--head opens from a pushed branch and pushes nothing", () => {
  const repo = repository({ push: true });
  repo.must("switch", "-q", "main");
  repo.must("fetch", "-q", "origin");
  const r = run(repo, ["--head", "feat/x"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.gh.writes()[0].input.head, "feat/x");
});

test("the base branch and a branch with no commits are refused", () => {
  const repo = repository();
  repo.must("switch", "-q", "main");
  assert.match(run(repo).err, /base branch/);
  repo.must("switch", "-q", "-c", "empty");
  assert.match(run(repo).err, /no commit/);
});

test("a refusal by GitHub is exit 1 and says what gh said", () => {
  const r = run(repository(), [], { gh: fakeGh({ fail: "/pulls" }) });
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 422/);
});

test("a missing or unknown option is a usage error", () => {
  const err = [];
  const code = runOpenPr({
    args: ["--title", "t"],
    env: {},
    err: (l) => err.push(l),
  });
  assert.equal(code, 2);
  assert.equal(runOpenPr({ args: ["--bogus"], env: {}, err: () => {} }), 2);
});

test("the bundle runs open-pr", () => {
  const bundle = fileURLToPath(new URL("../.github/agent-factory/sweep.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [bundle, "open-pr"], { encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /open-pr: --title/);
});

async function cli(repo, args, gh = fakeGh()) {
  const out = [];
  const err = [];
  const code = await main(args, {
    cwd: repo.work,
    env: {},
    runner: (cmd, argv) => {
      if (cmd === "git") return repo.git(argv);
      const at = argv.indexOf("--input");
      // The runner has no stdin, so the request body arrives as a file.
      return gh.gh(argv, at === -1 ? undefined : readFileSync(argv[at + 1], "utf8"));
    },
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n"), gh };
}

test("agent-kit pr open runs the same runner, with paths from its folder", async () => {
  const repo = repository({ config: "labels:\n  - bug\n  - documentation\n" });
  writeFileSync(join(repo.work, "..", "body.md"), BODY);
  const r = await cli(repo, [
    ...["pr", "open", "--title", "feat: x", "--body-file", "../body.md"],
    ...["--merge-base", repo.base, "--label", "bug", "--label", "documentation", "--draft"],
  ]);
  assert.equal(r.code, 0, r.err);
  const [create, labels] = r.gh.writes();
  assert.equal(create.input.draft, true);
  assert.equal(create.input.base, "main");
  assert.deepEqual(labels.input, { labels: ["bug", "documentation"] });
  assert.ok(
    r.gh.calls.some((c) => c.args[0] === "repo"),
    "the repository is gh's own",
  );
});

test("agent-kit pr takes only open, and only open's options", async () => {
  const repo = repository();
  assert.equal((await cli(repo, ["pr"])).code, 2);
  assert.equal((await cli(repo, ["pr", "merge"])).code, 2);
  assert.equal((await cli(repo, ["pr", "open", "--yes"])).code, 2);
  assert.equal((await cli(repo, ["doctor", "--merge-base", "x"])).code, 2);
});

test("it never pushes the remote's default branch, whatever --base names", () => {
  const repo = repository();
  repo.must("push", "-q", "origin", "main:develop");
  repo.must("switch", "-q", "main");
  const before = repo.must("rev-parse", "HEAD");
  repo.commit("local only");
  const r = run(repo, ["--base", "develop"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /default branch/);
  assert.equal(repo.must("ls-remote", "origin", "refs/heads/main").split("\t")[0], before);
});

test("a local run with --head reads origin again before it trusts the merge base", async () => {
  const repo = repository({ push: true });
  repo.must("switch", "-q", "main");
  const newer = repo.commit("newer");
  repo.must("push", "-q", "origin", "main", `${newer}:refs/heads/feat/x`, "--force");
  repo.must("update-ref", "refs/remotes/origin/main", repo.base);
  repo.must("update-ref", "refs/remotes/origin/feat/x", repo.head);
  writeFileSync(join(repo.work, "..", "body.md"), BODY);
  const r = await cli(repo, [
    ...["pr", "open", "--title", "t", "--body-file", "../body.md"],
    ...["--merge-base", repo.base, "--base", "main", "--head", "feat/x"],
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, new RegExp(newer));
});

test("a push to a clone's fork with the pull request aimed elsewhere is refused", () => {
  const repo = repository();
  const url = repo.must("remote", "get-url", "origin");
  const forked = {
    ...repo,
    git: (args) =>
      args.join(" ") === "remote get-url origin"
        ? { status: 0, stdout: "git@github.com:someone/r.git\n", stderr: "" }
        : repo.git(args),
  };
  const r = run(forked);
  assert.equal(r.code, 1);
  assert.match(r.err, /someone\/r.*o\/r/);
  assert.equal(repo.remoteHead(), "", url);
});

test("running again does not turn an unseen commit into a seen one", () => {
  const repo = repository({ push: true });
  const origin = repo.must("remote", "get-url", "origin");
  const other = join(repo.work, "..", "other");
  gitIn(join(repo.work, ".."))(["clone", "-q", "-b", "feat/x", origin, other]);
  const theirsGit = gitIn(other);
  const ident = ["-c", "user.name=o", "-c", "user.email=o@o"];
  theirsGit([...ident, "commit", "-q", "--allow-empty", "-m", "theirs"]);
  theirsGit(["push", "-q", "origin", "feat/x"]);
  const theirs = repo.remoteHead();
  repo.must("reset", "-q", "--hard", repo.base);
  repo.commit("rebased");
  assert.match(run(repo).err, /not seen|--force-with-lease/);
  for (const attempt of [1, 2]) {
    const r = run(repo, ["--force-with-lease"]);
    assert.equal(r.code, 1, `attempt ${attempt}`);
    assert.match(r.err, /never held/);
    // Even a fetch of the branch does not make it this branch's own.
    repo.must("fetch", "-q", "origin");
  }
  assert.equal(repo.remoteHead(), theirs);
});

const kitBody = (head, extra = {}) =>
  renderStageResult({
    source: "orchestrate",
    issue: 1,
    result: normaliseStageResult({ version: 1, outcome: "complete", title: "t", changes: "c" }),
    head,
    riskTier: "low",
    mergeRisk: "Low risk.\n\n**Reversible:** yes \u2014 a revert undoes it.",
    ...extra,
  }).body;

test("updating a pull request the kit wrote keeps a person's words and refreshes its blocks", () => {
  const repo = repository();
  const old = kitBody("a".repeat(40)).replace("## Summary\n\n", "## Summary\n\nMy note.\n\n");
  const gh = fakeGh({
    existing: [{ number: 9, body: old, html_url: "https://github.com/o/r/pull/9" }],
  });
  const r = run(repo, [], { gh, body: kitBody(repo.head) });
  assert.equal(r.code, 0, r.err);
  const sent = gh.writes().at(-1).input.body;
  assert.match(sent, /My note\./);
  assert.equal(readState(sent).head, repo.head);
});

test("--replace-body sends the new text whole, and a body without a state line is replaced as before", () => {
  const repo = repository();
  const old = kitBody("a".repeat(40)).replace("## Summary\n\n", "## Summary\n\nMy note.\n\n");
  const gh = fakeGh({
    existing: [{ number: 9, body: old, html_url: "https://github.com/o/r/pull/9" }],
  });
  const fresh = kitBody(repo.head);
  const r = run(repo, ["--replace-body"], { gh, body: fresh });
  assert.equal(r.code, 0, r.err);
  assert.equal(gh.writes().at(-1).input.body, fresh);
  const plain = fakeGh({
    existing: [{ number: 9, body: BODY, html_url: "https://github.com/o/r/pull/9" }],
  });
  const again = run(repository(), [], { gh: plain });
  assert.equal(plain.writes().at(-1).input.body, BODY);
  assert.equal(again.code, 0);
});

test("a person's edit that breaks the body's shape stops the update and says how to go on", () => {
  const repo = repository();
  const old = `${kitBody("a".repeat(40))}\n## My section\n\nx\n`;
  const gh = fakeGh({
    existing: [{ number: 9, body: old, html_url: "https://github.com/o/r/pull/9" }],
  });
  const r = run(repo, [], { gh, body: kitBody(repo.head) });
  assert.equal(r.code, 1);
  assert.match(r.err, /--replace-body/);
  assert.equal(gh.writes().length, 0);
});

test("--refresh-pr takes a number, and nothing else is needed", () => {
  const repo = repository();
  const gh = fakeGh();
  const out = [];
  const err = [];
  const code = runOpenPr({
    gh: gh.gh,
    git: repo.git,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--refresh-pr", "twelve"],
    readFile: () => null,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  assert.equal(code, 2);
  assert.match(err.join(), /not a pull request number/);
  assert.equal(gh.calls.length, 0);
});

test("a Stage result opened with --evidence-file shows the records for the pushed head", () => {
  const repo = repository({ push: true });
  const record = JSON.parse(
    readFileSync(new URL("./fixtures/evidence/records/verified.json", import.meta.url), "utf8"),
  );
  writeFileSync(
    join(repo.work, "..", "result.json"),
    JSON.stringify({ version: 1, outcome: "complete", title: "t", changes: "c" }),
  );
  writeFileSync(
    join(repo.work, "..", "evidence.json"),
    JSON.stringify({ records: [record], required: ["cli-output"] }),
  );
  const gh = fakeGh();
  const reader = (path) => {
    try {
      return readFileSync(path);
    } catch {
      return null;
    }
  };
  const err = [];
  const code = runOpenPr({
    gh: gh.gh,
    git: repo.git,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      "--result-file",
      join(repo.work, "..", "result.json"),
      "--evidence-file",
      join(repo.work, "..", "evidence.json"),
      "--issue",
      "1",
      "--merge-base",
      repo.base,
      "--base",
      "main",
      "--head",
      "feat/x",
    ],
    readFile: reader,
    out: () => {},
    err: (l) => err.push(l),
  });
  assert.equal(code, 0, err.join());
  const sent = gh.writes().at(-1).input.body;
  const state = readState(sent);
  assert.equal(state.head, repo.head);
  assert.deepEqual(state.required, ["cli-output"]);
  assert.equal(state.records.length, 1);
  assert.match(sent, /Required and not yet met:\n\n- CLI output: outdated: taken on another head/);
  // The temporary repository has no risk rules file, which the assessment reads as high.
  assert.equal(state.risk, "high");
});

test("a malformed --evidence-file is a usage error and opens nothing", () => {
  const repo = repository({ push: true });
  writeFileSync(
    join(repo.work, "..", "result.json"),
    JSON.stringify({ version: 1, outcome: "complete", title: "t", changes: "c" }),
  );
  writeFileSync(join(repo.work, "..", "evidence.json"), "not json");
  const gh = fakeGh();
  const err = [];
  const code = runOpenPr({
    gh: gh.gh,
    git: repo.git,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      "--result-file",
      join(repo.work, "..", "result.json"),
      "--evidence-file",
      join(repo.work, "..", "evidence.json"),
      "--issue",
      "1",
      "--merge-base",
      repo.base,
      "--base",
      "main",
      "--head",
      "feat/x",
    ],
    readFile: (p) => readFileSync(p),
    out: () => {},
    err: (l) => err.push(l),
  });
  assert.equal(code, 2);
  assert.match(err.join(), /not JSON/);
  assert.equal(gh.writes().length, 0);
});
