import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  parsePolicy,
  renderPreset,
  PRESET_NAMES,
  resolveRecoveryPolicy,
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
  const r = resolveRecoveryPolicy({
    base: fixture("full"),
    head: fixture("relaxed"),
    repo,
    env: on,
  });
  assert.ok(r.proposal.relaxations.length >= 6, r.proposal.relaxations.join("; "));
  assert.equal(r.policy.default_branch.mode, "suggest");
  assert.equal(r.policy.restrictions.maxFiles, 3);
});

test("each preset example is the preset the code defines, so nothing drifts", () => {
  for (const name of PRESET_NAMES) {
    const { policy, status } = parsePolicy(read(`../examples/ci-recovery-presets/${name}.yml`));
    assert.equal(status, "valid", name);
    assert.deepEqual(policy, parsePolicy(renderPreset(name)).policy, name);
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
    // The repair Stage's copy of the patch rules names the policy file it must never edit.
    .filter((p) => !p.endsWith("factory/ci-repair/inspect.mjs"))
    // The Factory's ci-repair Stage reads failed logs only through the one sanitiser, evidence.mjs.
    .filter((p) => !p.endsWith("factory/ci-repair/excerpts.mjs"))
    // The one file that reads the stored recovery records for the report and the dashboard.
    .filter((p) => !p.endsWith("factory/report/recovery-load.mjs"))
    // Doctor reads the policy from the trusted base and judges it; nothing else may.
    .filter((p) => !/factory\/doctor\/(ci-recovery|index)\.mjs$|cli\/src\/+doctor\.mjs$/.test(p))
    // The one file that asks the recovery adapter for the report on a failed verify.
    .filter((p) => !p.endsWith("cli/src/recovery/command.mjs"))
    .filter((p) => /ci-recovery/.test(readFileSync(p, "utf8")));
  assert.deepEqual(users, []);
});
