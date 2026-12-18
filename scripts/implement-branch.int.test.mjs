// Contract for the implement Stage's branch name on the Launcher's path
// (.github/agent-runtime/implement-branch.mjs, ADR 0026): a trusted step makes
// it from `branch_prefix` and `branch_name_template`, never from the agent,
// and the issue's own text reaches it only as plain words.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  branchName,
  chooseBranch,
  restorePoint,
} from "../.github/agent-runtime/implement-branch.mjs";

const name = (over = {}) =>
  branchName({
    prefix: "claude/",
    template: "",
    issue: "7",
    title: "Add the thing",
    label: null,
    sha: "abcdef0123456789abcdef0123456789abcdef01",
    base: "main",
    now: new Date("2026-12-01T05:06:07Z"),
    taken: () => false,
    ...over,
  });

describe("implement branch name", () => {
  it("defaults to the prefix, the issue number and a timestamp", () => {
    assert.equal(name(), "claude/issue-7-20261201-0506");
  });

  it("keeps the default lower case and within 50 characters", () => {
    const made = name({ prefix: "Agent-Branches/Of/Ours/", issue: "123456" });
    assert.equal(made, made.toLowerCase());
    assert.ok(made.length <= 50);
  });

  it("fills the Caller's template", () => {
    assert.equal(
      name({
        template: "{{prefix}}{{entityType}}/{{entityNumber}}-{{sha}}-{{label}}-{{description}}",
        label: "Type: Bug",
        title: "Fix: the `$(rm -rf)` thing, now please and thanks",
      }),
      "claude/issue/7-abcdef01-type-bug-fix-the-rm-rf-thing",
    );
  });

  it("collapses an empty part of a template", () => {
    assert.equal(
      name({ template: "fix//{{description}}/{{entityNumber}}", title: "日本語" }),
      "fix/7",
    );
  });

  for (const [why, over] of [
    ["is taken", { template: "fix/{{entityNumber}}", taken: (n) => n === "fix/7" }],
    ["is not a valid branch name", { template: "fix..{{entityNumber}}" }],
    ["is the base branch", { template: "main-{{entityNumber}}", base: "main-7" }],
  ]) {
    it(`falls back to the default when the template's name ${why}`, () => {
      assert.equal(name(over), "claude/issue-7-20261201-0506");
    });
  }

  it("numbers a default that is taken", () => {
    assert.equal(
      name({ taken: (n) => n === "claude/issue-7-20261201-0506" }),
      "claude/issue-7-20261201-0506-2",
    );
  });

  it("fails when no name is free or valid", () => {
    assert.throws(() => name({ taken: () => true }), /no free branch name/);
    assert.throws(() => name({ prefix: "bad prefix " }), /no free branch name/);
  });
});

