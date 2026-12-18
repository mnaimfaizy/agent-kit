// The one attempt-branch matcher: `factory/<issue>/attempt-<n>`, both numbers `[1-9][0-9]*`.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  latestAttemptBranch,
  priorAttemptBranches,
} from "../cli/src/factory/build/attempt-branch.mjs";
import {
  attemptOfBranch,
  isAnyAttemptBranch,
  isAttemptBranch,
} from "../cli/src/factory/build/factory.mjs";

test("attempt-1 and attempt-12 are accepted, with their number", () => {
  assert.equal(attemptOfBranch("factory/7/attempt-1", 7), 1);
  assert.equal(attemptOfBranch("factory/7/attempt-12", "7"), 12);
  assert.equal(isAnyAttemptBranch("factory/70/attempt-3"), true);
});

test("attempt-0 and leading zeros are refused", () => {
  for (const branch of ["factory/7/attempt-0", "factory/7/attempt-01", "factory/7/attempt-007"]) {
    assert.equal(isAttemptBranch(branch, 7), false, branch);
    assert.equal(isAnyAttemptBranch(branch), false, branch);
  }
  assert.equal(isAnyAttemptBranch("factory/07/attempt-1"), false);
  assert.equal(isAnyAttemptBranch("factory/0/attempt-1"), false);
});

test("another task's branch, a suffix, a prefix and a non-string are refused", () => {
  assert.equal(isAttemptBranch("factory/8/attempt-1", 7), false);
  assert.equal(isAttemptBranch("factory/7/attempt-1x", 7), false);
  assert.equal(isAttemptBranch("xfactory/7/attempt-1", 7), false);
  assert.equal(isAttemptBranch(undefined, 7), false);
});

test("a missing or malformed issue refuses every branch, so a guard fails closed", () => {
  for (const issue of [undefined, null, "", "0", "07", "1e3", NaN, 0, -1, 1.5]) {
    assert.equal(isAttemptBranch("factory/7/attempt-1", issue), false, String(issue));
    assert.equal(isAttemptBranch("factory/0/attempt-1", issue), false, String(issue));
  }
});

test("the earlier Attempts' branches of the task are found, newest first", () => {
  const branches = [
    "factory/7/attempt-1",
    "factory/7/attempt-3",
    "factory/7/attempt-2",
    "factory/7/attempt-4",
    "factory/8/attempt-1",
    "factory/7/attempt-02",
    "claude/issue-7-x",
    "factory/7/attempt-3",
  ];
  assert.deepEqual(priorAttemptBranches(branches, 7, 4), [
    { branch: "factory/7/attempt-3", attempt: 3 },
    { branch: "factory/7/attempt-2", attempt: 2 },
    { branch: "factory/7/attempt-1", attempt: 1 },
  ]);
  assert.deepEqual(latestAttemptBranch(branches, "7", 4), {
    branch: "factory/7/attempt-3",
    attempt: 3,
  });
});

test("a first Attempt, a bad Attempt number or a bad list has no earlier branch", () => {
  assert.deepEqual(priorAttemptBranches(["factory/7/attempt-1"], 7, 1), []);
  assert.equal(latestAttemptBranch(["factory/7/attempt-1"], 7, 0), null);
  assert.equal(latestAttemptBranch(["factory/7/attempt-1"], 7, 1.5), null);
  assert.equal(latestAttemptBranch(undefined, 7, 3), null);
  assert.equal(latestAttemptBranch(["factory/7/attempt-1"], undefined, 3), null);
});
