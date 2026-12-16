// The trusted publish of a Fix pass patch (ADR 0055): the patch is checked again
// as git objects, pushed to the task's branch, noted on the issue, the advisory
// marked fixed only after the push, and a patch for a person posted as review
// suggestions with a constant body. Real git repositories; `gh` and the push are
// fakes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { FIX_COMMIT_MESSAGE, FIX_IDENTITY } from "../.github/agent-runtime/security-fix.mjs";
import { securityNotes } from "../cli/src/factory/checks/security.mjs";
import { advisoryPayload } from "../cli/src/factory/security/audit.mjs";
import {
  runSecurityCheck,
  runSecurityFixCheck,
  runSecurityFixMark,
  runSecurityFixPush,
  runSecuritySuggest,
} from "../cli/src/factory/security/command.mjs";
import {
  FIXED_ADVISORY_LINE,
  fixPassMarker,
  gitEnvironment,
  markFixedDescription,
  SUGGESTION_COMMENT_BODY,
  SUGGESTION_REVIEW_BODY,
} from "../cli/src/factory/security/publish.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "factory-security-publish-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const IDENTITY = {
  GIT_AUTHOR_NAME: FIX_IDENTITY.name,
  GIT_AUTHOR_EMAIL: FIX_IDENTITY.email,
  GIT_COMMITTER_NAME: FIX_IDENTITY.name,
  GIT_COMMITTER_EMAIL: FIX_IDENTITY.email,
};
const sh = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENTITY } }).trim();

const numbered = (n, change = {}) =>
  `${Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join("\n")}\n`;

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/**
 * A pull request (`base`, then `head`) and the Fix pass's one commit on the head,
 * as a bundle. `pushes` records what a push would have sent.
 */
