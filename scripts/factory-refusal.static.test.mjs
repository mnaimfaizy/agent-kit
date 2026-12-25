// The refusal vocabulary (#687, ADR 0038): the closed list a reusable's early
// check step sets `refused` from, its fixed Stage-check description, the way
// back from the description, and the fix a maintainer is told.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  parseRefusal,
  REFUSAL_HARNESSES,
  REFUSAL_SECRETS,
  refusalDescription,
  refusalFix,
  refusalOfDescription,
} from "../cli/src/factory/checks/refusal.mjs";
import { describeStageGaps, stageStartupGaps } from "../cli/src/factory/run/secrets.mjs";
import {
  checkRefusal,
  refusalPauseActions,
  renderRefusalComment,
} from "../cli/src/factory/sweep/refusal-pause.mjs";
import { validStageCheck } from "../cli/src/factory/checks/stage-check.mjs";

const VALUES = [
  ...REFUSAL_SECRETS.map((name) => `credential:${name}`),
  "advisories-token",
  "threat-pack",
  "reporting-eligibility",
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
  assert.equal(refusalDescription("reporting-eligibility"), "needs reporting eligibility");
  assert.deepEqual(parseRefusal("reporting-eligibility"), { kind: "reporting-eligibility" });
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
    "reporting-eligibility ",
    "reporting-eligibility:dormant",
    "reporting eligibility",
    "Reporting-Eligibility",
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
  // The Threat pack is files on a branch: the Workflow engine's reusable reads `trusted_branch`
  // when it is set, the Orchestrate engine the default branch.
  assert.match(
    refusalFix("threat-pack", "workflow"),
    /the trusted branch \(`trusted_branch`, else the default branch\)/,
  );
  assert.match(refusalFix("threat-pack", "orchestrate"), /Threat pack.*to the default branch\./);
  assert.doesNotMatch(refusalFix("threat-pack", "orchestrate"), /trusted_branch/);
  assert.equal(refusalFix("threat-pack"), refusalFix("threat-pack", "workflow"));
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

test("the repair Stage's harness fix names its three variables in the order the harness reads them", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    const fix = refusalFix("harness:opencode", engine, "ci-repair");
    assert.match(
      fix,
      /`AGENT_KIT_FACTORY_CI_REPAIR_HARNESS`, `AGENT_KIT_CI_RECOVERY_HARNESS` or `AGENT_KIT_HARNESS`/,
      engine,
    );
    assert.doesNotMatch(fix, /<STAGE>/, engine);
  }
  const comment = renderRefusalComment({
    stage: "ci-repair",
    claim: "r1",
    value: "harness:opencode",
    engine: "workflow",
  });
  assert.match(comment, /the build Stage runs again, on a new branch; the repair is not retried\./);
});

test("the security audit's harness fix names the Support Level, not wiring (#814)", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    const fix = refusalFix("harness:gemini", engine, "security");
    assert.match(fix, /`gemini` is not at Support Level tried or above for it\.$/, engine);
    assert.doesNotMatch(fix, /wired/, engine);
    assert.match(refusalFix("harness:opencode", engine, "review"), /is not wired for it\.$/);
  }
});

test("no engine suggests a Custom harness could run the security audit (#814)", () => {
  for (const engine of ["workflow", "orchestrate"]) {
    const fix = refusalFix("harness:custom", engine, "security");
    assert.match(fix, /AGENT_KIT_FACTORY_SECURITY_HARNESS/, engine);
    assert.match(fix, /the Factory runs no Custom harness on this Stage\.$/, engine);
    assert.doesNotMatch(fix, /Support Level/, engine);
    // Any other Stage keeps its own sentence.
    assert.match(refusalFix("harness:custom", engine, "review"), /`custom` is not wired for it\.$/);
  }
  const start = describeStageGaps(
    stageStartupGaps({
      ANTHROPIC_API_KEY: "k",
      AGENT_KIT_FACTORY_SECURITY_HARNESS: "custom:mine",
    }),
  );
  assert.match(start, /the Factory runs no Custom harness on the security audit/);
  assert.doesNotMatch(start, /Support Level/);
});

test("the docs say what `not wired` means on the security Stage's check (#814)", () => {
  // The check's text is a marker the sweep parses, so it stays and the docs explain it.
  assert.equal(refusalDescription("harness:gemini"), "harness gemini not wired");
  for (const [file, start] of [
    ["docs/factory/security.md", "| the audit was refused"],
    ["docs/factory/pause.md", "| `harness:<name>`"],
  ]) {
    const row = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
      .split("\n")
      .find((line) => line.startsWith(start));
    assert.match(row, /on the security Stage, "not wired" (also )?means .*below .*`tried`/i, file);
  }
});

