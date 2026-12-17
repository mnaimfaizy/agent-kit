// Scope after the build: every changed path of every commit against the plan's
// Allowed paths and the forbidden list. A request for more scope (the agent
// stopped before the edit) is not a violation; a submitted out-of-scope
// commit is, and is never an approved checkpoint.
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkScope } from "../cli/src/plan/scope.mjs";

const commit = (sha, ...paths) => ({ sha, paths });
const allowedPaths = ["cli/src/plan/**", "docs/guide.md"];

test("commits inside the scope are within", () => {
  const r = checkScope({
    allowedPaths,
    commits: [commit("a1", "cli/src/plan/x.mjs", "docs/guide.md")],
  });
  assert.equal(r.outcome, "within");
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.checkpointCommits, ["a1"]);
});

test("an out-of-scope intermediate commit is a violation even when a later commit reverts it", () => {
  const r = checkScope({
    allowedPaths,
    commits: [
      commit("a1", "cli/src/plan/x.mjs"),
      commit("b2", "src/outside.mjs"),
      commit("c3", "src/outside.mjs"),
    ],
  });
  assert.equal(r.outcome, "violation");
  assert.deepEqual(r.violations, [
    { commit: "b2", path: "src/outside.mjs", reason: "outside" },
    { commit: "c3", path: "src/outside.mjs", reason: "outside" },
  ]);
});

test("a forbidden file is a violation even where an Allowed path's wildcard covers it", () => {
  const r = checkScope({
    allowedPaths: ["docs/**", "**"],
    commits: [commit("a1", "docs/.env", "x/y/.env", ".git/hooks/pre-commit", "docs/ok.md")],
  });
  assert.equal(r.outcome, "violation");
  assert.deepEqual(
    r.violations.map((v) => [v.path, v.reason]),
    [
      ["docs/.env", "forbidden"],
      ["x/y/.env", "forbidden"],
      [".git/hooks/pre-commit", "forbidden"],
    ],
  );
});

test("an unsafe changed path is outside whatever matches it", () => {
  const r = checkScope({ allowedPaths: ["**"], commits: [commit("a1", "../x")] });
  assert.equal(r.violations[0].reason, "outside");
});

test("a request for more scope, with nothing out of scope committed, is a scope request", () => {
  const r = checkScope({
    allowedPaths,
    commits: [commit("a1", "cli/src/plan/x.mjs")],
    request: { paths: ["src/more/**"] },
  });
  assert.equal(r.outcome, "scope_request");
  assert.deepEqual(r.requested, ["src/more/**"]);
  assert.deepEqual(r.refused, []);
  assert.deepEqual(r.checkpointCommits, ["a1"]);
});

test("a request that names a forbidden path is refused, not carried", () => {
  const r = checkScope({
    allowedPaths,
    commits: [],
    request: { paths: ["src/more/**", ".env", "docs/.env.local"] },
  });
  assert.equal(r.outcome, "scope_request");
  assert.deepEqual(r.requested, ["src/more/**"]);
  assert.deepEqual(r.refused, [".env", "docs/.env.local"]);
});

test("a submitted out-of-scope commit is a violation, whether or not the agent also asked", () => {
  const r = checkScope({
    allowedPaths,
    commits: [commit("a1", "src/outside.mjs")],
    request: { paths: ["src/outside.mjs"] },
  });
  assert.equal(r.outcome, "violation");
  assert.equal(r.checkpoint, false);
});

test("no commit of a violation is an approved checkpoint", () => {
  const r = checkScope({
    allowedPaths,
    commits: [commit("a1", "cli/src/plan/x.mjs"), commit("b2", "src/outside.mjs")],
  });
  assert.equal(r.checkpoint, false);
  assert.deepEqual(r.checkpointCommits, []);
});

test("when safe scope cannot be established a fresh plan is required", () => {
  for (const bad of [[], ["../x/**"], ["/abs/**"], [""], ["a\\b/**"]]) {
    const r = checkScope({ allowedPaths: bad, commits: [commit("a1", "a.mjs")] });
    assert.equal(r.outcome, "fresh_plan_required", JSON.stringify(bad));
    assert.equal(r.action, "replan");
  }
});

test("a leading ** and a mid-path * follow the build's matcher", () => {
  const ok = checkScope({
    allowedPaths: ["**/fixtures/*.json", "src/*/index.mjs"],
    commits: [commit("a1", "a/b/fixtures/x.json", "src/a/index.mjs")],
  });
  assert.equal(ok.outcome, "within");
  const bad = checkScope({
    allowedPaths: ["**/fixtures/*.json", "src/*/index.mjs"],
    commits: [commit("a1", "a/fixtures/deep/x.json", "src/a/b/index.mjs")],
  });
  assert.equal(bad.violations.length, 2);
});

test("the check refuses input that is not the shape it names", () => {
  assert.throws(() => checkScope({ allowedPaths: "a", commits: [] }), /allowedPaths/);
  assert.throws(
    () => checkScope({ allowedPaths: [], commits: [{ sha: "a", paths: [1] }] }),
    /commits/,
  );
});

test("a request for a wildcard folder is not a request for its dotfiles", () => {
  const r = checkScope({ allowedPaths, commits: [], request: { paths: ["docs/**", "**/.env"] } });
  assert.deepEqual(r.requested, ["docs/**"]);
  assert.deepEqual(r.refused, ["**/.env"]);
});
