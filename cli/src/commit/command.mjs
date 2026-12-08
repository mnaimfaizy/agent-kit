import { basename, resolve } from "node:path";
import { accessSync, constants, readFileSync, statSync } from "node:fs";

export function isSecretPath(path) {
  const base = basename(path);
  if (/^\.env\.(example|sample|template)$/.test(base)) return false;
  return (
    /^(?:\.env(?:\..*)?|credentials\.json|id_(?:rsa|dsa|ecdsa|ed25519))$/.test(base) ||
    /\.(?:pem|p12|pfx|keystore|key)$/.test(base)
  );
}

export function validateMessage(message) {
  return /^(fix|feat|docs|test|chore|refactor|style|ci)(?:\([^()\r\n]+\))?!?: \S/.test(
    message.split(/\r?\n/, 1)[0],
  );
}

export function classifyHookOutput(output) {
  const patterns = [
    ["format", /(?:^|\n)prettier\.+Failed/m, "npx prettier --write <paths>"],
    ["format", /(?:^|\n)ruff(?:-| )format\.+Failed/m, "uv run ruff format ."],
    [
      "format",
      /(?:^|\n)(?:fix end of files|trim trailing whitespace|mixed line ending)\.+Failed/m,
      "Review the hook changes and restage the intended paths.",
    ],
    ["lint", /(?:^|\n)ruff(?:-| )check\.+Failed/m, "uv run ruff check ."],
    ["lint", /(?:^|\n)shellcheck\.+Failed/m, "Run shellcheck on the reported paths."],
    [
      "lint",
      /(?:^|\n)(?:actionlint|Lint GitHub Actions workflow files)\.+Failed/m,
      "Run actionlint on the reported workflows.",
    ],
    ["hook", /(?:^|\n)[^\r\n]+\.+Failed/m, "Read the hook output and fix the failed check."],
  ];
  const hit = patterns.find(([, pattern]) => pattern.test(output));
  return hit
    ? { reason: hit[0], hint: hit[2] }
    : { reason: "unknown", hint: "Read the git output and fix the cause." };
}

export function runCommit({ cwd, runner, messageFile, out, err }) {
  const result = runner("git", ["diff", "--cached", "--quiet"], { cwd });
  if (result.status === 0) {
    err(
      "---\ncommit-runner: failed\nreason: empty-index\nhint: Stage intended paths by name.\n---",
    );
    return 1;
  }
  if (result.status !== 1) {
    err(`---\ncommit-runner: failed\nreason: unknown\nhint: Inspect git status.\n---`);
    return 1;
  }
  const paths = runner("git", ["diff", "--cached", "--name-only", "--diff-filter=d", "-z"], {
    cwd,
  });
  if (paths.status !== 0) {
    err("---\ncommit-runner: failed\nreason: unknown\nhint: Inspect the staged changes.\n---");
    return 1;
  }
  const blocked = paths.stdout.split("\0").filter(Boolean).filter(isSecretPath);
  if (blocked.length) {
    err(
      `---\ncommit-runner: failed\nreason: secret\npaths: ${blocked.join(", ")}\nhint: Unstage the listed paths.\n---`,
    );
    return 1;
  }
  const hook = runner("git", ["rev-parse", "--git-path", "hooks/pre-commit"], { cwd });
  let hookInstalled = false;
  if (hook.status === 0) {
    try {
      const path = resolve(cwd, hook.stdout.trim());
      hookInstalled = statSync(path).isFile();
      if (process.platform !== "win32") accessSync(path, constants.X_OK);
    } catch {
      hookInstalled = false;
    }
  }
  if (!hookInstalled) {
    err(
      "---\ncommit-runner: failed\nreason: hooks-not-installed\nhint: Run uv run pre-commit install.\n---",
    );
    return 1;
  }
  let message;
  try {
    message = readFileSync(resolve(cwd, messageFile), "utf8");
  } catch {
    err("---\ncommit-runner: failed\nreason: message\nhint: Provide a readable message file.\n---");
    return 1;
  }
  if (!validateMessage(message)) {
    err(
      "---\ncommit-runner: failed\nreason: message\nhint: Use a Conventional Commit subject.\n---",
    );
    return 1;
  }
  if (
    /^fix(?:\([^()\r\n]+\))?!?: /.test(message) &&
    !/^Introduced by (?:#\d+|unknown: \S.*)\s*$/m.test(message)
  ) {
    err(
      "---\ncommit-runner: failed\nreason: origin\nhint: Add Introduced by #<n> or Introduced by unknown: <why>.\n---",
    );
    return 1;
  }
  const commit = runner("git", ["commit", "--file", resolve(cwd, messageFile)], {
    cwd,
    env: { SKIP: "" },
  });
  if (commit.stdout) out(commit.stdout);
  if (commit.stderr) err(commit.stderr);
  if (commit.status === 0) return 0;
  const { reason, hint } = classifyHookOutput(`${commit.stdout}\n${commit.stderr}`);
  err(`---\ncommit-runner: failed\nreason: ${reason}\nhint: ${hint}\n---`);
  return 1;
}
