// Contract for `agent-kit stage resolve` (cli/): one Conflict resolution
// through the Launcher (ADRs 0024 to 0026). Unlike the other writing Stages its
// sandbox repository holds both sides of a merge back to their merge base, the
// Launcher starts the merge with the `resolve-merge-conflicts` skill's own
// script before the agent runs, and what comes out is the skill's result and a
// git bundle of the one merge commit (none when the resolver asked a question).
// The seeding, the merge and the bundle are run here with real git, on this
// machine, with the sandbox's folders moved under a temporary one. Validating
// and pushing are resolve-conflicts-publish.test.mjs's.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runnerFor } from "../cli/src/exec.mjs";
import * as stage from "../cli/src/stage/resolve-conflicts.mjs";
import { briefOf, copiedIn, isAgentStep, lifecycle } from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, OPENAI_KEY, runStage, stageHost } from "./cli-stage-fixtures.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(ROOT, "skills", "resolve-merge-conflicts");

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const commit = (dir, files, message) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
};

/**
 * A repository whose branch `feature/x` conflicts with `main` in src/price.js:
 * older history, a shared change, then one commit on each side.
 */
function conflicted(shared = {}) {
  const dir = mkdtempSync(join(tmpdir(), "resolve-stage-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "core.autocrlf", "false");
  const old = commit(dir, { "src/price.js": "price = 0\n", "old.txt": "old\n" }, "old");
  const fork = commit(
    dir,
    { "src/price.js": "price = 1\n", "CLAUDE.md": "trusted words\n", ...shared },
    "fork point",
  );
  git(dir, "checkout", "-q", "-b", "feature/x");
  const head = commit(
    dir,
    { "src/price.js": "price = 2\n", "CLAUDE.md": "the branch's words\n" },
    "branch",
  );
  git(dir, "checkout", "-q", "main");
  const base = commit(dir, { "src/price.js": "price = 3\n", "base.txt": "base\n" }, "base");
  git(dir, "checkout", "-q", "feature/x");
  return { dir, old, fork, head, base };
}

const TASK = (base) => ({ branch: "feature/x", base: "main", base_sha: base, paths: [] });

const inputsFor = (task) => [
  { name: stage.TASK_FILE, data: Buffer.from(JSON.stringify(task)) },
  ...stage.SKILL_FILES.map((name) => ({ name, data: readFileSync(join(SKILL, name)) })),
];

const SHAPE = {
  checkoutConfig: [".claude/settings.json", ".mcp.json"],
  instructionFiles: ["CLAUDE.md"],
};

/**
 * The sandbox on this machine: the Launcher's seed files and inputs under a
 * temporary root, and each script run there with `/workspace` and `/agent-kit`
 * moved under it.
 */
async function sandbox(repo) {
  const task = TASK(repo.base);
  // The real path: the skill's script only runs when it is invoked by it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "resolve-sandbox-")));
  const here = (text) =>
    text
      .replaceAll("/agent-kit", `${root}/agent-kit`)
      .replaceAll("/workspace", `${root}/workspace`);
  const sh = (script) => spawnSync("bash", ["-c", here(script)], { encoding: "utf8" });
  const put = (path, data) => {
    const at = join(root, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, data);
  };
  const seed = {
    ...(await stage.mergeSeed({
      runner: runnerFor("deep-scan"),
      root: repo.dir,
      commit: repo.head,
      task,
    })),
    skip: ["CLAUDE.md"],
    added: [],
    task,
  };
  // The copy: the head's files, with the trusted commit's instruction file.
  put("workspace/src/price.js", "price = 2\n");
  put("workspace/old.txt", "old\n");
  put("workspace/CLAUDE.md", "trusted words\n");
  for (const { path, data } of stage.seedFiles(seed)) put(path, data);
  for (const { name, data } of inputsFor(task)) put(`${stage.IN_DIR.slice(1)}/${name}`, data);
  mkdirSync(join(root, "agent-kit", "out"), { recursive: true });
  return { root, sh, seed, task, here };
}

describe("the merge-aware seed", () => {
  it("holds both sides back to the merge base, and nothing older", async () => {
    const repo = conflicted();
    const box = await sandbox(repo);
    const made = box.sh(stage.seedScript(repo.head, box.seed));
    assert.equal(made.status, 0, made.stderr);
    const ws = join(box.root, "workspace");
    assert.equal(git(ws, "merge-base", repo.head, repo.base), repo.fork);
    assert.equal(git(ws, "rev-parse", "refs/heads/feature/x"), repo.head);
    assert.equal(git(ws, "rev-parse", "refs/remotes/origin/main"), repo.base);
    assert.notEqual(
      spawnSync("git", ["cat-file", "-e", `${repo.old}^{commit}`], { cwd: ws }).status,
      0,
      "history older than the merge base stays out",
    );
    assert.equal(git(ws, "status", "--porcelain"), "");
    // The branch is not checked out, so the skill's script can move it.
    assert.equal(spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: ws }).status, 1);
  });

  it("refuses a base the branch already holds", async () => {
    const repo = conflicted();
    await assert.rejects(
      stage.mergeSeed({
        runner: runnerFor("deep-scan"),
        root: repo.dir,
        commit: repo.head,
        task: TASK(repo.fork),
      }),
      /nothing to merge/,
    );
  });

  it("refuses a base the checkout does not have", async () => {
    const repo = conflicted();
    await assert.rejects(
      stage.mergeSeed({
        runner: runnerFor("deep-scan"),
        root: repo.dir,
        commit: repo.head,
        task: TASK("f".repeat(40)),
      }),
      /not a commit this checkout has/,
    );
  });
});

