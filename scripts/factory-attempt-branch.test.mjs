// The one attempt-branch matcher: `factory/<issue>/attempt-<n>`, both numbers `[1-9][0-9]*`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { attemptOfBranch, isAttemptBranch } from "../cli/src/factory/build/factory.mjs";

test("attempt-1 and attempt-12 are accepted, with their number", () => {
  assert.equal(attemptOfBranch("factory/7/attempt-1", 7), 1);
  assert.equal(attemptOfBranch("factory/7/attempt-12", "7"), 12);
  assert.equal(attemptOfBranch("factory/70/attempt-3"), 3);
});

test("attempt-0 and leading zeros are refused", () => {
  for (const branch of ["factory/7/attempt-0", "factory/7/attempt-01", "factory/7/attempt-007"]) {
    assert.equal(isAttemptBranch(branch, 7), false, branch);
    assert.equal(isAttemptBranch(branch), false, branch);
  }
  assert.equal(isAttemptBranch("factory/07/attempt-1"), false);
  assert.equal(isAttemptBranch("factory/0/attempt-1"), false);
});

test("another task's branch, a suffix, a prefix and a non-string are refused", () => {
  assert.equal(isAttemptBranch("factory/8/attempt-1", 7), false);
  assert.equal(isAttemptBranch("factory/7/attempt-1x", 7), false);
  assert.equal(isAttemptBranch("xfactory/7/attempt-1", 7), false);
  assert.equal(isAttemptBranch(undefined, 7), false);
});
