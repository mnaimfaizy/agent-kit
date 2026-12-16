// Contract for the implement Stage's branch name on the Launcher's path
// (.github/agent-runtime/implement-branch.mjs, ADR 0026): a trusted step makes
// it from `branch_prefix` and `branch_name_template`, never from the agent,
// and the issue's own text reaches it only as plain words.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { branchName } from "../.github/agent-runtime/implement-branch.mjs";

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
