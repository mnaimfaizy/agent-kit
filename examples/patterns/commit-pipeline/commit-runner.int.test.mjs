// Runs commit-runner.sh, adopted into a temp repository, through each exit path,
// with a git on PATH that records its arguments and hands off to the real git.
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
  trailerOf,
} from "../../../scripts/fake-bin-fixtures.mjs";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "commit-runner.sh");
const NAME = "scripts/commit";

function setup({ hook, git = true } = {}) {
  const bin = fakeBinDir("commit-runner-");
  if (git) bin.fake("git", [], { passthrough: true });
  const repo = join(bin.root, "repo");
  mkdirSync(repo);
  const env = isolatedGitEnv(bin.root);
  realGit(repo, env, "init", "--quiet", "--initial-branch=main");
  mkdirSync(join(repo, "scripts"));
  const script = adoptRunner(RUNNER, join(repo, "scripts", "commit-runner.sh"), {
    RUNNER: NAME,
    FORMAT_PATTERN: "formatter\\.+Failed",
    FORMAT_HINT: "npm run format",
    LINT_PATTERN: "linter\\.+Failed",
    LINT_SCOPE_PATTERN: "lint project: ([a-z-]+)",
    LINT_HINT: "npm run lint",
    HOOK_PATTERN: "hookman",
  });
  if (hook) {
    writeFileSync(
      join(repo, ".git", "hooks", "pre-commit"),
      `#!/bin/sh\ncat <<'OUT'\n${hook.output}\nOUT\nexit ${hook.status}\n`,
      { mode: 0o755 },
    );
  }
  const message = join(bin.root, "message.txt");
  writeFileSync(message, "feat: add a thing\n");
  const stage = (files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
      realGit(repo, env, "add", "--", path);
    }
  };
  const run = (args, { only = false } = {}) =>
    runScript(script, args, { cwd: repo, env, path: bin.path({ only }) });
  return { bin, repo, env, message, stage, run };
}

const BEFORE_COMMIT = [
  ["diff", "--cached", "--quiet"],
  ["diff", "--cached", "--name-only", "--diff-filter=ACMR"],
];

