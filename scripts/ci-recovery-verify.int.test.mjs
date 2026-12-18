import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyProposal } from "../cli/src/ci-recovery/verify-run.mjs";

const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

const SUM_BROKEN = "export const sum = (a, b) => a - b;\n";
const SUM_FIXED = "export const sum = (a, b) => a + b;\n";
const TEST_HEAD = `import { test } from "node:test";
import assert from "node:assert/strict";
import { sum } from "../src/sum.mjs";

test("adds", () => {
  assert.equal(sum(1, 2), 3);
});
`;
const REGRESSION = `
test("adds negatives", () => {
  assert.equal(sum(-1, -2), -3);
});
`;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "verify-int-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "t");
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "test"));
  const commit = (message, files) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", message);
    return git(dir, "rev-parse", "HEAD").trim();
  };
  return { dir, commit };
}

function workspaces(dir) {
  const made = [];
  return {
    made,
    create: async (revision) => {
      const target = mkdtempSync(join(tmpdir(), "verify-ws-"));
      git(dir, "worktree", "add", "--detach", target, revision);
      made.push(target);
      return {
        dir: target,
        dispose: async () => {
          git(dir, "worktree", "remove", "--force", target);
        },
      };
    },
  };
}

const run = (command, { cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    const [bin, ...args] = command.split(" ");
    const child = spawn(bin, args, { cwd, env, stdio: "ignore" });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ status: "timeout" });
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code === 0 ? "pass" : "fail" });
    });
    child.on("error", () => resolve({ status: "fail" }));
  });

test("an additive regression test fails on the starting revision and passes on the proposed one, in separate workspaces", async () => {
  const { dir, commit } = repo();
  try {
    const start = commit("base", { "src/sum.mjs": SUM_BROKEN, "test/sum.test.mjs": TEST_HEAD });
    const proposed = commit("fix", {
      "src/sum.mjs": SUM_FIXED,
      "test/sum.test.mjs": TEST_HEAD + REGRESSION,
    });
    const ws = workspaces(dir);
    const command = `${process.execPath} --test test/sum.test.mjs`;
    const result = await verifyProposal({
      start,
      proposed,
      patch: git(dir, "diff", start, proposed),
      allowedPaths: ["src/**", "test/**"],
      trusted: [command],
      reproduce: [command],
      broader: [command],
      diffOf: async (a, b) => git(dir, "diff", a, b),
      workspaces: ws,
      run,
    });
    assert.equal(result.status, "verified");
    assert.equal(ws.made.length, 2);
    assert.notEqual(ws.made[0], ws.made[1]);
    assert.equal(git(dir, "worktree", "list").trim().split("\n").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a repair that changes nothing the check sees is not reproduced as fixed", async () => {
  const { dir, commit } = repo();
  try {
    const start = commit("base", { "src/sum.mjs": SUM_BROKEN, "test/sum.test.mjs": TEST_HEAD });
    const proposed = commit("noop", { "src/sum.mjs": `${SUM_BROKEN}// x\n` });
    const command = `${process.execPath} --test test/sum.test.mjs`;
    const result = await verifyProposal({
      start,
      proposed,
      patch: git(dir, "diff", start, proposed),
      allowedPaths: ["src/**"],
      trusted: [command],
      reproduce: [command],
      broader: [command],
      diffOf: async (a, b) => git(dir, "diff", a, b),
      workspaces: workspaces(dir),
      run,
    });
    assert.equal(result.status, "still-failing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a test already passing at the starting revision is not proof of a fix", async () => {
  const { dir, commit } = repo();
  try {
    const start = commit("base", { "src/sum.mjs": SUM_FIXED, "test/sum.test.mjs": TEST_HEAD });
    const proposed = commit("add", { "test/sum.test.mjs": TEST_HEAD + REGRESSION });
    const command = `${process.execPath} --test test/sum.test.mjs`;
    const result = await verifyProposal({
      start,
      proposed,
      patch: git(dir, "diff", start, proposed),
      allowedPaths: ["test/**"],
      trusted: [command],
      reproduce: [command],
      broader: [command],
      diffOf: async (a, b) => git(dir, "diff", a, b),
      workspaces: workspaces(dir),
      run,
    });
    assert.equal(result.status, "not-reproduced");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
