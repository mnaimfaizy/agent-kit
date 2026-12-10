// The resolve Stage's trusted steps (#832), over real git repositories: what the
// sandbox is given, what the publish job accepts of the agent's merge, and what it
// writes. The "agent" here runs the resolve-merge-conflicts skill's own script.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  runResolveCheck,
  runResolveFailed,
  runResolvePrepare,
  runResolvePush,
} from "../cli/src/factory/build/resolve.mjs";
import { resolvedNotes, resolveFailed } from "../cli/src/factory/sweep/resolve-notes.mjs";

const SKILL = fileURLToPath(new URL("../skills/resolve-merge-conflicts", import.meta.url));
// The real path: the skill runs only when invoked by it, and macOS links /var to /private/var.
const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-resolve-")));
after(() => rmSync(root, { recursive: true, force: true }));

const spawn = (command, args, cwd, env = process.env) => {
  const r = spawnSync(command, args, { cwd, env, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};
const gitIn = (cwd) => (args) => spawn("git", args, cwd);
const sh = (cwd, ...args) => {
  const r = spawn("git", args, cwd);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const put = (cwd, path, text) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
};
const commit = (cwd, message) => {
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", message);
  return sh(cwd, "rev-parse", "HEAD");
};
const init = (cwd) => {
  mkdirSync(cwd, { recursive: true });
  sh(cwd, "init", "-q", "-b", "main");
  sh(cwd, "config", "user.name", "t");
  sh(cwd, "config", "user.email", "t@example.test");
  sh(cwd, "config", "commit.gpgsign", "false");
};
const readFile = (path) => {
  try {
    return statSync(path).isFile() ? readFileSync(path) : null;
  } catch {
    return null;
  }
};
const node = (args) => spawn(process.execPath, args, root);

let n = 0;
/**
 * A checkout with a pull request head and a base that conflict in `src/a.txt`.
 * `tail` is text every version of that file ends with.
 */
function conflictedRepo({ tail = "" } = {}) {
  const dir = join(root, `case-${++n}`);
  const repo = join(dir, "repo");
  init(repo);
  put(repo, "src/a.txt", `one\n${tail}`);
  put(repo, "docs/b.txt", "docs\n");
  commit(repo, "start");
  sh(repo, "checkout", "-q", "-b", "factory/7/attempt-1");
  put(repo, "src/a.txt", `from the branch\n${tail}`);
  const head = commit(repo, "branch change");
  sh(repo, "checkout", "-q", "main");
  put(repo, "src/a.txt", `from the base\n${tail}`);
  const base = commit(repo, "base change");
  const paths = join(dir, "allowed-paths.txt");
  writeFileSync(paths, "src/**\n");
  return { dir, repo, head, base, paths };
}

function prepare(c) {
  const out = join(c.dir, "in");
  const lines = [];
  const code = runResolvePrepare({
    git: gitIn(c.repo),
    readFile,
    writeFile: writeFileSync,
    makeDir: (path) => mkdirSync(path, { recursive: true }),
    args: [
      ...["--issue", "7", "--pr", "9", "--head", c.head, "--base", c.base],
      ...["--paths", c.paths, "--skill-dir", SKILL, "--test-command", "true", "--out", out],
    ],
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  assert.equal(code, 0, lines.join("\n"));
  return out;
}

/** What the agent does in the sandbox. `edit` changes the merge worktree before `finish`. */
function resolveInSandbox(c, input, { kept = "from both\n", edit, outside = [] } = {}) {
  const box = join(c.dir, "sandbox");
  init(box);
  put(box, "seed.txt", "seed\n");
  const seed = commit(box, "seed");
  sh(box, "fetch", "-q", join(input, "conflict.bundle"), "refs/agent-factory/*:refs/heads/*");
  const work = join(c.dir, "work");
  const skill = (...args) => {
    const r = spawn(process.execPath, [join(input, "resolve.mjs"), ...args], box);
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  const started = skill("start", "--branch", "pr-branch", "--base", "pr-base", "--dir", work);
  assert.match(started.stdout, /conflicted/, started.stdout);
  writeFileSync(join(work, "worktree", "src/a.txt"), kept);
  edit?.(join(work, "worktree"));
  writeFileSync(
    join(c.dir, "notes.json"),
    JSON.stringify({ files: [{ path: "src/a.txt", kept: "Both." }], outside }),
  );
  skill("finish", "--dir", work, "--notes", join(c.dir, "notes.json"), "--test", "true");
  sh(box, "symbolic-ref", "HEAD", "refs/heads/pr-branch");
  const bundle = join(c.dir, "branch.bundle");
  sh(box, "bundle", "create", "-q", bundle, `^${seed}`, "HEAD");
  const result = join(c.dir, "implement.json");
  const body = readFileSync(join(work, "result.json"), "utf8");
  writeFileSync(result, JSON.stringify({ title: "resolved", body }));
  return { box, bundle, result, seed };
}

function check(c, { bundle, result }) {
  const outputs = {};
  const log = [];
  const comment = join(c.dir, "comment.md");
  const code = runResolveCheck({
    git: gitIn(c.repo),
    node,
    readFile,
    writeFile: writeFileSync,
    appendOutput: (line) => {
      const at = line.indexOf("=");
      outputs[line.slice(0, at)] = line.slice(at + 1);
    },
    args: [
      ...["--claim", "v7", "--attempt", "1", "--head", c.head, "--base", c.base],
      ...["--base-ref", "main", "--branch", "factory/7/attempt-1", "--paths", c.paths],
      ...["--bundle", bundle, "--result", result, "--skill-dir", SKILL, "--comment-out", comment],
    ],
    out: (l) => log.push(l),
    err: (l) => log.push(l),
  });
  const note = outputs.note ? Buffer.from(outputs.note, "base64").toString("utf8") : "";
  return { code, outputs, log: log.join("\n"), comment, note };
}

const engine = (login) => login === "github-actions[bot]";
const asComment = (body) => [{ id: 1, author: "github-actions[bot]", body }];

test("a resolution is accepted as one merge commit of the base into the pull request head", () => {
  const c = conflictedRepo();
  const got = check(c, resolveInSandbox(c, prepare(c)));
  assert.equal(got.code, 0, got.log);
  assert.equal(got.outputs.ending, "ok");
  const merge = got.outputs.commit;
  assert.equal(
    sh(c.repo, "rev-list", "--parents", "-n", "1", merge),
    `${merge} ${c.head} ${c.base}`,
  );
  assert.equal(sh(c.repo, "show", `${merge}:src/a.txt`), "from both");
  assert.equal(sh(c.repo, "show", `${merge}:docs/b.txt`), "docs");
});

test("the comment names the real shas and says the task goes back to checking", () => {
  const c = conflictedRepo();
  const got = check(c, resolveInSandbox(c, prepare(c)));
  const body = readFileSync(got.comment, "utf8");
  assert.ok(
    body.startsWith(
      `<!-- agent-kit:conflict-resolution v=1 result=resolved base=${c.base} from=${c.head} head=${got.outputs.commit} -->`,
    ),
    body,
  );
  assert.match(body, /\*\*Factory:\*\* back to checking/);
});

test("the brief names the Allowed paths and the skill, and the sandbox gets both sides", () => {
  const c = conflictedRepo();
  const input = prepare(c);
  const brief = readFileSync(join(input, "brief.md"), "utf8");
  assert.match(brief, /--path 'src\/\*\*'/);
  assert.match(brief, /\/agent-kit\/in\/SKILL\.md/);
  for (const file of ["conflict.bundle", "SKILL.md", "RESULT.md", "resolve.mjs", "result.mjs"]) {
    assert.ok(readFile(join(input, file)), file);
  }
});

const refused = (c, got, reason) => {
  assert.equal(got.code, 1, got.log);
  assert.equal(got.outputs.ending, "failed");
  assert.equal(got.outputs.commit, undefined);
  assert.ok(resolveFailed(asComment(got.note), engine, "v7"), got.note);
  assert.match(got.note, reason);
};

test("a listed change outside the plan's Allowed paths is refused", () => {
  const c = conflictedRepo();
  const run = resolveInSandbox(c, prepare(c), {
    edit: (tree) => writeFileSync(join(tree, "docs/b.txt"), "changed\n"),
    outside: [{ path: "docs/b.txt", why: "The build needs it." }],
  });
  refused(c, check(c, run), /outside the plan's Allowed paths/);
});

/** The sandbox's files and index at the merge commit: the run only pointed HEAD there. */
function checkoutMerge(box) {
  sh(box, "checkout", "-q", "--detach");
  sh(box, "reset", "-q", "--hard");
  sh(box, "clean", "-q", "-fd");
}

/** A bundle whose merge commit the agent made by hand, whatever the skill would have said. */
function forged(c, run, change) {
  checkoutMerge(run.box);
  const parents = sh(run.box, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").slice(1);
  change(run.box);
  sh(run.box, "add", "-A");
  const tree = sh(run.box, "write-tree");
  const merge = sh(run.box, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "x");
  sh(run.box, "update-ref", "--no-deref", "HEAD", merge);
  rmSync(run.bundle);
  sh(run.box, "bundle", "create", "-q", run.bundle, `^${run.seed}`, "HEAD");
  return run;
}

test("a change the result does not list is refused", () => {
  const c = conflictedRepo();
  const run = resolveInSandbox(c, prepare(c));
  forged(c, run, (box) => put(box, "src/extra.txt", "slipped in\n"));
  refused(c, check(c, run), /neither conflicted nor listed in the result:\n- src\/extra\.txt$/);
});

test("a conflict marker left in a file is refused", () => {
  const c = conflictedRepo();
  const run = resolveInSandbox(c, prepare(c));
  forged(c, run, (box) => put(box, "src/a.txt", "<<<<<<< head\nx\n=======\ny\n>>>>>>> base\n"));
  refused(c, check(c, run), /conflict marker/);
});

test("a line that looks like a conflict marker and was there on a side is accepted", () => {
  const tail = "\n\n\n\n\n\n\n\n>>>>>>> quoted in the docs\n";
  const c = conflictedRepo({ tail });
  const run = resolveInSandbox(c, prepare(c), { kept: `from both\n${tail}` });
  const result = check(c, run);
  assert.equal(result.code, 0, result.log);
});

test("a commit that is not a merge of the two sides is refused", () => {
  const c = conflictedRepo();
  const run = resolveInSandbox(c, prepare(c));
  checkoutMerge(run.box);
  put(run.box, "src/a.txt", "again\n");
  commit(run.box, "one parent");
  rmSync(run.bundle);
  sh(run.box, "bundle", "create", "-q", run.bundle, `^${run.seed}`, "HEAD");
  refused(c, check(c, run), /not one merge commit/);
});

test("a run that left no bundle, and a result that is not resolved, are refused", () => {
  const c = conflictedRepo();
  const run = resolveInSandbox(c, prepare(c));
  refused(c, check(c, { bundle: join(c.dir, "missing"), result: run.result }), /no bundle/);
  writeFileSync(run.result, JSON.stringify({ title: "t", body: "{}" }));
  refused(c, check(c, run), /not a resolved result/);
});

/** A `gh` that records what is posted. */
function fakeGh({ fail = () => false } = {}) {
  const posted = [];
  return {
    posted,
    gh: (args, input) => {
      if (fail(args)) return { status: 1, stdout: "", stderr: "no" };
      posted.push({ path: args[1], body: JSON.parse(input).body });
      return { status: 0, stdout: "{}", stderr: "" };
    },
  };
}

function push(c, { gh, git }) {
  const comment = join(c.dir, "comment.md");
  writeFileSync(comment, "the comment");
  const log = [];
  const code = runResolvePush({
    gh,
    git,
    readFile,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      ...[
        "--issue",
        "7",
        "--pr",
        "9",
        "--claim",
        "v7",
        "--attempt",
        "1",
        "--branch",
        "factory/7/attempt-1",
      ],
      ...["--head", "a".repeat(40), "--base", "b".repeat(40), "--commit", "c".repeat(40)],
      ...["--comment", comment],
    ],
    out: (l) => log.push(l),
    err: (l) => log.push(l),
  });
  return { code, log: log.join("\n") };
}

test("the push is a plain one with the token, after the issue note and before the comment", () => {
  const c = conflictedRepo();
  const f = fakeGh();
  const calls = [];
  const got = push(c, {
    gh: f.gh,
    git: (args, options) => {
      calls.push({ args, options, notesBefore: f.posted.length });
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(got.code, 0, got.log);
  assert.deepEqual(calls, [
    {
      args: [
        "push",
        "https://github.com/o/r.git",
        `${"c".repeat(40)}:refs/heads/factory/7/attempt-1`,
      ],
      options: { push: true },
      notesBefore: 1,
    },
  ]);
  assert.equal(f.posted[0].path, "repos/o/r/issues/7/comments");
  assert.deepEqual(
    resolvedNotes(asComment(f.posted[0].body), engine).map((r) => [r.claim, r.from, r.head]),
    [["v7", "a".repeat(40), "c".repeat(40)]],
  );
  assert.deepEqual(f.posted[1], { path: "repos/o/r/issues/9/comments", body: "the comment" });
});

test("a refused push posts the failure note and no comment on the pull request", () => {
  const c = conflictedRepo();
  const f = fakeGh();
  const got = push(c, { gh: f.gh, git: () => ({ status: 1, stdout: "", stderr: "rejected" }) });
  assert.equal(got.code, 1);
  assert.ok(resolveFailed(asComment(f.posted.at(-1).body), engine, "v7"));
  assert.ok(f.posted.every((p) => p.path === "repos/o/r/issues/7/comments"));
});

test("nothing is pushed when the note cannot be written", () => {
  const c = conflictedRepo();
  let pushed = false;
  const got = push(c, {
    gh: fakeGh({ fail: () => true }).gh,
    git: () => {
      pushed = true;
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(got.code, 1);
  assert.equal(pushed, false);
});

test("a run with nothing to publish posts the check's note, or one of its own", () => {
  const run = (note) => {
    const f = fakeGh();
    const code = runResolveFailed({
      gh: f.gh,
      env: { GITHUB_REPOSITORY: "o/r" },
      args: ["--issue", "7", "--claim", "v7", "--attempt", "1", "--note", note],
      out: () => {},
      err: () => {},
    });
    assert.equal(code, 0);
    return f.posted[0].body;
  };
  assert.ok(resolveFailed(asComment(run("")), engine, "v7"));
  const given = "<!-- factory:resolve-failed v=1 claim=v7 -->\nwhy";
  assert.equal(run(Buffer.from(given).toString("base64")), given);
});