function repository({ pull = { "src/app.js": numbered(20, { 10: "bad()" }) }, fix, message } = {}) {
  const dir = mkdtempSync(join(tmp, "repo-"));
  sh(dir, ["init", "-q", "-b", "main"]);
  write(dir, {
    "src/app.js": numbered(20),
    ".github/workflows/ci.yml": numbered(5),
    "security/threat-model.md": "model\n",
    "security/findings-ledger.md": "ledger\n",
  });
  sh(dir, ["add", "-A"]);
  sh(dir, ["commit", "-qm", "base"]);
  const base = sh(dir, ["rev-parse", "HEAD"]);
  write(dir, pull);
  sh(dir, ["add", "-A"]);
  sh(dir, ["commit", "-qm", "head"]);
  const head = sh(dir, ["rev-parse", "HEAD"]);
  write(dir, fix ?? { "src/app.js": numbered(20, { 10: "good()" }) });
  sh(dir, ["add", "-A"]);
  sh(dir, ["commit", "-qm", message ?? FIX_COMMIT_MESSAGE]);
  const tip = sh(dir, ["rev-parse", "HEAD"]);
  const bundle = `${dir}.bundle`;
  sh(dir, ["bundle", "create", "-q", bundle, `^${head}`, "HEAD"]);
  sh(dir, ["reset", "-q", "--hard", head]);
  const pushes = [];
  const git = (args, { push = false } = {}) => {
    if (push) {
      pushes.push(args);
      return { status: 0, stdout: "", stderr: "" };
    }
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { dir, base, head, tip, bundle, git, pushes };
}

/** A `gh` that records every call and its body. */
function fakeGh(answer = () => ({ status: 0, stdout: "{}" })) {
  const calls = [];
  const gh = (args, input) => {
    const call = { args, body: input ? JSON.parse(input) : null };
    calls.push(call);
    return { stderr: "", stdout: "", ...answer(call) };
  };
  return { gh, calls };
}

function io(more = {}) {
  const lines = [];
  const outputs = [];
  return {
    env: { ...process.env, GITHUB_REPOSITORY: "o/r" },
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    appendOutput: (l) => outputs.push(l),
    lines,
    outputs,
    ...more,
  };
}

const check = (repo, auditResult) => {
  const run = io();
  const code = runSecurityFixCheck({
    ...run,
    node: (args, options) => spawnSync(process.execPath, args, { ...options, encoding: "utf8" }),
    args: ["--sha", repo.head, "--audit-result", auditResult, "--bundle", repo.bundle],
    cwd: repo.dir,
    trustedRoot: ROOT,
  });
  assert.equal(code, 0);
  return run.outputs;
};

test("the patch is checked again before any token: ordinary paths are pushed, power paths are not", () => {
  assert.deepEqual(check(repository(), "fixed"), ["verdict=fixed"]);
  const workflow = repository({ fix: { ".github/workflows/ci.yml": "changed\n" } });
  assert.deepEqual(check(workflow, "fixed"), ["verdict=suggest"]);
  const threatModel = repository({ fix: { "security/threat-model.md": "weaker\n" } });
  assert.deepEqual(check(threatModel, "fixed"), ["verdict=suggest"]);
});

test("the check never says more than the audit did, and holds a patch that is not the Fix pass's", () => {
  assert.deepEqual(check(repository(), "suggest"), ["verdict=suggest"]);
  assert.deepEqual(check(repository({ message: "something else" }), "fixed"), ["verdict=held"]);
  const ledger = repository({ fix: { "security/findings-ledger.md": "gone\n" } });
  assert.deepEqual(check(ledger, "fixed"), ["verdict=held"]);
});

const pushArgs = (repo, branch = "factory/7/attempt-2") =>
  [
    ["--issue", "7"],
    ["--pr", "12"],
    ["--sha", repo.head],
    ["--branch", branch],
    ["--bundle", repo.bundle],
  ].flat();

test("the fix is pushed to the task's branch as a child of the audited head, noted for the sweep before the push", () => {
  const repo = repository();
  const { gh, calls } = fakeGh();
  const run = io();
  assert.equal(runSecurityFixPush({ ...run, gh, git: repo.git, args: pushArgs(repo) }), 0);
  assert.deepEqual(repo.pushes, [
    ["push", "https://github.com/o/r.git", `${repo.tip}:refs/heads/factory/7/attempt-2`],
  ]);
  assert.deepEqual(run.outputs, ["pushed=true"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(0, 2), ["api", "repos/o/r/issues/7/comments"]);
  const notes = securityNotes([{ id: 1, author: "e", body: calls[0].body.body }], () => true);
  assert.deepEqual(notes.fixes, [{ commentId: 1, head: repo.head, next: repo.tip }]);
});

test("a push GitHub refuses reports no push; another task's branch or another head writes nothing", () => {
  const repo = repository();
  const refused = io();
  const { gh, calls } = fakeGh();
  const git = (args, opts = {}) => (opts.push ? { status: 1, stdout: "" } : repo.git(args, opts));
  assert.equal(runSecurityFixPush({ ...refused, gh, git, args: pushArgs(repo) }), 1);
  assert.deepEqual(refused.outputs, []);
  // The note is written before the push; it names a commit no pull request has.
  assert.equal(calls.length, 1);
  calls.length = 0;
  for (const branch of ["main", "factory/8/attempt-1", "factory/7/attempt-2:main"]) {
    assert.equal(
      runSecurityFixPush({ ...io(), gh, git: repo.git, args: pushArgs(repo, branch) }),
      2,
      branch,
    );
  }
  const elsewhere = { ...repo, head: repo.base };
  assert.equal(runSecurityFixPush({ ...io(), gh, git: repo.git, args: pushArgs(elsewhere) }), 1);
  assert.deepEqual(repo.pushes, []);
  assert.deepEqual(calls, []);
});

test("a patch on a path a build bundle may not change is never pushed, and nothing is noted", () => {
  for (const path of [".github/workflows/ci.yml", ".github/agent-factory/sweep.mjs"]) {
    const repo = repository({ fix: { [path]: "changed\n" } });
    const { gh, calls } = fakeGh();
    const run = io();
    assert.equal(runSecurityFixPush({ ...run, gh, git: repo.git, args: pushArgs(repo) }), 1, path);
    assert.deepEqual(repo.pushes, [], path);
    assert.deepEqual(calls, [], path);
    assert.deepEqual(run.outputs, [], path);
  }
});

test("a fix whose note cannot be written is not pushed: no sweep would review that head", () => {
  const repo = repository();
  const { gh, calls } = fakeGh(() => ({ status: 1 }));
  const run = io();
  assert.equal(runSecurityFixPush({ ...run, gh, git: repo.git, args: pushArgs(repo) }), 1);
  assert.equal(calls.length, 3);
  assert.deepEqual(repo.pushes, []);
  assert.deepEqual(run.outputs, []);
});

const REPORT = [
  "- **Finding count:** 2",
  "",
  "### F1 — new",
  "",
  "- **Introduced:** yes",
  "",
  "### F2 — old",
  "",
  "- **Introduced:** no",
  "",
].join("\n");

test("only the head's own draft is marked, each Introduced finding once", () => {
  const head = "a".repeat(40);
  const mine = advisoryPayload({ repo: "o/r", report: REPORT, fixHead: head, now: new Date(0) });
  const drafts = [
    { ghsa_id: "GHSA-aaaa-bbbb-cccc", description: mine.payload.description },
    // The marker further down is the agent's report and counts for nothing.
    { ghsa_id: "GHSA-dddd-eeee-ffff", description: `report\n${fixPassMarker(head)}\n` },
    { ghsa_id: "GHSA-gggg-hhhh-jjjj", description: `${fixPassMarker("b".repeat(40))}\n` },
  ];
  const { gh, calls } = fakeGh((call) =>
    call.args.includes("--slurp")
      ? { status: 0, stdout: JSON.stringify([drafts]) }
      : { status: 0, stdout: "{}" },
  );
  const run = io();
  assert.equal(runSecurityFixMark({ ...run, gh, args: ["--sha", head] }), 0);
  const patches = calls.filter((c) => c.args.includes("PATCH"));
  assert.equal(patches.length, 1);
  assert.ok(patches[0].args.includes("repos/o/r/security-advisories/GHSA-aaaa-bbbb-cccc"));
  const written = patches[0].body.description;
  assert.equal(written.split(FIXED_ADVISORY_LINE).length - 1, 1);
  assert.match(written, /- \*\*Introduced:\*\* yes\n- \*\*Fixed:\*\* before merge/);
  assert.equal(markFixedDescription(written), written, "marking twice adds nothing");
  assert.doesNotMatch(run.lines.join("\n"), /new|F1|GHSA/);
});

test("an advisory that cannot be marked is a warning, since the push stands", () => {
  const { gh } = fakeGh(() => ({ status: 1, stdout: "" }));
  const run = io();
  assert.equal(runSecurityFixMark({ ...run, gh, args: ["--sha", "a".repeat(40)] }), 0);
  assert.match(run.lines.join("\n"), /could not be marked fixed/);
});

const suggest = (repo, answer) => {
  const { gh, calls } = fakeGh(answer);
  const run = io();
  const code = runSecuritySuggest({
    ...run,
    gh,
    git: repo.git,
    args: [
      ...["--issue", "7", "--pr", "12", "--sha", repo.head],
      ...["--base-sha", repo.base, "--bundle", repo.bundle],
    ],
  });
  return { code, calls, run };
};

test("a suggestion is noted for the sweep, then posted with a constant body and nothing pushed", () => {
  const repo = repository();
  const { code, calls } = suggest(repo);
  assert.equal(code, 0);
  assert.equal(calls[0].args[1], "repos/o/r/issues/7/comments");
  assert.deepEqual(
    securityNotes([{ id: 1, author: "e", body: calls[0].body.body }], () => true).suggestions,
    [{ commentId: 1, head: repo.head }],
  );
  assert.equal(calls[1].args[1], "repos/o/r/pulls/12/reviews");
  assert.deepEqual(calls[1].body, {
    commit_id: repo.head,
    event: "COMMENT",
    body: SUGGESTION_REVIEW_BODY,
    comments: [
      {
        path: "src/app.js",
        line: 10,
        side: "RIGHT",
        body: `${SUGGESTION_COMMENT_BODY}\n\n\`\`\`suggestion\ngood()\n\`\`\``,
      },
    ],
  });
  assert.deepEqual(repo.pushes, []);
});

test("an insertion and a deletion become suggestions on the lines the pull request shows", () => {
  const inserted = numbered(20, { 10: "bad()\nguard()" });
  const added = suggest(repository({ fix: { "src/app.js": inserted } }));
  assert.deepEqual(added.calls[1].body.comments, [
    {
      path: "src/app.js",
      line: 10,
      side: "RIGHT",
      body: `${SUGGESTION_COMMENT_BODY}\n\n\`\`\`suggestion\nbad()\nguard()\n\`\`\``,
    },
  ]);
  const without = numbered(20).replace("line 10\n", "");
  const removed = suggest(repository({ fix: { "src/app.js": without } }));
  assert.equal(removed.calls[1].body.comments[0].body.endsWith("```suggestion\n```"), true);
});

test("a change outside the pull request's diff is left to the artifact, and the review still posts", () => {
  const repo = repository({ fix: { ".github/workflows/ci.yml": "changed\n" } });
  const { code, calls } = suggest(repo);
  assert.equal(code, 0);
  assert.deepEqual(calls[1].body.comments, []);
});

test("a review GitHub refuses with its comments is posted with the constant body alone", () => {
  const { code, calls } = suggest(repository(), (call) => ({
    status: call.body?.comments?.length ? 1 : 0,
    stdout: "{}",
  }));
  assert.equal(code, 0);
  assert.deepEqual(calls.at(-1).body.comments, []);
});

test("security-check says `fixed on next head` only when told the fix was pushed", () => {
  for (const [pushed, description] of [
    ["true", "fixed on next head"],
    ["", "held for a maintainer"],
    ["false", "held for a maintainer"],
  ]) {
    const { gh, calls } = fakeGh();
    const run = io();
    run.env = {
      ...run.env,
      AUDIT_JOB_RESULT: "success",
      AUDIT_RESULT: "fixed",
      FIX_PUSHED: pushed,
    };
    assert.equal(runSecurityCheck({ ...run, gh, args: ["--sha", "a".repeat(40)] }), 0);
    assert.ok(calls[0].args.includes(`description=${description}`), pushed);
    assert.ok(calls[0].args.includes("state=failure"));
  }
});

test("no git command is handed APP_TOKEN; only a push gets it, as a header", () => {
  const env = { PATH: "/bin", APP_TOKEN: "app-token-value" };
  for (const options of [undefined, { push: false }]) {
    assert.deepEqual(gitEnvironment(env, options), { PATH: "/bin" });
  }
  const pushing = gitEnvironment(env, { push: true });
  assert.equal(pushing.APP_TOKEN, undefined);
  assert.equal(pushing.GIT_CONFIG_KEY_0, "http.https://github.com/.extraheader");
  assert.equal(
    pushing.GIT_CONFIG_VALUE_0,
    `AUTHORIZATION: basic ${Buffer.from("x-access-token:app-token-value").toString("base64")}`,
  );
  assert.deepEqual(gitEnvironment({ PATH: "/bin" }, { push: true }), { PATH: "/bin" });
  assert.equal(env.APP_TOKEN, "app-token-value");
});

test("the bundle entry builds every git environment that way", () => {
  const entry = readFileSync(join(ROOT, "cli/src/factory/sweep/actions-main.mjs"), "utf8");
  assert.match(entry, /const env = gitEnvironment\(process\.env, \{ push \}\);/);
  assert.doesNotMatch(entry, /APP_TOKEN\b(?! reaches)/);
});
