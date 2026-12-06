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
import { renderRefusalComment } from "../cli/src/factory/sweep/refusal-pause.mjs";
import { validStageCheck } from "../cli/src/factory/checks/stage-check.mjs";

const VALUES = [
  ...REFUSAL_SECRETS.map((name) => `credential:${name}`),
  "advisories-token",
  "threat-pack",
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
  assert.equal(refusalDescription("threat-pack"), "needs threat pack");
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
    "threat-pack ",
    "threat-pack:x",
    "Threat-Pack",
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
    "needs threat pack now",
    "harness nonesuch not wired",
    "held for a maintainer",
    "",
    undefined,
  ]) {
    assert.equal(refusalOfDescription(text), null, JSON.stringify(text));
  }
});

test("the fix names what the engine that raised the refusal reads (#687)", () => {
  // Workflow engine: repository secrets and the Caller.
  assert.match(refusalFix("credential:openai_api_key", "workflow"), /repository secret/);
  assert.match(refusalFix("advisories-token", "workflow"), /AGENT_KIT_ADVISORIES_TOKEN/);
  assert.equal(refusalFix("advisories-token"), refusalFix("advisories-token", "workflow"));
  // Orchestrate engine: its environment and its own token, never a repository secret.
  const key = refusalFix("credential:openai_api_key", "orchestrate");
  assert.match(key, /OPENAI_API_KEY/);
  assert.doesNotMatch(key, /repository secret|Caller/);
  const token = refusalFix("advisories-token", "orchestrate");
  assert.match(token, /AGENT_KIT_GITHUB_TOKEN/);
  assert.doesNotMatch(token, /AGENT_KIT_ADVISORIES_TOKEN|repository secret/);
  assert.match(refusalFix("harness:opencode", "orchestrate"), /AGENT_KIT_HARNESS/);
  // The Threat pack is files on the default branch, the same fix on both engines.
  assert.match(refusalFix("threat-pack", "workflow"), /Threat pack.*default branch/);
  assert.equal(refusalFix("threat-pack", "orchestrate"), refusalFix("threat-pack", "workflow"));
  for (const value of VALUES) {
    assert.ok(refusalFix(value, "orchestrate").length > 20, value);
  }
});

test("the refusal comment carries the fix of the Claim's engine", () => {
  const input = { stage: "review", claim: "r7", value: "credential:openai_api_key" };
  assert.match(renderRefusalComment({ ...input, engine: "workflow" }), /repository secret/);
  const orchestrate = renderRefusalComment({ ...input, engine: "orchestrate" });
  assert.match(orchestrate, /engine's environment/);
  assert.doesNotMatch(orchestrate, /repository secret/);
});

test("the harness fix names each Stage's own variable on each engine (#687)", () => {
  const fix = (stage, engine) => refusalFix("harness:opencode", engine, stage);
  // The security audit reads AGENT_KIT_FACTORY_SECURITY_HARNESS alone, on both engines.
  for (const engine of ["workflow", "orchestrate"]) {
    assert.match(fix("security", engine), /AGENT_KIT_FACTORY_SECURITY_HARNESS/, engine);
    assert.doesNotMatch(fix("security", engine), /AGENT_KIT_HARNESS|AGENT_KIT_<STAGE>/, engine);
  }
  assert.match(fix("review", "orchestrate"), /AGENT_KIT_REVIEW_HARNESS.*AGENT_KIT_HARNESS/);
  assert.match(fix("plan", "orchestrate"), /AGENT_KIT_PLAN_HARNESS/);
  assert.match(fix("build", "orchestrate"), /AGENT_KIT_BUILD_HARNESS/);
  assert.match(fix("build", "workflow"), /AGENT_KIT_IMPLEMENT_HARNESS/);
  const comment = renderRefusalComment({
    stage: "security",
    claim: "s7",
    value: "harness:opencode",
    engine: "orchestrate",
  });
  assert.match(comment, /AGENT_KIT_FACTORY_SECURITY_HARNESS/);
});