describe("the merge the Launcher starts, and the bundle", () => {
  it("starts the merge with trusted instruction files, and bundles the one merge commit", async () => {
    const repo = conflicted();
    const box = await sandbox(repo);
    assert.equal(box.sh(stage.seedScript(repo.head, box.seed)).status, 0);
    const prepared = box.sh(stage.prepareScript(SHAPE, box.task));
    assert.equal(prepared.status, 0, prepared.stderr);

    const tree = box.here(stage.WORKTREE);
    assert.match(readFileSync(join(tree, "src/price.js"), "utf8"), /^<{7}/m);
    assert.equal(readFileSync(join(tree, "CLAUDE.md"), "utf8"), "trusted words\n");

    // Nothing committed yet: no bundle.
    assert.equal(box.sh(stage.bundleScript(repo.head, box.task)).status, 4);

    writeFileSync(join(tree, "src/price.js"), "price = 5\n");
    const dir = box.here(stage.MERGE_DIR);
    writeFileSync(
      join(dir, "notes.json"),
      JSON.stringify({ files: [{ path: "src/price.js", kept: "both" }], outside: [] }),
    );
    const finished = spawnSync(
      "node",
      [
        box.here(`${stage.IN_DIR}/resolve.mjs`),
        "finish",
        "--dir",
        dir,
        "--notes",
        join(dir, "notes.json"),
        "--test",
        "true",
      ],
      { cwd: box.here(stage.WORKSPACE), encoding: "utf8" },
    );
    assert.equal(finished.status, 0, finished.stderr);
    assert.equal(stage.invalid(readFileSync(join(dir, "result.json"))), null);

    const bundled = box.sh(stage.bundleScript(repo.head, box.task));
    assert.equal(bundled.status, 0, bundled.stderr);
    const bundle = join(mkdtempSync(join(tmpdir(), "resolve-out-")), "branch.bundle");
    copyFileSync(box.here(stage.BUNDLE_PATH), bundle);
    // The host's repository takes it: both parents are its own commits.
    git(repo.dir, "fetch", "-q", bundle, "HEAD:refs/test/merged");
    assert.deepEqual(
      git(repo.dir, "rev-list", "--parents", "-n1", "refs/test/merged").split(" ").slice(1),
      [repo.head, repo.base],
    );
    // The instruction file the sandbox replaced is the merge's own, not the trusted text.
    assert.equal(git(repo.dir, "show", "refs/test/merged:CLAUDE.md"), "the branch's words");
  });

  const SKILL_FILE = ".claude/skills/x/SKILL.md";
  const SHARED = { ".gitignore": "node_modules/\n.venv/\n", [SKILL_FILE]: "trusted skill\n" };

  /** The merge started over a copy where setup installed dependencies. */
  async function preparedWithSetup() {
    const repo = conflicted(SHARED);
    const box = await sandbox(repo);
    const put = (path, text) => {
      const at = join(box.root, "workspace", path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text);
    };
    for (const [path, text] of Object.entries(SHARED)) put(path, text);
    put("node_modules/pkg/index.js", "installed\n");
    put("node_modules/pkg/CLAUDE.md", "a dependency's words\n");
    put(".venv/bin/tool", "installed\n");
    assert.equal(box.sh(stage.seedScript(repo.head, box.seed)).status, 0);
    const shape = { ...SHAPE, instructionFiles: ["CLAUDE.md", ".claude/skills"] };
    const prepared = box.sh(stage.prepareScript(shape, box.task));
    assert.equal(prepared.status, 0, prepared.stderr);
    return box.here(stage.WORKTREE);
  }

  it("replaces a folder of instruction files without nesting it", async () => {
    const tree = await preparedWithSetup();
    assert.equal(readFileSync(join(tree, SKILL_FILE), "utf8"), "trusted skill\n");
    assert.ok(!existsSync(join(tree, ".claude/skills/skills")));
    assert.equal(git(tree, "status", "--porcelain"), "A  base.txt\nUU src/price.js");
  });

  it("gives the tests setup's dependency folders, as they were installed", async () => {
    const tree = await preparedWithSetup();
    // The caller's checks run in the merge's worktree.
    assert.equal(readFileSync(join(tree, "node_modules/pkg/index.js"), "utf8"), "installed\n");
    assert.equal(readFileSync(join(tree, ".venv/bin/tool"), "utf8"), "installed\n");
  });

  it("fails when the merge has no conflict to resolve", async () => {
    const repo = conflicted();
    git(repo.dir, "checkout", "-q", "-b", "clean", repo.fork);
    const clean = commit(repo.dir, { "other.txt": "x\n" }, "clean");
    const box = await sandbox({ ...repo, head: clean });
    assert.equal(box.sh(stage.seedScript(clean, box.seed)).status, 0);
    assert.notEqual(box.sh(stage.prepareScript(SHAPE, box.task)).status, 0);
    assert.ok(!existsSync(box.here(stage.WORKTREE)));
  });
});

