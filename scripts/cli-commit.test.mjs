import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync as spawnChildSync } from "node:child_process";

const cli = resolve("cli/bin/agent-kit.mjs");

// The child processes operate only on new temporary repositories. Do not let
// a developer's Git settings or repository-selection variables reach them.
const testEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^GIT_CONFIG_/i.test(key) &&
      !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|TEMPLATE_DIR)$/i.test(
        key,
      ),
  ),
);
const emptyConfig = join(mkdtempSync(join(tmpdir(), "agent-kit-git-config-")), "config");
writeFileSync(emptyConfig, "");
testEnv.GIT_CONFIG_GLOBAL = emptyConfig;
testEnv.GIT_CONFIG_NOSYSTEM = "1";
const spawnSync = (command, args, options = {}) =>
  spawnChildSync(command, args, { ...options, env: testEnv });
test("commit refuses an empty index", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: empty-index/);
});

test("commit refuses a staged secret-looking path", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, ".env"), "secret");
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  spawnSync("git", ["add", ".env"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: secret/);
  assert.match(result.stderr, /paths:.*\.env/);
});

test("commit accepts .env.example but refuses when hooks are absent", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, ".env.example"), "example");
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  spawnSync("git", ["add", ".env.example"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: hooks-not-installed/);
  assert.match(result.stderr, /uv run pre-commit install/);
});

test("commit refuses an invalid conventional type", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, "file"), "content");
  writeFileSync(join(cwd, "message"), "bad: a change\n");
  writeFileSync(join(cwd, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  spawnSync("git", ["add", "file"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: message/);
});

test("fix commits require provenance", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, "file"), "content");
  writeFileSync(join(cwd, "message"), "fix: a change\n");
  writeFileSync(join(cwd, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  spawnSync("git", ["add", "file"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: origin/);
});

test("commit runs the hook and preserves the message trailer", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  spawnSync("git", ["config", "user.name", "Test"], { cwd });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd });
  writeFileSync(join(cwd, "file"), "content");
  writeFileSync(
    join(cwd, "message"),
    "fix: a change\n\nIntroduced by #123\n\nCo-Authored-By: Example <example@example.com>\n",
  );
  writeFileSync(join(cwd, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho hook-ran\n", {
    mode: 0o755,
  });
  spawnSync("git", ["add", "file"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /hook-ran/);
  const log = spawnSync("git", ["log", "-1", "--format=%B"], { cwd, encoding: "utf8" });
  assert.match(log.stdout, /Co-Authored-By: Example <example@example.com>/);
});

test("a failed prettier hook is classified as format", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  spawnSync("git", ["config", "user.name", "Test"], { cwd });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd });
  writeFileSync(join(cwd, "file"), "content");
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  writeFileSync(
    join(cwd, ".git", "hooks", "pre-commit"),
    "#!/bin/sh\necho 'prettier........Failed'\nexit 1\n",
    { mode: 0o755 },
  );
  spawnSync("git", ["add", "file"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: format/);
});

test("commit does not accept a hook-skip option", () => {
  const result = spawnSync(
    process.execPath,
    [cli, "commit", "--message-file", "message", "--no-verify"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 2);
});

test("failed hooks are classified only by failure lines", async () => {
  const { classifyHookOutput } = await import("../cli/src/commit/command.mjs");
  for (const [output, reason] of [
    ["ruff-format.......Failed", "format"],
    ["ruff-check.......Failed", "lint"],
    ["shellcheck.......Failed", "lint"],
    ["actionlint.......Failed", "lint"],
    ["other-hook.......Failed", "hook"],
    ["prettier.......Passed\nfatal: failed", "unknown"],
  ])
    assert.equal(classifyHookOutput(output).reason, reason, output);
});

test("the runner never passes a hook skip to git", async () => {
  const { runCommit } = await import("../cli/src/commit/command.mjs");
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  writeFileSync(join(cwd, "hook"), "hook", { mode: 0o755 });
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  const calls = [];
  const runner = (_command, args, opts) => {
    calls.push({ args, opts });
    if (args[0] === "diff" && args.includes("--quiet"))
      return { status: 1, stdout: "", stderr: "" };
    if (args[0] === "diff") return { status: 0, stdout: "file\0", stderr: "" };
    if (args[0] === "rev-parse") return { status: 0, stdout: "hook\n", stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.equal(runCommit({ cwd, runner, messageFile: "message", out() {}, err() {} }), 0);
  const commit = calls.find(({ args }) => args[0] === "commit");
  assert.deepEqual(commit.args.slice(0, 2), ["commit", "--file"]);
  assert.equal(commit.args.length, 3);
  assert.equal(commit.opts.env.SKIP, "");
});

test("a directory in place of the hook does not count as installed", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  spawnSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, "file"), "content");
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  mkdirSync(join(cwd, ".git", "hooks", "pre-commit"));
  spawnSync("git", ["add", "file"], { cwd });
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: hooks-not-installed/);
});

for (const [line, reason] of [
  ["ruff-check.......Failed", "lint"],
  ["shellcheck.......Failed", "lint"],
  ["fatal: unrelated failure", "unknown"],
]) {
  test(`classifies a real hook failure: ${reason} (${line})`, () => {
    const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
    spawnSync("git", ["init", "-q"], { cwd });
    spawnSync("git", ["config", "user.name", "Test"], { cwd });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd });
    writeFileSync(join(cwd, "file"), "content");
    writeFileSync(join(cwd, "message"), "feat: a change\n");
    writeFileSync(join(cwd, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho '${line}'\nexit 1\n`, {
      mode: 0o755,
    });
    spawnSync("git", ["add", "file"], { cwd });
    const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`reason: ${reason}`));
  });
}

test("classifies the display names emitted by ruff-pre-commit", async () => {
  const { classifyHookOutput } = await import("../cli/src/commit/command.mjs");
  assert.equal(classifyHookOutput("ruff check........Failed").reason, "lint");
  assert.equal(classifyHookOutput("ruff format.......Failed").reason, "format");
});

test("a type-changed secret-looking staged path is refused", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agent-kit-commit-"));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  writeFileSync(join(cwd, "inert"), "example\n");
  const blob = git("hash-object", "-w", "inert");
  git("update-index", "--add", "--cacheinfo", `120000,${blob},.env`);
  git("commit", "-qm", "initial");
  git("update-index", "--cacheinfo", `100644,${blob},.env`);
  assert.match(git("diff", "--cached", "--name-status"), /^T\s+\.env$/);
  writeFileSync(join(cwd, "message"), "feat: a change\n");
  const result = spawnSync(process.execPath, [cli, "commit", "--message-file", "message"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reason: secret/);
});

test("classifies pre-commit fixer and actionlint display names", async () => {
  const { classifyHookOutput } = await import("../cli/src/commit/command.mjs");
  for (const name of ["fix end of files", "trim trailing whitespace", "mixed line ending"]) {
    const failure = classifyHookOutput(`${name}........Failed`);
    assert.equal(failure.reason, "format");
    assert.match(failure.hint, /restage/i);
  }
  assert.equal(
    classifyHookOutput("Lint GitHub Actions workflow files........Failed").reason,
    "lint",
  );
  assert.equal(
    classifyHookOutput("fix end of files........Passed\nfatal: error").reason,
    "unknown",
  );
});
