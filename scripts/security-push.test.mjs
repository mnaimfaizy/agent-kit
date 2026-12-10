// Contract for the delivery of a `pr` audit's Fix pass patch outside the Factory
// (ADR 0055): .github/agent-runtime/security-push.mjs, run from the trusted
// commit in a job where no agent runs. A `fixed` patch on a same-repository
// pull request is pushed with the fix token and its advisory marked fixed; a
// fork's, and every `suggest`, is posted as a review of suggestion blocks under
// a constant body.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FIX_COMMIT_MESSAGE, FIX_IDENTITY } from "../.github/agent-runtime/security-fix.mjs";
import {
  FIX_COMMITTER_NAME,
  markFixed,
  REVIEW_BODY,
  route,
  suggestionComments,
} from "../.github/agent-runtime/security-push.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, ".github/agent-runtime/security-push.mjs");
const LEDGER = "security/findings-ledger.md";
const THREAT_MODEL = "security/threat-model.md";
const FIX_TOKEN = "fix-token-value";
const ADVISORY_TOKEN = "advisory-token-value";
const JOB_TOKEN = "job-token-value";

const tmp = mkdtempSync(join(tmpdir(), "security-push-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const identity = ({ name, email }) => ({
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_EMAIL: email,
  GIT_COMMITTER_NAME: name,
  GIT_COMMITTER_EMAIL: email,
});

const git = (cwd, args, env = {}) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const APP = "one\ntwo\nthree\nfour\nfive\nsix\n";

/**
 * A server holding the repository `o/r` with the pull request's head on
 * `feature` and as `refs/pull/7/head`, the push job's checkout of `main`, and
 * the Fix pass bundle changing `files` on that head.
 */
function world(files = { "src/app.js": APP.replace("three", "THREE") }) {
  const dir = mkdtempSync(join(tmp, "world-"));
  const server = join(dir, "server");
  const bare = join(server, "o", "r.git");
  mkdirSync(bare, { recursive: true });
  git(bare, ["init", "-q", "--bare", "-b", "main"]);

  const author = join(dir, "author");
  mkdirSync(author);
  git(author, ["init", "-q", "-b", "main"]);
  write(author, { "src/app.js": "base\n", [LEDGER]: "ledger\n", [THREAT_MODEL]: "model\n" });
  git(author, ["add", "-A"]);
  git(author, ["commit", "-qm", "base"], identity(FIX_IDENTITY));
  git(author, ["push", "-q", bare, "main"]);
  git(author, ["checkout", "-q", "-b", "feature"]);
  write(author, { "src/app.js": APP });
  git(author, ["add", "-A"]);
  git(author, ["commit", "-qm", "feature"], identity(FIX_IDENTITY));
  const head = git(author, ["rev-parse", "HEAD"]);
  git(author, ["push", "-q", bare, "feature", "feature:refs/pull/7/head"]);
  write(author, files);
  git(author, ["add", "-A"]);
  git(author, ["commit", "-qm", FIX_COMMIT_MESSAGE], identity(FIX_IDENTITY));
  const bundle = join(dir, "fix.bundle");
  git(author, ["bundle", "create", "-q", bundle, `^${head}`, "HEAD"]);

  const checkout = join(dir, "checkout");
  git(dir, ["clone", "-q", "--single-branch", "--branch", "main", bare, checkout]);
  return { dir, server, bare, head, bundle, checkout };
}

const pull = (head, more = {}) => ({
  state: "open",
  head: { sha: head, ref: "feature", repo: { full_name: "o/r" }, ...more.head },
  base: { repo: { default_branch: "main" } },
  ...(more.state ? { state: more.state } : {}),
});

/** A `gh` that records every call and answers from the fixtures. */
function fakeGh(dir, answers) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))},
  JSON.stringify({ args, input, token: process.env.GH_TOKEN }) + "\\n");