describe("the task the trusted step hands in", () => {
  const read = (task) => stage.readTask(inputsFor(task));
  const base = "a".repeat(40);

  it("reads the branch, the base and the paths", () => {
    assert.deepEqual(read({ ...TASK(base), paths: ["src/**"] }).task, {
      ...TASK(base),
      paths: ["src/**"],
    });
  });

  for (const [why, task] of [
    ["a branch that is a shell word", { ...TASK(base), branch: "x;rm -rf /" }],
    ["a base that climbs", { ...TASK(base), base: "../main" }],
    ["a short sha", { ...TASK(base), base_sha: "abc123" }],
    ["paths that are no list", { ...TASK(base), paths: "src" }],
    ["a path with a newline", { ...TASK(base), paths: ["a\nb"] }],
  ]) {
    it(`refuses ${why}`, () => assert.ok(read(task).error));
  }

  it("needs the task and every file of the skill", () => {
    assert.match(stage.readTask([]).error, /resolve-task\.json/);
    const without = inputsFor(TASK(base)).filter((f) => f.name !== "resolve.mjs");
    assert.match(stage.readTask(without).error, /resolve\.mjs/);
  });
});

const SHA = "a".repeat(40);
const RESOLVED = {
  version: 1,
  result: "resolved",
  branch: "feature/x",
  base: "origin/main",
  base_sha: SHA,
  from: SHA,
  head: "b".repeat(40),
  files: [{ path: "a", conflict: "both modified", kept: "both" }],
  outside: [],
  tests: { command: "true", exit_code: 0, output: "" },
};

