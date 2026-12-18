// Contract for the implement Stage's branch name on the Launcher's path
// (.github/agent-runtime/implement-branch.mjs, ADR 0026): a trusted step makes
// it from `branch_prefix` and `branch_name_template`, never from the agent,
// and the issue's own text reaches it only as plain words.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { branchName, chooseBranch } from "../.github/agent-runtime/implement-branch.mjs";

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
    user: { login: "agent-kit[bot]", type: "Bot" },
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