const answers = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "answers.json"))}, "utf8"));
const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
const path = args.find((a) => a === "user" || a.startsWith("repos/"));
const bare = input && !JSON.parse(input).comments && ("POST-WITHOUT-COMMENTS " + path) in answers;
const key = (bare ? "POST-WITHOUT-COMMENTS" : method) + " " + path.split("?")[0];
if (!(key in answers) || answers[key] === null) { console.error("HTTP 422"); process.exit(1); }
const answer = answers[key];
if (args.includes("--jq")) for (const item of answer) console.log(JSON.stringify(item));
else console.log(JSON.stringify(answer));
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

const calls = (dir) =>
  existsSync(join(dir, "calls.jsonl"))
    ? readFileSync(join(dir, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

function run(command, w, answers, { env = {}, args = [] } = {}) {
  const bin = fakeGh(w.dir, answers);
  const output = join(w.dir, "output");
  writeFileSync(output, "");
  const done = spawnSync(
    process.execPath,
    [
      SCRIPT,
      command,
      ...["--pr", "7", "--head", w.head, "--bundle", w.bundle, "--ledger", LEDGER],
      ...["--threat-model", THREAT_MODEL, "--result", "fixed", "--trusted-branch", "main"],
      ...args,
    ],
    {
      cwd: w.checkout,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_SERVER_URL: pathToFileURL(w.server).href,
        GITHUB_OUTPUT: output,
        GH_TOKEN: JOB_TOKEN,
        ...env,
      },
    },
  );
  return { ...done, output: readFileSync(output, "utf8").trim(), calls: calls(w.dir) };
}

const remoteHead = (w, ref = "feature") => git(w.bare, ["rev-parse", `refs/heads/${ref}`]);

const marker = (head) => `<!-- agent-kit:security-fix-pending head=${head} -->`;
const REPORT = [
  "## Security audit report",
  "",
  "### F1 — SECRET-FINDING-ONE",
  "- **Introduced:** yes",
  "",
  "### F2 — SECRET-FINDING-TWO",
  "- **Introduced:** no",
  "",
].join("\n");
const FIXED_LINE = "- **Fixed:** before merge, by the Fix pass";

describe("where a patch goes", () => {
  const head = "a".repeat(40);
  const at = (pr, result = "fixed") =>
    route({ pull: pr, repository: "o/r", head, result, trustedBranch: "release" });

  it("pushes a fixed patch to a same-repository pull request's branch", () => {
    assert.equal(at(pull(head)), "push");
  });

  it("never pushes to a fork", () => {
    assert.equal(at(pull(head, { head: { repo: { full_name: "someone/r" } } })), "suggest");
    // A fork that was deleted names no repository.
    assert.equal(at(pull(head, { head: { repo: null } })), "suggest");
  });

  it("suggests a patch on a power path, wherever the pull request is from", () => {
    assert.equal(at(pull(head), "suggest"), "suggest");
  });

  it("never pushes to the default or the trusted branch", () => {
    for (const ref of ["main", "release"]) {
      assert.equal(at(pull(head, { head: { ref } })), "suggest", ref);
    }
  });

  it("does nothing for a closed pull request, a moved head or another verdict", () => {
    assert.equal(at(pull(head, { state: "closed" })), "none");
    assert.equal(at(pull("b".repeat(40))), "none");
    for (const result of ["held", "clean", ""]) assert.equal(at(pull(head), result), "none");
  });
});

describe("marking an advisory fixed", () => {
  const head = "a".repeat(40);

  it("adds the line under each Introduced finding and nowhere else", () => {
    assert.equal(
      markFixed(`${marker(head)}\n${REPORT}`, head),
      `${marker(head)}\n${REPORT.replace("- **Introduced:** yes", `- **Introduced:** yes\n${FIXED_LINE}`)}`,
    );
  });

  it("leaves a draft whose description does not start with this head's marker", () => {
    assert.equal(markFixed(`${REPORT}\n${marker(head)}`, head), null);
    assert.equal(markFixed(`${marker("b".repeat(40))}\n${REPORT}`, head), null);
    assert.equal(markFixed("", head), null);
    assert.equal(markFixed(null, head), null);
  });

  it("changes nothing the second time", () => {
    const once = markFixed(`${marker(head)}\n${REPORT}`, head);
    assert.equal(markFixed(once, head), null);
  });

  it("stays within GitHub's description limit", () => {
    const long = `${marker(head)}\n- **Introduced:** yes\n${"x".repeat(65_535)}`;
    assert.equal(markFixed(long, head).length, 65_535);
  });
});

describe("the push", () => {
  const answers = (w, drafts) => ({
    "GET user": { login: "octo", id: 42 },
    "GET repos/o/r/pulls/7": pull(w.head),
    "GET repos/o/r/security-advisories": drafts,
    "PATCH repos/o/r/security-advisories/GHSA-aaaa": {},
  });
  const tokens = { AGENT_KIT_SECURITY_FIX_TOKEN: FIX_TOKEN, ADVISORY_TOKEN };

  it("pushes one commit under the fixed message, then marks this head's draft", () => {
    const w = world();
    const drafts = [
      { ghsa_id: "GHSA-aaaa", description: `${marker(w.head)}\n${REPORT}` },
      { ghsa_id: "GHSA-bbbb", description: `${marker("b".repeat(40))}\n${REPORT}` },
      { ghsa_id: "GHSA-cccc", description: null },
    ];
    const done = run("push", w, answers(w, drafts), { env: tokens });
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const pushed = remoteHead(w);
    assert.notEqual(pushed, w.head);
    assert.equal(git(w.bare, ["log", "-1", "--format=%P", pushed]), w.head);
    assert.equal(git(w.bare, ["log", "-1", "--format=%B", pushed]), FIX_COMMIT_MESSAGE);
    // The next audit knows its own commit by these two (the one-fix limit).
    assert.equal(FIX_COMMITTER_NAME, "Agent-kit security fix");
    assert.equal(
      git(w.bare, ["log", "-1", "--format=%cn <%ce>", pushed]),
      `${FIX_COMMITTER_NAME} <42+octo@users.noreply.github.com>`,
    );

    const patches = done.calls.filter((c) => c.args.includes("PATCH"));
    assert.equal(patches.length, 1);
    assert.ok(patches[0].args.includes("repos/o/r/security-advisories/GHSA-aaaa"));
    assert.ok(JSON.parse(patches[0].input).description.includes(FIXED_LINE));
    for (const call of done.calls) {
      const advisories = call.args.some((a) => a.includes("security-advisories"));
      const expected = call.args.includes("user")
        ? FIX_TOKEN
        : advisories
          ? ADVISORY_TOKEN
          : JOB_TOKEN;
      assert.equal(call.token, expected, call.args.join(" "));
    }
    // Nothing of a finding, an advisory or a token reaches the public log.
    assert.doesNotMatch(done.stdout + done.stderr, /SECRET-FINDING|GHSA-|token-value/);
  });

  it("warns when no draft carries this head's marker", () => {
    const w = world();
    const done = run("push", w, answers(w, []), { env: tokens });
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.match(done.stdout, /::warning title=No advisory marked::/);
  });

  it("leaves the draft unmarked when GitHub rejects the push", () => {
    const w = world();
    writeFileSync(join(w.bare, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(w.bare, "hooks", "pre-receive"), 0o755);
    const done = run("push", w, answers(w, []), { env: tokens });
    assert.equal(done.status, 1);
    assert.equal(remoteHead(w), w.head);
    assert.ok(!done.calls.some((c) => c.args.some((a) => a.includes("security-advisories"))));
  });

  it("does not push over a branch that moved, even backwards", () => {
    const w = world();
    git(w.bare, ["update-ref", "refs/heads/feature", "refs/heads/main"]);
    const done = run("push", w, answers(w, []), { env: tokens });
    assert.equal(done.status, 1);
    assert.equal(remoteHead(w), remoteHead(w, "main"));
  });

  for (const [what, more] of [
    ["a fork", { head: { repo: { full_name: "someone/r" } } }],
    ["a pull request whose head moved", { head: { sha: "b".repeat(40) } }],
    ["a closed pull request", { state: "closed" }],
  ]) {
    it(`pushes nothing for ${what}`, () => {
      const w = world();
      const done = run(
        "push",
        w,
        { ...answers(w, []), "GET repos/o/r/pulls/7": pull(w.head, more) },
        { env: tokens },
      );
      assert.equal(done.status, 1);
      assert.equal(remoteHead(w), w.head);
    });
  }

  it("pushes nothing for a patch on a power path, whatever it was told", () => {
    const w = world({ ".github/workflows/ci.yml": "on: push\n" });
    const done = run("push", w, answers(w, []), { env: tokens });
    assert.equal(done.status, 1);
    assert.equal(remoteHead(w), w.head);
  });

  it("pushes nothing when the fix token's user cannot be read", () => {
    const w = world();
    const done = run("push", w, { ...answers(w, []), "GET user": null }, { env: tokens });
    assert.equal(done.status, 1);
    assert.match(done.stdout, /AGENT_KIT_SECURITY_FIX_TOKEN/);
    assert.equal(remoteHead(w), w.head);
  });

  it("refuses without the fix token", () => {
    const w = world();
    const done = run("push", w, answers(w, []), {
      env: { ADVISORY_TOKEN, AGENT_KIT_SECURITY_FIX_TOKEN: "" },
    });
    assert.equal(done.status, 1);
    assert.match(done.stdout + done.stderr, /AGENT_KIT_SECURITY_FIX_TOKEN/);
    assert.equal(remoteHead(w), w.head);
  });

  it("fails, with the fix pushed, when the draft cannot be marked", () => {
    const w = world();
    const drafts = [{ ghsa_id: "GHSA-aaaa", description: `${marker(w.head)}\n${REPORT}` }];
    const done = run(
      "push",
      w,
      { ...answers(w, drafts), "PATCH repos/o/r/security-advisories/GHSA-aaaa": null },
      { env: tokens },
    );
    assert.equal(done.status, 1);
    assert.notEqual(remoteHead(w), w.head);
    assert.doesNotMatch(done.stdout + done.stderr, /SECRET-FINDING|GHSA-/);
  });
});

describe("the route command", () => {
  it("writes the one word the next steps read", () => {
    const w = world();
    const done = run("route", w, { "GET repos/o/r/pulls/7": pull(w.head) });
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.output, "route=push");
  });
});

describe("the suggestions", () => {
  const filePatch = (start, count) => `@@ -1,1 +${start},${count} @@\n context`;

  /** Comments for a patch turning `before` into `after`, with `shown` lines in the diff. */
  function comments(before, after_, shown = filePatch(1, 100)) {
    const w = world({ "src/app.js": after_ });
    if (before !== APP) throw new Error("the world's head holds APP");
    git(w.checkout, ["fetch", "-q", w.bare, "refs/pull/7/head"]);
    git(w.checkout, ["fetch", "-q", w.bundle, "HEAD"]);
    const tip = git(w.checkout, ["rev-parse", "FETCH_HEAD"]);
    return suggestionComments({
      cwd: w.checkout,
      head: w.head,
      tip,
      files: [{ filename: "src/app.js", patch: shown }],
    });
  }
  const block = (...lines) => ["```suggestion", ...lines, "```"].join("\n");

  it("replaces a changed line", () => {
    assert.deepEqual(comments(APP, APP.replace("three", "THREE")), [
      { path: "src/app.js", line: 3, side: "RIGHT", body: block("THREE") },
    ]);
  });

  it("replaces several lines at once", () => {
    assert.deepEqual(comments(APP, APP.replace("two\nthree", "TWO\nTHREE")), [
      {
        path: "src/app.js",
        start_line: 2,
        start_side: "RIGHT",
        line: 3,
        side: "RIGHT",
        body: block("TWO", "THREE"),
      },
    ]);
  });

  it("keeps the line it hangs an insertion on, and joins changes that then touch", () => {
    assert.deepEqual(comments(APP, APP.replace("three\n", "three\nadded\n")), [
      { path: "src/app.js", line: 3, side: "RIGHT", body: block("three", "added") },
    ]);
    assert.deepEqual(comments(APP, `top\n${APP}`), [
      { path: "src/app.js", line: 1, side: "RIGHT", body: block("top", "one") },
    ]);
    assert.deepEqual(comments(APP, APP.replace("two\nthree\n", "TWO\nthree\nadded\n")), [
      {
        path: "src/app.js",
        start_line: 2,
        start_side: "RIGHT",
        line: 3,
        side: "RIGHT",
        body: block("TWO", "three", "added"),
      },
    ]);
  });

  it("suggests a deletion as an empty block", () => {
    assert.deepEqual(comments(APP, APP.replace("three\n", "")), [
      { path: "src/app.js", line: 3, side: "RIGHT", body: block() },
    ]);
  });

  it("fences a line of backticks with a longer fence", () => {
    const [comment] = comments(APP, APP.replace("three", "```js"));
    assert.equal(comment.body, "````suggestion\n```js\n````");
  });

  it("leaves out a change on lines the pull request does not show", () => {
    assert.deepEqual(comments(APP, APP.replace("six", "SIX"), filePatch(1, 3)), []);
  });

  it("is posted as one review under the constant body", () => {
    const w = world({ ".github/workflows/ci.yml": "on: push\n", "src/app.js": `top\n${APP}` });
    const done = run(
      "suggest",
      w,
      {
        "GET repos/o/r/pulls/7": pull(w.head),
        "GET repos/o/r/pulls/7/files": [{ filename: "src/app.js", patch: filePatch(1, 6) }],
        "POST repos/o/r/pulls/7/reviews": {},
      },
      { args: ["--result", "suggest"] },
    );
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const post = done.calls.find((c) => c.args.includes("POST"));
    assert.equal(post.token, JOB_TOKEN);
    const review = JSON.parse(post.input);
    assert.deepEqual(
      { ...review, comments: review.comments.map((c) => c.path) },
      { commit_id: w.head, event: "COMMENT", body: REVIEW_BODY, comments: ["src/app.js"] },
    );
    assert.equal(remoteHead(w), w.head);
  });

  it("still posts the body when GitHub rejects the suggestions", () => {
    const w = world();
    const done = run(
      "suggest",
      w,
      {
        "GET repos/o/r/pulls/7": pull(w.head, { head: { repo: { full_name: "someone/r" } } }),
        "GET repos/o/r/pulls/7/files": [{ filename: "src/app.js", patch: filePatch(1, 6) }],
        "POST repos/o/r/pulls/7/reviews": null,
      },
      {},
    );
    assert.equal(done.status, 1);
    const posts = done.calls.filter((c) => c.args.includes("POST")).map((c) => JSON.parse(c.input));
    assert.equal(posts.length, 2);
    assert.equal(posts[1].body, REVIEW_BODY);
    assert.equal(posts[1].comments, undefined);
  });

  it("says so when the review goes up without its suggestions", () => {
    const w = world();
    const done = run("suggest", w, {
      "GET repos/o/r/pulls/7": pull(w.head, { head: { repo: { full_name: "someone/r" } } }),
      "GET repos/o/r/pulls/7/files": [{ filename: "src/app.js", patch: filePatch(1, 6) }],
      "POST-WITHOUT-COMMENTS repos/o/r/pulls/7/reviews": {},
    });
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.match(done.stdout, /::warning title=Suggestions not posted::/);
  });

  it("is a constant that carries nothing of the run", () => {
    assert.equal(typeof REVIEW_BODY, "string");
    assert.doesNotMatch(REVIEW_BODY, /\$\{|F[0-9]|critical|high|medium/i);
  });
});
