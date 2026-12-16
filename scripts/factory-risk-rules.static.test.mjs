// The risk rules (#502): read from the base branch, the higher of the planner's
// tier and the rules' wins, a raise is named by rule id, and a missing or
// unreadable file makes the plan `high`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  parseRiskRules,
  pathsOverlap,
  riskTier,
  RULES_MISSING,
  RULES_UNREADABLE,
} from "../cli/src/factory/plan/risk.mjs";

const BLUEPRINT = readFileSync(
  new URL("../examples/factory/risk-rules.json", import.meta.url),
  "utf8",
);
const rules = (list) => parseRiskRules(JSON.stringify({ rules: list }));
const tier = (parsed, over = {}) =>
  riskTier({ planner: "low", parsed, allowedPaths: ["docs/**"], size: "s", labels: [], ...over });

test("the blueprint parses, and its ids are the defaults the spec names", () => {
  const parsed = parseRiskRules(BLUEPRINT);
  assert.equal(parsed.status, "ok");
  const ids = parsed.rules.map((r) => r.id);
  for (const id of [
    "workflows",
    "codeowners",
    "auth",
    "secrets",
    "migrations",
    "factory-config",
    "security-label",
    "dependencies",
    "large-task",
  ]) {
    assert.ok(ids.includes(id), id);
  }
});

test("the blueprint puts workflows high and a docs change low", () => {
  const parsed = parseRiskRules(BLUEPRINT);
  assert.deepEqual(tier(parsed, { allowedPaths: [".github/workflows/ci.yml"] }), {
    risk: "high",
    raisedBy: ["workflows"],
  });
  assert.deepEqual(tier(parsed, { allowedPaths: ["docs/**"] }), { risk: "low", raisedBy: [] });
  assert.deepEqual(tier(parsed, { allowedPaths: ["src/auth/login.ts"] }), {
    risk: "high",
    raisedBy: ["auth"],
  });
  assert.deepEqual(tier(parsed, { allowedPaths: ["cli/package.json"] }), {
    risk: "medium",
    raisedBy: ["dependencies"],
  });
  assert.deepEqual(tier(parsed, { size: "l" }), { risk: "medium", raisedBy: ["large-task"] });
  assert.deepEqual(tier(parsed, { labels: ["security"] }), {
    risk: "high",
    raisedBy: ["security-label"],
  });
});

test("the higher of the planner's tier and the rules' wins, and a planner cannot talk it down", () => {
  const parsed = rules([{ id: "r", tier: "medium", when: { paths: ["src/**"] } }]);
  assert.deepEqual(tier(parsed, { planner: "low", allowedPaths: ["src/a.js"] }), {
    risk: "medium",
    raisedBy: ["r"],
  });
  assert.deepEqual(tier(parsed, { planner: "high", allowedPaths: ["src/a.js"] }), {
    risk: "high",
    raisedBy: [],
  });
  assert.deepEqual(tier(parsed, { planner: "medium", allowedPaths: ["src/a.js"] }), {
    risk: "medium",
    raisedBy: [],
  });
});

test("risk_raised_by lists every rule above the planner's tier, in file order", () => {
  const parsed = rules([
    { id: "a", tier: "high", when: { paths: ["x/**"] } },
    { id: "b", tier: "medium", when: { paths: ["x/**"] } },
    { id: "c", tier: "low", when: { paths: ["x/**"] } },
  ]);
  assert.deepEqual(tier(parsed, { allowedPaths: ["x/y"] }), { risk: "high", raisedBy: ["a", "b"] });
});

test("a missing risk rules file makes the plan high and says so", () => {
  assert.deepEqual(tier(parseRiskRules(null)), { risk: "high", raisedBy: [RULES_MISSING] });
  assert.deepEqual(tier(parseRiskRules(undefined), { planner: "high" }), {
    risk: "high",
    raisedBy: [],
  });
});

test("an unreadable risk rules file makes the plan high and says so", () => {
  const bad = [
    "not json",
    "[]",
    "null",
    '{"rules": {}}',
    '{"rules": [], "extra": 1}',
    '{"rules": [{"id": "a", "tier": "urgent", "when": {"paths": ["x"]}}]}',
    '{"rules": [{"id": "A B", "tier": "low", "when": {"paths": ["x"]}}]}',
    '{"rules": [{"id": "a", "tier": "low", "when": {}}]}',
    '{"rules": [{"id": "a", "tier": "low", "when": {"paths": ["x"], "size": ["s"]}}]}',
    '{"rules": [{"id": "a", "tier": "low", "when": {"paths": []}}]}',
    '{"rules": [{"id": "a", "tier": "low", "when": {"size": ["xl"]}}]}',
    '{"rules": [{"id": "a", "tier": "low", "when": {"paths": ["x"]}, "note": 1}]}',
    '{"rules": [{"id": "a", "tier": "low", "when": {"paths": ["x"]}}, {"id": "a", "tier": "low", "when": {"paths": ["y"]}}]}',
  ];
  for (const text of bad) {
    assert.deepEqual(
      tier(parseRiskRules(text)),
      { risk: "high", raisedBy: [RULES_UNREADABLE] },
      text,
    );
  }
});

test("an empty rule list is readable and raises nothing", () => {
  assert.deepEqual(tier(rules([])), { risk: "low", raisedBy: [] });
});

test("an Allowed path and a rule glob overlap by the files they name", () => {
  const yes = [
    [".github/workflows/ci.yml", ".github/**"],
    [".github", ".github/**"],
    [".github/workflows", ".github/workflows/*.yml"],
    [".github/**", ".github/agent-factory/**"],
    ["**", "package.json"],
    ["docs/auth/**", "**/auth/**"],
    ["cli/package.json", "**/package.json"],
    ["CODEOWNERS", "CODEOWNERS"],
  ];
  const no = [
    ["docs/**", ".github/**"],
    ["docs/**", "**/auth/**"],
    ["src/author.js", "**/auth/**"],
    ["cli/package.jsonx", "**/package.json"],
    [".githubx/a", ".github/**"],
    ["src/**", "package.json"],
  ];
  for (const [a, g] of yes) assert.equal(pathsOverlap(a, g), true, `${a} ~ ${g}`);
  for (const [a, g] of no) assert.equal(pathsOverlap(a, g), false, `${a} ~ ${g}`);
});
