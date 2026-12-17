import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  parsePolicy,
  presetPolicy,
  PRESET_NAMES,
  resolvePolicy,
} from "../cli/src/ci-recovery/policy.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const fixture = (name) => read(`./fixtures/ci-recovery/policy/${name}.yml`);
const repo = { defaultBranch: "main", branches: ["main", "release/1.x"] };
const on = { AGENT_KIT_CI_MONITORING_ENABLED: "true", AGENT_KIT_CI_RECOVERY_ENABLED: "true" };

test("the full fixture reads with every key", () => {
  const { status, policy, problems } = parsePolicy(fixture("full"));
  assert.deepEqual(problems, []);
  assert.equal(status, "valid");
  assert.deepEqual(policy.restrictions, {
    protectedPaths: ["db/migrations/**"],
    maxFiles: 3,
    maxLines: 80,
  });
  assert.equal(policy.pull_requests.forks, "suggest");
  assert.deepEqual(policy.jobs, [
    { name: "Tests", retry: true, recover: true },
    { name: "Slow e2e", retry: false, recover: false },
  ]);
});

test("the malformed and newer-version fixtures are refused with their reasons", () => {
  const bad = parsePolicy(fixture("malformed"));
  assert.equal(bad.status, "invalid");
  assert.equal(bad.problems.length, 2);
  assert.equal(parsePolicy(fixture("future-version")).status, "incompatible");
});

test("the relaxed fixture is judged against the full one and the base still rules", () => {
  const r = resolvePolicy({ base: fixture("full"), head: fixture("relaxed"), repo, env: on });
  assert.ok(r.proposal.relaxations.length >= 6, r.proposal.relaxations.join("; "));
  assert.equal(r.policy.default_branch.mode, "suggest");
  assert.equal(r.policy.restrictions.maxFiles, 3);
});

test("each preset example is the preset the code defines, so nothing drifts", () => {
  for (const name of PRESET_NAMES) {
    const { policy, status } = parsePolicy(read(`../examples/ci-recovery-presets/${name}.yml`));
    assert.equal(status, "valid", name);
    const expected = presetPolicy(name);
    assert.deepEqual(policy.pull_requests, expected.pull_requests);
    assert.deepEqual(policy.default_branch, expected.default_branch);
    assert.deepEqual(policy.workflows, expected.workflows);
  }
});

test("the policy reader reaches no provider, file or process", () => {
  const source = read("../cli/src/ci-recovery/policy.mjs");
  const imports = [...source.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["../factory/plan/risk.mjs", "../yaml-subset.mjs"]);
  for (const banned of [
    "fetch(",
    "process.",
    "Date.now",
    "new Date",
    "child_process",
    "node:fs",
    "writeFile",
  ]) {
    assert.ok(!source.includes(banned), `${banned} found in policy.mjs`);
  }
});

test("nothing outside the CI recovery files imports the policy, so existing installations are unchanged", () => {
  const root = new URL("../cli/src/", import.meta.url);
  const users = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".mjs"))
    .map((e) => `${e.parentPath}/${e.name}`)
    .filter((p) => !p.includes("/ci-recovery/") && !p.endsWith("checks/ci-recovery-policy.mjs"))
    .filter((p) => /ci-recovery/.test(readFileSync(p, "utf8")));
  assert.deepEqual(users, []);
});