test("the docs tables list every value and description of the closed list (#684)", () => {
  const root = new URL("../", import.meta.url);
  const pause = readFileSync(new URL("docs/factory/pause.md", root), "utf8");
  const security = readFileSync(new URL("docs/factory/security.md", root), "utf8");
  const errorRow = security.split("\n").find((line) => line.startsWith("| the audit was refused"));
  assert.ok(errorRow, "security.md has the refusal row of its state table");
  const shapes = [
    ["credential:<secret input>", "needs secret <name>", "credential:openai_api_key"],
    ["advisories-token", "needs advisories token", "advisories-token"],
    ["threat-pack", "needs threat pack", "threat-pack"],
    ["reporting-eligibility", "needs reporting eligibility", "reporting-eligibility"],
    ["harness:<name>", "harness <name> not wired", "harness:opencode"],
  ];
  for (const [, , sample] of shapes) assert.ok(VALUES.includes(sample), sample);
  assert.equal(shapes.length, 5, "a new kind of refusal needs a row in both tables");
  for (const [pauseValue, description, sample] of shapes) {
    assert.ok(pause.includes(`\`${pauseValue}\``), `pause.md lists ${pauseValue}`);
    assert.ok(errorRow.includes(`"${description}"`), `security.md lists ${description}`);
    const real = refusalDescription(sample);
    assert.ok(pause.includes(`\`${real}\``) || description.includes("<"), `pause.md shows ${real}`);
  }
  // Every real description is named by its template in both tables.
  for (const value of VALUES) {
    const real = refusalDescription(value);
    const named = shapes.some(([, template]) =>
      new RegExp(`^${template.replace(/<[^>]+>/g, "[a-z_-]+")}$`).test(real),
    );
    assert.ok(named, `${real} has a row`);
  }
});

test("the reporting-eligibility fix names the policy file and the branch each engine reads it from, not a harness (#1172)", () => {
  const workflow = refusalFix("reporting-eligibility", "workflow");
  const orchestrate = refusalFix("reporting-eligibility", "orchestrate");
  for (const fix of [workflow, orchestrate]) {
    assert.match(fix, /^Correct or remove `\.github\/agent-kit\/reporting-policy\.json` on /);
    assert.match(fix, /; the run's log names the reason\.$/);
    assert.doesNotMatch(fix, /harness|secret|token/i);
  }
  assert.match(workflow, /the trusted branch \(`trusted_branch`, else the default branch\)/);
  assert.match(orchestrate, / on the default branch;/);
  assert.equal(refusalFix("reporting-eligibility"), workflow);
  for (const stage of ["security", "review", undefined]) {
    assert.equal(refusalFix("reporting-eligibility", "orchestrate", stage), orchestrate);
  }
});

test("a security check that needs reporting eligibility pauses the task: comment, label, Claim released `paused` (#1172)", () => {
  const check = {
    state: "error",
    description: "needs reporting eligibility",
    createdAt: "2026-12-02T09:45:00Z",
  };
  for (const engine of ["workflow", "orchestrate"]) {
    const claim = {
      stage: "security",
      claim: "s7",
      commentId: 2,
      engine,
      createdAt: "2026-12-02T09:30:00Z",
    };
    const value = checkRefusal(check, claim);
    assert.equal(value, "reporting-eligibility", engine);
    const issue = { number: 7, comments: [] };
    const actions = refusalPauseActions({ issue, claim, value, isEngine: () => true });
    assert.deepEqual(
      actions.map((a) => [a.type, a.label ?? a.reason ?? ""]),
      [
        ["comment", ""],
        ["add-label", "factory:paused"],
        ["release", "paused"],
      ],
      engine,
    );
    assert.ok(actions[0].body.includes(refusalFix(value, engine, "security")), engine);
    assert.match(actions[0].body, /the security Stage runs again on the same head\./);
    // The comment comes from the closed list and the Stage alone: no reason id from the run.
    assert.doesNotMatch(actions[0].body, /dormant|unsupported|source-not-permitted|settings-/);
  }
  // A check older than the Claim is no evidence.
  assert.equal(
    checkRefusal(
      { ...check, createdAt: "2026-12-02T09:00:00Z" },
      {
        createdAt: "2026-12-02T09:30:00Z",
      },
    ),
    null,
  );
});
