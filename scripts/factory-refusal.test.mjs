// The refusal vocabulary (#687, ADR 0038): the closed list a reusable's early
// check step sets `refused` from, its fixed Stage-check description, the way
// back from the description, and the fix a maintainer is told.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseRefusal,
  REFUSAL_HARNESSES,
  REFUSAL_SECRETS,
  refusalDescription,
  refusalFix,
  refusalOfDescription,
} from "../cli/src/factory/checks/refusal.mjs";
import { validStageCheck } from "../cli/src/factory/checks/stage-check.mjs";

const VALUES = [
  ...REFUSAL_SECRETS.map((name) => `credential:${name}`),
  "advisories-token",
  ...REFUSAL_HARNESSES.map((name) => `harness:${name}`),
];

test("every value of the list has a fixed description that reads back to it", () => {
  for (const value of VALUES) {
    const description = refusalDescription(value);
    assert.ok(description, value);
    assert.ok(
      validStageCheck({ context: "factory/review", state: "error", description }),
      `${value}: writable`,
    );
    assert.equal(refusalOfDescription(description), value);
    assert.ok(refusalFix(value).length > 20, value);
  }
  assert.equal(refusalDescription("credential:openai_api_key"), "needs secret openai_api_key");
  assert.equal(refusalDescription("advisories-token"), "needs advisories token");
  assert.equal(refusalDescription("harness:opencode"), "harness opencode not wired");
});

test("a value outside the list is no refusal", () => {
  for (const value of [
    "",
    undefined,
    null,
    "credential:",
    "credential:openai_api_key ",
    "credential:other_key",
    "credential:OPENAI_API_KEY",
    "harness:",
    "harness:nonesuch",
    "harness:custom:x",
    "advisories-token\nfoo",
    "ADVISORIES-TOKEN",
    "stolen secret",
  ]) {
    assert.equal(parseRefusal(value), null, JSON.stringify(value));
    assert.equal(refusalDescription(value), null, JSON.stringify(value));
    assert.equal(refusalFix(value), null, JSON.stringify(value));
  }
});

test("a description outside the templates reads back to nothing", () => {
  for (const text of [
    "no valid review result",
    "needs secret",
    "needs secret other_key",
    "needs secret openai_api_key now",
    "harness nonesuch not wired",
    "held for a maintainer",
    "",
    undefined,
  ]) {
    assert.equal(refusalOfDescription(text), null, JSON.stringify(text));
  }
});