describe("the Stage result", () => {
  const check = (value) => stage.invalid(Buffer.from(JSON.stringify(value)));

  it("takes the skill's three kinds", () => {
    assert.equal(check(RESOLVED), null);
    const { files: _f, outside: _o, tests: _t, ...rest } = RESOLVED;
    assert.equal(check({ ...rest, result: "needs-decision", head: SHA, questions: [{}] }), null);
    assert.equal(check({ ...rest, result: "wider-paths", head: SHA, paths: [{}] }), null);
  });

  for (const [why, value] of [
    ["another version", { ...RESOLVED, version: 2 }],
    ["another kind", { ...RESOLVED, result: "done" }],
    ["no files", { ...RESOLVED, files: [] }],
    ["a question result with no question", { ...RESOLVED, result: "needs-decision" }],
    ["a short head", { ...RESOLVED, head: "abc" }],
  ]) {
    it(`refuses ${why}`, () => assert.match(check(value), /schema/));
  }

  it("refuses what is not JSON, and what is too big, in the kit's words alone", () => {
    assert.match(stage.invalid(Buffer.from("AGENT-TEXT")), /not JSON/);
    assert.match(stage.invalid(Buffer.alloc(stage.MAX_RESULT_BYTES + 1)), /size cap/);
  });
});

/** Run `agent-kit stage resolve` against the fake sandbox. */
async function resolveRun(args = [], { harnessEnv, extra = {}, task } = {}) {
  const dir = auditRepo();
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  const base = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "-b", "feature/x");
  commit(dir, { "src/app.js": "branch\n" }, "branch");
  git(dir, "checkout", "-q", "-b", "other", base);
  const other = commit(dir, { "src/app.js": "base\n" }, "base");
  git(dir, "checkout", "-q", "feature/x");
  const inputs = mkdtempSync(join(tmpdir(), "resolve-inputs-"));
  const flags = inputsFor(task ?? TASK(other)).flatMap(({ name, data }) => {
    writeFileSync(join(inputs, name), data);
    return ["--input", join(inputs, name)];
  });
  const result = JSON.stringify({ ...RESOLVED, base_sha: other });
  return runStage(dir, [...flags, ...args], {
    command: ["stage", "resolve"],
    host: stageHost({
      report: result,
      resultName: "resolve.json",
      bundle: "# v2 git bundle\nBUNDLE-MARKER\n",
      extra,
    }),
    provingRun: false,
    bundle: true,
    ...(harnessEnv ? { env: harnessEnv } : {}),
  });
}

describe("agent-kit stage resolve", () => {
  it("seeds, starts the merge before the agent, and writes the result and the bundle", async () => {
    const res = await resolveRun();
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /Support Level: documented; Proving run: no/);
    const calls = lifecycle(res).map((a) => a.at(-1));
    const seeded = calls.findIndex((c) => c.includes("index-pack"));
    const started = calls.findIndex((c) => c.includes("started=$(node"));
    const agent = calls.findIndex((c) => c.startsWith("set -eu"));
    assert.ok(seeded !== -1 && seeded < started && started < agent, "seed, merge, agent");
    assert.ok(copiedIn(res).some((e) => e.name === "agent-kit/in/resolve.mjs"));
    assert.match(briefOf(res), /no GitHub credential/);
    assert.ok(briefOf(res).includes(stage.RESULT_PATH));
    assert.ok(res.bundle);
  });

  it("passes a run that asked a question: no commit, no bundle", async () => {
    const res = await resolveRun([], { extra: { "~bundle create": { status: 4 } } });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.bundle, null);
  });

  it("takes AGENT_KIT_RESOLVE_HARNESS for the harness", async () => {
    const res = await resolveRun([], {
      harnessEnv: {
        PATH: "/usr/bin",
        OPENAI_API_KEY: OPENAI_KEY,
        AGENT_KIT_RESOLVE_HARNESS: "codex",
      },
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /^Harness: codex;/m);
  });

  for (const harness of ["cursor", "opencode"]) {
    it(`refuses ${harness} before anything starts`, async () => {
      const res = await resolveRun(["--harness", harness]);
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /REFUSED/);
      assert.ok(!lifecycle(res).some(isAgentStep));
    });
  }

  it("fails before the agent when the merge cannot be started", async () => {
    const res = await resolveRun([], { extra: { "~started=$(node": { status: 1 } } });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /merge could not be started/);
    assert.ok(!lifecycle(res).some(isAgentStep));
  });

  it("refuses a run with no task", async () => {
    const res = await runStage(auditRepo(), [], {
      command: ["stage", "resolve"],
      bundle: true,
      provingRun: false,
    });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /resolve-task\.json/);
  });
});
