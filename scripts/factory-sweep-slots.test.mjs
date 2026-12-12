// Slots, path overlap and blockers (#507): the rules the sweep applies before it
// plans or builds a task. The sweep's whole behaviour is held by the fixtures
// `slots-*`, `overlap-*`, `blockers-*` and `spec-*` in scripts/fixtures/factory/sweep/.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allowedPathsOverlap,
  literalPrefix,
  taskPathsOverlap,
} from "../cli/src/factory/sweep/overlap.mjs";
import { buildReadQuery, parseReadResponse } from "../cli/src/factory/tracker/github.mjs";
import { STATES } from "../cli/src/factory/sweep/states.mjs";

test("the literal part of a path is what comes before its first wildcard", () => {
  assert.equal(literalPrefix("docs/factory/**"), "docs/factory/");
  assert.equal(literalPrefix("cli/src/*.mjs"), "cli/src/");
  assert.equal(literalPrefix("src/a?.mjs"), "src/a");
  assert.equal(literalPrefix("src/[ab]/x"), "src/");
  assert.equal(literalPrefix("src/{a,b}/x"), "src/");
  assert.equal(literalPrefix("README.md"), "README.md");
  assert.equal(literalPrefix("**"), "");
});

test("two paths overlap when the literal part of one is a prefix of the other's", () => {
  assert.equal(allowedPathsOverlap("docs/**", "docs/factory/**"), true);
  assert.equal(allowedPathsOverlap("docs/factory/**", "docs/**"), true);
  assert.equal(allowedPathsOverlap("docs/**", "docs/a.md"), true);
  assert.equal(allowedPathsOverlap("src/a/**", "src/a/b.mjs"), true);
  assert.equal(allowedPathsOverlap("README.md", "README.md"), true);
  assert.equal(allowedPathsOverlap("**", "anything/at/all"), true);
  assert.equal(allowedPathsOverlap("cli/**/x.mjs", "cli/src/y.mjs"), true, "conservative");
});

test("disjoint folders and files do not overlap", () => {
  assert.equal(allowedPathsOverlap("cli/**", "docs/**"), false);
  assert.equal(allowedPathsOverlap("src/a/**", "src/b/**"), false);
  assert.equal(allowedPathsOverlap("src/a.mjs", "src/b.mjs"), false);
  assert.equal(allowedPathsOverlap("docs/*.md", "cli/*.md"), false);
});

test("two tasks overlap when any pair of their paths does", () => {
  assert.equal(taskPathsOverlap(["cli/**", "docs/a.md"], ["docs/**", "x/**"]), true);
  assert.equal(taskPathsOverlap(["cli/**"], ["docs/**"]), false);
  assert.equal(taskPathsOverlap([], ["docs/**"]), false);
});

const parseAll = (node) => {
  const repository = {};
  for (let i = 0; i < STATES.length; i += 1)
    repository[`s${i}`] = { pageInfo: {}, nodes: i === 0 ? [node] : [] };
  return parseReadResponse({ data: { repository } }).issues[0];
};

test("the tracker read asks for the blockers and the sub-issue count, with GET-only reads", () => {
  const query = buildReadQuery();
  assert.match(query, /blockedBy\(first: \d+\)/);
  assert.match(query, /subIssues\(first: 1\) \{ totalCount \}/);
  assert.doesNotMatch(query, /mutation/);
});

test("the tracker read carries each blocker's number and state, and says when the list is cut", () => {
  const issue = parseAll({
    number: 7,
    blockedBy: {
      totalCount: 2,
      nodes: [
        { number: 3, state: "CLOSED" },
        { number: 4, state: "OPEN" },
      ],
    },
    subIssues: { totalCount: 0 },
  });
  assert.deepEqual(issue.blockedBy, [
    { number: 3, state: "CLOSED" },
    { number: 4, state: "OPEN" },
  ]);
  assert.equal(issue.blockedByTruncated, undefined);
  assert.equal(issue.subIssueCount, 0);
  const cut = parseAll({
    number: 8,
    blockedBy: { totalCount: 80, nodes: [{ number: 3, state: "CLOSED" }] },
    subIssues: { totalCount: 25 },
  });
  assert.equal(cut.blockedByTruncated, true);
  assert.equal(cut.subIssueCount, 25);
});

test("a read with no blocker or sub-issue field leaves the issue as before", () => {
  const issue = parseAll({ number: 9 });
  assert.equal("blockedBy" in issue, false);
  assert.equal("subIssueCount" in issue, false);
});