describe("the branch of an issue with an active pull request", () => {
  const HEAD = "a".repeat(40);
  const BASE = "b".repeat(40);
  const env = (over = {}) => ({
    ISSUE: "7",
    BASE_SHA: BASE,
    BASE_BRANCH: "main",
    GITHUB_REPOSITORY: "owner/repo",
    BRANCH_PREFIX: "claude/",
    BRANCH_NAME_TEMPLATE: "",
    ...over,
  });
  const pull = (over = {}) => ({
    number: 10,
    head: { ref: "claude/issue-7-20261201-0000", sha: HEAD, repo: { full_name: "owner/repo" } },
    user: { login: "github-actions[bot]", type: "Bot" },
    body: "Closes #7",
    ...over,
  });
  const choose = ({ pulls = [], live = HEAD, over } = {}) =>
    chooseBranch({
      env: env(over),
      now: new Date("2026-12-01T05:06:07Z"),
      apiAll: () => pulls,
      api: (path) => {
        if (path.includes("/git/ref/heads/")) return { object: { sha: live } };
        if (path.includes("matching-refs")) return [];
        return { title: "Add the thing", labels: [] };
      },
    });

  it("builds on the head of the kit's open pull request", () => {
    assert.deepEqual(choose({ pulls: [pull()] }), {
      name: "claude/issue-7-20261201-0000",
      reused: true,
      start: HEAD,
      duplicates: [],
    });
  });

  it("names a new branch when no pull request is open for the issue", () => {
    const chosen = choose({ pulls: [pull({ body: "Closes #8" })] });
    assert.equal(chosen.reused, false);
    assert.equal(chosen.name, "claude/issue-7-20261201-0506");
  });

  it("stops where a person's pull request is open for the issue, rather than open a second", () => {
    const person = pull({ user: { login: "dana", type: "User" } });
    assert.throws(() => choose({ pulls: [person] }), /not the kit's/);
  });

  it("counts no other bot's pull request as the kit's", () => {
    const other = pull({ user: { login: "dependabot[bot]", type: "Bot" } });
    assert.throws(() => choose({ pulls: [other] }), /not the kit's/);
  });

  it("counts the Consumer's App bot as the kit's", () => {
    const app = pull({ user: { login: "my-app[bot]", type: "Bot" } });
    const chosen = choose({ pulls: [app], over: { KIT_BOTS: "github-actions[bot],my-app[bot]" } });
    assert.equal(chosen.reused, true);
  });

  it("stops when the branch moved between reading the pull request and checking it", () => {
    assert.throws(() => choose({ pulls: [pull()], live: "c".repeat(40) }), /moved/);
  });

  it("refuses a branch that is the base's, and one git would not accept", () => {
    for (const ref of ["main", "bad..name"]) {
      const bad = pull({ head: { ref, sha: HEAD, repo: { full_name: "owner/repo" } } });
      assert.throws(() => choose({ pulls: [bad] }), /not one the kit may build on/, ref);
    }
  });

  it("builds on the oldest of several and says so", () => {
    const newer = pull({
      number: 12,
      head: { ref: "other", sha: "d".repeat(40), repo: { full_name: "owner/repo" } },
    });
    const chosen = choose({ pulls: [newer, pull()] });
    assert.equal(chosen.name, "claude/issue-7-20261201-0000");
    assert.deepEqual(chosen.duplicates, [12]);
  });

  it("never reuses a branch in the Factory, which names each Attempt's own", () => {
    const chosen = choose({
      pulls: [pull()],
      over: { FACTORY: "true", BRANCH_NAME_TEMPLATE: "factory/{{entityNumber}}/attempt-2" },
    });
    assert.equal(chosen.reused, false);
    assert.equal(chosen.name, "factory/7/attempt-2");
  });

  it("reads a pull request of a fork, or one with no body, as none of the kit's", () => {
    const fork = pull({ head: { ref: "x", sha: HEAD, repo: { full_name: "fork/repo" } } });
    assert.throws(() => choose({ pulls: [fork] }), /not the kit's/);
    assert.equal(choose({ pulls: [pull({ body: null })] }).reused, false);
  });
});

describe("recovering the work a stopped run kept", () => {
  const tmp = mkdtempSync(join(tmpdir(), "agent-kit-implement-branch-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const run = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@x.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@x.invalid",
      },
    }).trim();
  let n = 0;

  /** A clone whose origin has `main` and, when `saved` lists commits, the issue's checkpoint branch. */
  function checkout(saved = []) {
    const origin = join(tmp, `o${n}`);
    const clone = join(tmp, `c${n++}`);
    mkdirSync(origin);
    run(origin, "init", "-q", "--bare", "-b", "main");
    const seed = `${clone}-seed`;
    mkdirSync(seed);
    run(seed, "init", "-q", "-b", "main");
    writeFileSync(join(seed, "base.txt"), "base\n");
    run(seed, "add", "-A");
    run(seed, "commit", "-qm", "base");
    run(seed, "push", "-q", origin, "main");
    for (const files of saved) {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(seed, path)), { recursive: true });
        writeFileSync(join(seed, path), text);
      }
      run(seed, "add", "-A");
      run(seed, "commit", "-qm", "saved");
    }
    if (saved.length)
      run(seed, "push", "-q", origin, "HEAD:refs/heads/agent-kit/checkpoints/issue-7");
    run(tmp, "clone", "-q", origin, clone);
    return clone;
  }
  const point = (clone, over = {}) =>
    restorePoint({
      git: (args) => run(clone, ...args),
      issue: "7",
      base: "main",
      allowed: ["docs/**", "src/c.mjs"],
      covers: (glob, path) =>
        glob.endsWith("/**") ? path.startsWith(glob.slice(0, -2)) : glob === path,
      isForbidden: (path) => path === ".env",
      ...over,
    });

  it("starts on the saved work when the revised plan still allows every commit", () => {
    const clone = checkout([{ "docs/a.md": "a\n" }, { "src/c.mjs": "c\n" }]);
    const found = point(clone);
    assert.equal(found.action, "restore");
    assert.equal(found.start, run(clone, "rev-parse", "origin/agent-kit/checkpoints/issue-7"));
  });

  it("starts from the plan when no checkpoint was kept", () => {
    const found = point(checkout());
    assert.equal(found.action, "start");
    assert.equal(found.start, undefined);
  });

  it("restarts from the revised plan when it no longer allows a commit, even one a later commit undid", () => {
    const clone = checkout([{ "docs/a.md": "a\n" }, { "other/x.js": "x\n" }]);
    const found = point(clone);
    assert.equal(found.action, "restart");
    assert.equal(found.start, undefined);
    assert.match(found.reasons[0], /does not allow/);
  });

  it("restarts from the plan for a checkpoint that holds nothing the base lacks", () => {
    const clone = checkout();
    run(clone, "push", "-q", "origin", "HEAD:refs/heads/agent-kit/checkpoints/issue-7");
    run(clone, "fetch", "-q", "origin");
    const found = point(clone);
    assert.equal(found.action, "restart");
    assert.match(found.reasons[0], /holds no work/);
  });

  it("restarts from the plan for a forbidden path and for a link", () => {
    assert.equal(point(checkout([{ ".env": "x\n" }]), { allowed: ["**"] }).action, "restart");
    const clone = checkout([{ "docs/a.md": "a\n" }]);
    // A symbolic link, committed in the checkpoint on origin.
    const seed = `${clone}-seed`;
    symlinkSync("docs/a.md", join(seed, "docs/link.md"));
    run(seed, "add", "-A");
    run(seed, "commit", "-qm", "link");
    run(
      seed,
      "push",
      "-q",
      "-f",
      run(clone, "remote", "get-url", "origin"),
      "HEAD:refs/heads/agent-kit/checkpoints/issue-7",
    );
    run(clone, "fetch", "-q", "origin");
    assert.match(point(clone).reasons[0], /link/);
  });

  it("restarts from the plan for a checkpoint with a merge in it", () => {
    const clone = checkout([{ "docs/a.md": "a\n" }]);
    const seed = `${clone}-seed`;
    run(seed, "checkout", "-q", "-b", "side", "main");
    mkdirSync(join(seed, "docs"), { recursive: true });
    writeFileSync(join(seed, "docs/side.txt"), "s\n");
    run(seed, "add", "-A");
    run(seed, "commit", "-qm", "side");
    run(seed, "checkout", "-q", "-");
    run(seed, "merge", "-q", "--no-ff", "-m", "merge", "side");
    run(
      seed,
      "push",
      "-q",
      "-f",
      run(clone, "remote", "get-url", "origin"),
      "HEAD:refs/heads/agent-kit/checkpoints/issue-7",
    );
    run(clone, "fetch", "-q", "origin");
    assert.match(point(clone).reasons[0], /straight line/);
  });

  it("is a command that writes the start for the next job, and nothing when there is none", () => {
    const clone = checkout([{ "docs/a.md": "a\n" }]);
    const paths = join(tmp, "paths.txt");
    writeFileSync(paths, "docs/**\n");
    const output = join(tmp, "output");
    writeFileSync(output, "");
    const script = fileURLToPath(
      new URL("../.github/agent-runtime/implement-branch.mjs", import.meta.url),
    );
    const go = (file) =>
      spawnSync(process.execPath, [script, "recover", "--paths", file], {
        cwd: clone,
        encoding: "utf8",
        env: { ...process.env, ISSUE: "7", BASE_BRANCH: "main", GITHUB_OUTPUT: output },
      });
    assert.equal(go(paths).status, 0);
    assert.equal(
      readFileSync(output, "utf8"),
      `start=${run(clone, "rev-parse", "origin/agent-kit/checkpoints/issue-7")}\n`,
    );
    writeFileSync(output, "");
    writeFileSync(paths, "src/**\n");
    assert.equal(go(paths).status, 0);
    assert.equal(readFileSync(output, "utf8"), "");
    assert.equal(go(join(tmp, "missing.txt")).status, 1);
  });
});