describe("commit-runner.sh", { skip: process.platform === "win32" }, () => {
  it("commits the staged paths with every hook and exits 0", () => {
    const t = setup({ hook: { output: "hookman: all checks passed", status: 0 } });
    t.stage({ "src/a.txt": "a\n", ".env.example": "KEY=\n" });
    const r = t.run(["--message-file", t.message]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /hookman: all checks passed/);
    assert.doesNotMatch(r.stderr, /commit-runner: failed/);
    assert.deepEqual(t.bin.calls("git"), [...BEFORE_COMMIT, ["commit", "--file", t.message]]);
    assert.equal(realGit(t.repo, t.env, "log", "-1", "--format=%s"), "feat: add a thing");
    assert.equal(
      realGit(t.repo, t.env, "show", "--name-only", "--format=", "HEAD"),
      ".env.example\nsrc/a.txt",
    );
  });

  it("prints usage for --help and exits 0 without calling git", () => {
    const t = setup();
    const r = t.run(["--help"]);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, `Usage: ${NAME} --message-file <path>\n`);
    assert.deepEqual(t.bin.calls(), []);
  });

  const refusals = [
    {
      name: "an unknown argument",
      args: () => ["--no-verify"],
      message: "Unknown argument: --no-verify",
      hint: `${NAME} --message-file <path>`,
    },
    {
      name: "no message file",
      args: () => [],
      message: "A message file is required.",
      hint: `${NAME} --message-file <path>`,
    },
    {
      name: "--message-file with no value",
      args: () => ["--message-file"],
      message: "A message file is required.",
      hint: `${NAME} --message-file <path>`,
    },
    {
      name: "an unreadable message file",
      args: (t) => ["--message-file", join(t.bin.root, "missing.txt")],
      message: "Cannot read ",
      hint: "Write the message to a file, then pass its path.",
    },
    {
      name: "an empty message",
      args: (t) => {
        writeFileSync(t.message, " \n\t\n");
        return ["--message-file", t.message];
      },
      message: "The commit message is empty.",
      hint: "Draft the message again.",
    },
  ];
  for (const c of refusals) {
    it(`refuses ${c.name} with reason unknown, before calling git`, () => {
      const t = setup();
      t.stage({ "a.txt": "a\n" });
      const r = t.run(c.args(t));
      assert.equal(r.status, 1);
      assert.ok(r.stderr.startsWith(c.message), r.stderr);
      assert.deepEqual(trailerOf(r.stderr), {
        "commit-runner": "failed",
        reason: "unknown",
        hint: c.hint,
      });
      assert.deepEqual(t.bin.calls(), []);
    });
  }

  it("refuses an empty index with reason empty-index", () => {
    const t = setup();
    const r = t.run(["--message-file", t.message]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^Nothing is staged\.$/m);
    assert.deepEqual(trailerOf(r.stderr), {
      "commit-runner": "failed",
      reason: "empty-index",
      hint: `Stage the intended paths by name (never git add .), then run ${NAME} again.`,
    });
    assert.deepEqual(t.bin.calls("git"), [BEFORE_COMMIT[0]]);
  });

  it("refuses secret-looking paths with reason secret, naming each one", () => {
    const t = setup();
    t.stage({
      "src/a.txt": "a\n",
      ".env.example": "KEY=\n",
      "config/.env.local": "KEY=1\n",
      "keys/id_ed25519": "k\n",
      "certs/server.pem": "c\n",
    });
    const r = t.run(["--message-file", t.message]);
    assert.equal(r.status, 1);
    const paths = "certs/server.pem, config/.env.local, keys/id_ed25519";
    assert.match(r.stderr, new RegExp(`^Refusing to commit secret-looking paths: ${paths}$`, "m"));
    assert.deepEqual(trailerOf(r.stderr), {
      "commit-runner": "failed",
      reason: "secret",
      paths,
      hint: `git restore --staged <path> for each path, then run ${NAME} again.`,
    });
    assert.deepEqual(t.bin.calls("git"), BEFORE_COMMIT);
    assert.equal(realGit(t.repo, t.env, "rev-list", "--all"), "");
  });

  const hookFailures = [
    {
      reason: "lint",
      output: "formatter......Passed\nlinter.........Failed\nlint project: web\nlint project: api",
      trailer: { scope: "api,web", hint: "npm run lint" },
    },
    {
      reason: "format",
      output: "formatter......Failed\nlinter.........Passed",
      trailer: { hint: "npm run format" },
    },
    {
      reason: "hook",
      output: "hookman: typecheck failed",
      trailer: { hint: `Read the hook output above, fix that check, then run ${NAME} again.` },
    },
    {
      reason: "unknown",
      output: "something else went wrong",
      trailer: { hint: `Read the git output above, fix the cause, then run ${NAME} again.` },
    },
  ];
  for (const c of hookFailures) {
    it(`labels a failing hook whose output matches ${c.reason} with reason ${c.reason}`, () => {
      const t = setup({ hook: { output: c.output, status: 1 } });
      t.stage({ "src/a.txt": "a\n" });
      const r = t.run(["--message-file", t.message]);
      assert.equal(r.status, 1);
      assert.ok(r.stdout.includes(c.output), "the hook output reaches the terminal");
      assert.deepEqual(trailerOf(r.stderr), {
        "commit-runner": "failed",
        reason: c.reason,
        ...c.trailer,
      });
      assert.deepEqual(t.bin.calls("git"), [...BEFORE_COMMIT, ["commit", "--file", t.message]]);
      assert.equal(realGit(t.repo, t.env, "rev-list", "--all"), "");
    });
  }

  it("passes git's own exit status through when git commit fails before the hooks", () => {
    const t = setup({ hook: { output: "hookman: all checks passed", status: 0 } });
    t.stage({ "a.txt": "a\n" });
    writeFileSync(join(t.repo, ".git", "index.lock"), "");
    const r = t.run(["--message-file", t.message]);
    assert.equal(r.status, 128);
    assert.match(r.stdout, /index\.lock': File exists/);
    assert.deepEqual(trailerOf(r.stderr), {
      "commit-runner": "failed",
      reason: "unknown",
      hint: `Read the git output above, fix the cause, then run ${NAME} again.`,
    });
    assert.deepEqual(t.bin.calls("git"), [...BEFORE_COMMIT, ["commit", "--file", t.message]]);
  });

  it("refuses with reason unknown when git is not installed", () => {
    const t = setup({ git: false });
    t.bin.link("bash", "grep", "mktemp", "tee", "rm", "sed", "sort", "paste");
    const r = t.run(["--message-file", t.message], { only: true });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /git: command not found\ngit could not read the index\.\n/);
    assert.deepEqual(trailerOf(r.stderr), {
      "commit-runner": "failed",
      reason: "unknown",
      hint: `Read the git output above, fix the cause, then run ${NAME} again.`,
    });
  });

  it("refuses with reason unknown outside a git repository", () => {
    const t = setup();
    const outside = join(t.bin.root, "outside");
    mkdirSync(outside);
    const r = runScript(
      join(t.repo, "scripts", "commit-runner.sh"),
      ["--message-file", t.message],
      {
        cwd: outside,
        env: { ...t.env, GIT_CEILING_DIRECTORIES: t.bin.root },
        path: t.bin.path(),
      },
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^git could not read the index\.$/m);
    assert.equal(trailerOf(r.stderr).reason, "unknown");
    assert.deepEqual(t.bin.calls("git"), [BEFORE_COMMIT[0]]);
  });
});
