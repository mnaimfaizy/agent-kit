import { test } from "node:test";
import assert from "node:assert/strict";
import {
  authorise,
  parsePolicy,
  presetPolicy,
  PRESET_NAMES,
  renderPreset,
  resolveModels,
  resolveRecoveryPolicy,
} from "../cli/src/ci-recovery/policy.mjs";
import { checkCiRecoveryPolicy } from "../cli/src/checks/ci-recovery-policy.mjs";

const BASE = [
  "version: 1",
  "workflows:",
  "  - CI",
  "branches:",
  "  default: main",
  "  additional:",
  '    - pattern: "release/*"',
  "      mode: suggest",
  "pull_requests:",
  "  mode: repair",
  '  forks: "off"',
  "default_branch:",
  "  mode: draft-pr",
  "jobs:",
  "  - name: Tests",
  "    retry: true",
  "",
].join("\n");
const repo = { defaultBranch: "main", branches: ["main", "release/1.x"] };
const on = { AGENT_KIT_CI_MONITORING_ENABLED: "true", AGENT_KIT_CI_RECOVERY_ENABLED: "true" };
const pr = { kind: "pull-request" };
const small = { paths: ["src/a.mjs"], files: 1, lines: 10, created: 0, deleted: 0 };
const ask = (resolved, over) =>
  authorise(resolved, {
    action: "repair-code",
    workflow: "CI",
    job: "Tests",
    target: pr,
    change: small,
    ...over,
  });

test("a valid policy and both switches allow a bounded repair on a pull request", () => {
  const r = resolveRecoveryPolicy({ base: BASE, repo, env: on });
  assert.equal(r.status, "valid");
  assert.deepEqual(ask(r, {}), {
    allowed: true,
    reasons: [],
    destination: "existing-pull-request",
  });
});

test("a malformed file blocks automated edits and leaves monitoring on the default branch", () => {
  const r = resolveRecoveryPolicy({ base: "version: 1\nworkflows: nope\n", repo, env: on });
  assert.equal(r.status, "invalid");
  assert.equal(r.automation.allowed, false);
  assert.equal(ask(r, {}).allowed, false);
  assert.deepEqual(
    authorise(r, {
      action: "monitor",
      workflow: "Anything",
      target: { kind: "branch", name: "main" },
    }),
    { allowed: true, reasons: [] },
  );
  assert.equal(
    authorise(r, { action: "monitor", workflow: "CI", target: { kind: "branch", name: "dev" } })
      .allowed,
    false,
  );
});

test("an unknown key, a bad mode and a bad limit are each named", () => {
  const p = parsePolicy(
    "version: 1\nworkflows:\n  - CI\nsurprise: 1\npull_requests:\n  mode: yolo\nrestrictions:\n  max_files: 0\n",
  );
  assert.equal(p.status, "invalid");
  assert.equal(p.problems.length, 3);
});

test("a missing file and a newer version are not valid and not the same", () => {
  assert.equal(resolveRecoveryPolicy({ base: null, repo, env: on }).status, "absent");
  assert.equal(
    resolveRecoveryPolicy({ base: "version: 2\nworkflows:\n  - CI\n", repo, env: on }).status,
    "incompatible",
  );
  assert.equal(resolveRecoveryPolicy({ base: null, repo, env: on }).automation.allowed, false);
});

test("an explicit primary branch the repository lacks blocks automation and keeps the real default", () => {
  const r = resolveRecoveryPolicy({
    base: BASE.replace("default: main", "default: trunk"),
    repo,
    env: on,
  });
  assert.equal(r.status, "unresolved");
  assert.match(r.problems[0], /trunk/);
  assert.deepEqual(r.monitoring.branches, ["main"]);
  assert.equal(ask(r, {}).allowed, false);
});

test("a literal additional branch the repository lacks is unresolved; a glob needs no match", () => {
  const lacking = BASE.replace('"release/*"', "release/2.x");
  assert.equal(resolveRecoveryPolicy({ base: lacking, repo, env: on }).status, "unresolved");
  assert.equal(
    resolveRecoveryPolicy({ base: BASE, repo: { ...repo, branches: ["main"] }, env: on }).status,
    "valid",
  );
});

test("a primary that is not the actual default protects both", () => {
  const r = resolveRecoveryPolicy({
    base: BASE.replace("default: main", "default: stable"),
    repo: { defaultBranch: "main", branches: ["main", "stable"] },
    env: on,
  });
  assert.deepEqual(r.monitoring.branches, ["stable", "main"]);
  const on2 = (name) =>
    authorise(r, { action: "suggest", workflow: "CI", target: { kind: "branch", name } });
  assert.equal(on2("stable").allowed, true);
  assert.equal(on2("main").allowed, true);
});

test("a change that relaxes its own policy is judged and never obeyed", () => {
  const head = BASE.replace("mode: suggest", "mode: draft-pr").replace(
    "retry: true",
    "retry: true\n  - name: Lint\n    retry: true",
  );
  const r = resolveRecoveryPolicy({ base: BASE, head, repo, env: on });
  assert.equal(r.proposal.requiresHuman, true);
  assert.ok(r.proposal.relaxations.some((x) => /release\/\*/.test(x)));
  assert.ok(r.proposal.relaxations.some((x) => /Lint/.test(x)));
  assert.equal(r.policy.pull_requests.mode, "repair");
  assert.equal(r.policy.jobs.length, 1);
  assert.equal(ask(r, { job: "Lint", action: "retry-job" }).allowed, false);
});

test("dropping a protected path, raising a limit and allowing forks are each a relaxation", () => {
  const base = `${BASE}restrictions:\n  protected_paths:\n    - "db/**"\n`;
  const head = base
    .replace('    - "db/**"\n', "")
    .replace("restrictions:", "restrictions:\n  max_files: 40")
    .replace('forks: "off"', 'forks: "suggest"');
  const { relaxations } = resolveRecoveryPolicy({ base, head, repo, env: on }).proposal;
  assert.equal(relaxations.length, 3);
});

test("a change that only narrows reports no relaxation but still needs a person", () => {
  const head = BASE.replace("mode: repair", "mode: notify");
  const { proposal } = resolveRecoveryPolicy({ base: BASE, head, repo, env: on });
  assert.deepEqual(proposal.relaxations, []);
  assert.equal(proposal.requiresHuman, true);
});

test("an unchanged file and an unevaluated change carry no proposal", () => {
  assert.equal(resolveRecoveryPolicy({ base: BASE, head: BASE, repo, env: on }).proposal, null);
  assert.equal(resolveRecoveryPolicy({ base: BASE, repo, env: on }).proposal, null);
});

test("a change that adds a policy where the base has none is a relaxation with no authority", () => {
  const r = resolveRecoveryPolicy({ base: null, head: BASE, repo, env: on });
  assert.equal(r.proposal.relaxations.length, 1);
  assert.equal(r.policy, null);
  assert.equal(ask(r, {}).allowed, false);
});

test("a broken head file is reported, not read", () => {
  const r = resolveRecoveryPolicy({
    base: BASE,
    head: "version: 1\nworkflows: x\n",
    repo,
    env: on,
  });
  assert.ok(r.proposal.problems.length > 0);
  assert.equal(r.status, "valid");
});

test("missing enablement blocks automation but not authorised monitoring, and each switch stands alone", () => {
  const monitorOnly = resolveRecoveryPolicy({
    base: BASE,
    repo,
    env: { AGENT_KIT_CI_MONITORING_ENABLED: "true" },
  });
  assert.equal(ask(monitorOnly, {}).allowed, false);
  assert.match(ask(monitorOnly, {}).reasons[0], /RECOVERY_ENABLED/);
  assert.equal(
    authorise(monitorOnly, { action: "notify", workflow: "CI", target: pr }).allowed,
    true,
  );
  const recoveryOnly = resolveRecoveryPolicy({
    base: BASE,
    repo,
    env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
  });
  assert.equal(recoveryOnly.monitoring.allowed, false);
  assert.equal(
    authorise(recoveryOnly, { action: "monitor", workflow: "CI", target: pr }).allowed,
    false,
  );
  assert.equal(ask(recoveryOnly, {}).allowed, true);
  const neither = resolveRecoveryPolicy({ base: BASE, repo, env: {} });
  assert.equal(neither.automation.allowed, false);
  assert.equal(neither.monitoring.allowed, false);
  assert.equal(
    resolveRecoveryPolicy({ base: BASE, repo, env: { AGENT_KIT_CI_RECOVERY_ENABLED: "yes" } })
      .enablement.recovery,
    false,
  );
});

test("a retry needs both recovery and the job's own retry permission", () => {
  const r = resolveRecoveryPolicy({ base: BASE, repo, env: on });
  assert.equal(
    authorise(r, { action: "retry-job", workflow: "CI", job: "Tests", target: pr }).allowed,
    true,
  );
  assert.equal(
    authorise(r, { action: "retry-job", workflow: "CI", job: "Build", target: pr }).allowed,
    false,
  );
});

test("an unselected workflow and an excluded job are refused", () => {
  const r = resolveRecoveryPolicy({
    base: `${BASE}`.replace("    retry: true", "    retry: true\n    recover: false"),
    repo,
    env: on,
  });
  assert.equal(ask(r, { workflow: "Other" }).allowed, false);
  assert.match(ask(r, {}).reasons.join(), /excluded/);
});

test("fork recovery is off by default, suggestions only when opted in, and never a repair", () => {
  const fork = { kind: "pull-request", fork: true };
  const off = resolveRecoveryPolicy({ base: BASE, repo, env: on });
  assert.equal(ask(off, { target: fork, action: "suggest", change: undefined }).allowed, false);
  const opted = resolveRecoveryPolicy({
    base: BASE.replace('forks: "off"', 'forks: "suggest"'),
    repo,
    env: on,
  });
  assert.equal(ask(opted, { target: fork, action: "suggest", change: undefined }).allowed, true);
  assert.equal(
    ask(opted, { target: fork, action: "investigate", change: undefined }).allowed,
    true,
  );
  assert.equal(ask(opted, { target: fork }).allowed, false);
  assert.equal(ask(opted, { target: fork, action: "retry-job" }).allowed, false);
});

test("mandatory protected paths cannot be unprotected and a Consumer can add more", () => {
  const r = resolveRecoveryPolicy({
    base: `${BASE}restrictions:\n  protected_paths:\n    - "db/**"\n`,
    repo,
    env: on,
  });
  for (const path of [
    ".github/workflows/ci.yml",
    ".github/actions/x/action.yml",
    "AGENTS.md",
    "docs/CLAUDE.md",
    ".agents/skills/a/SKILL.md",
    "ci-recovery.config.yml",
    "db/001.sql",
  ]) {
    const out = ask(r, { change: { ...small, paths: [path] } });
    assert.equal(out.allowed, false, path);
    assert.match(out.reasons.join(), /protected/);
  }
});

test("a repair is held to its size, and may create or delete nothing", () => {
  const r = resolveRecoveryPolicy({ base: BASE, repo, env: on });
  assert.equal(ask(r, { change: { ...small, files: 6 } }).allowed, false);
  assert.equal(ask(r, { change: { ...small, lines: 151 } }).allowed, false);
  assert.equal(ask(r, { change: { ...small, created: 1 } }).allowed, false);
  assert.equal(ask(r, { change: { ...small, deleted: 1 } }).allowed, false);
  assert.equal(ask(r, { change: undefined }).allowed, false);
  const tight = resolveRecoveryPolicy({
    base: `${BASE}restrictions:\n  max_files: 1\n  max_lines: 5\n`,
    repo,
    env: on,
  });
  assert.equal(ask(tight, { change: { ...small, lines: 6 } }).allowed, false);
});

test("a branch mode is the lowest of every rule that matches, and a repair there goes to a new pull request", () => {
  const r = resolveRecoveryPolicy({
    base: BASE.replace("default: main", "default: main"),
    repo,
    env: on,
  });
  const branch = (name, action) =>
    authorise(r, { action, workflow: "CI", target: { kind: "branch", name }, change: small });
  assert.equal(branch("release/1.x", "suggest").allowed, true);
  assert.equal(branch("release/1.x", "repair-code").allowed, false);
  assert.equal(branch("main", "repair-code").destination, "new-corrective-pull-request");
  assert.equal(branch("feature/x", "suggest").allowed, false);
  const narrowed = resolveRecoveryPolicy({
    base: BASE.replace('"release/*"', '"main"').replace("mode: suggest", "mode: issue"),
    repo,
    env: on,
  });
  assert.equal(
    authorise(narrowed, {
      action: "repair-code",
      workflow: "CI",
      target: { kind: "branch", name: "main" },
      change: small,
    }).allowed,
    false,
  );
});

test("a monitor preset permits notices only; each preset climbs the ladder", () => {
  const can = (name, action, target) => {
    const r = resolveRecoveryPolicy({ base: renderPreset(name), repo, env: on });
    return authorise(r, { action, workflow: "CI", target, change: small }).allowed;
  };
  const main = { kind: "branch", name: "main" };
  assert.deepEqual(
    PRESET_NAMES.map((n) => can(n, "investigate", pr)),
    [false, true, true, true],
  );
  assert.deepEqual(
    PRESET_NAMES.map((n) => can(n, "repair-code", pr)),
    [false, false, true, true],
  );
  assert.deepEqual(
    PRESET_NAMES.map((n) => can(n, "investigate", main)),
    [false, true, true, true],
  );
  assert.deepEqual(
    PRESET_NAMES.map((n) => can(n, "suggest", main)),
    [false, false, true, true],
  );
  assert.deepEqual(
    PRESET_NAMES.map((n) => can(n, "repair-code", main)),
    [false, false, false, true],
  );
});

test("a preset carries no enablement and every preset reads back as itself", () => {
  for (const name of PRESET_NAMES) {
    const p = parsePolicy(renderPreset(name));
    assert.equal(p.status, "valid", name);
    assert.equal(p.policy.pull_requests.forks, "off");
    assert.equal(
      resolveRecoveryPolicy({ base: renderPreset(name), repo, env: {} }).automation.allowed,
      false,
    );
    assert.equal(presetPolicy(name).evidence.access, "metadata");
  }
  assert.throws(() => presetPolicy("reckless"), /preset must be one of/);
});

test("model and effort overrides are independent of each other and of the repair settings", () => {
  const settings = { harness: "claude-code", model: "stub", effort: "low" };
  assert.deepEqual(resolveModels({}, settings), {
    repair: { harness: "claude-code", model: "stub", effort: "low" },
    diagnosis: { harness: "claude-code", model: "stub", effort: "low" },
  });
  const m = resolveModels(
    { AGENT_KIT_CI_RECOVERY_DIAGNOSIS_EFFORT: "high", AGENT_KIT_CI_RECOVERY_MODEL: " opus " },
    settings,
  );
  assert.deepEqual(m.repair, { harness: "claude-code", model: "opus", effort: "low" });
  assert.deepEqual(m.diagnosis, { harness: "claude-code", model: "opus", effort: "high" });
  const only = resolveModels({ AGENT_KIT_CI_RECOVERY_DIAGNOSIS_MODEL: "cheap" }, {});
  assert.deepEqual(only.diagnosis, { harness: null, model: "cheap", effort: null });
  assert.deepEqual(only.repair, { harness: null, model: null, effort: null });
});

test("the doctor check skips with no policy, fails on a bad one and warns while automation is off", () => {
  const status = (base, env) =>
    checkCiRecoveryPolicy(resolveRecoveryPolicy({ base, repo, env })).status;
  assert.equal(status(null, on), "skip");
  assert.equal(status("version: 1\n", on), "fail");
  assert.equal(status(BASE, {}), "warn");
  assert.equal(status(BASE, on), "pass");
});

test("dropping a job that opted out of recovery is a relaxation", () => {
  const base = `${BASE}  - name: Slow\n    recover: false\n`;
  const { relaxations } = resolveRecoveryPolicy({ base, head: BASE, repo, env: on }).proposal;
  assert.deepEqual(relaxations, ["job Slow rejoins recovery"]);
});

test("dropping a rule that narrows a branch, or the primary, is a relaxation", () => {
  const narrow = (pattern) =>
    BASE.replace(
      "pull_requests:",
      `    - pattern: "${pattern}"\n      mode: issue\npull_requests:`,
    );
  for (const pattern of ["release/1.x", "main"]) {
    const base = narrow(pattern);
    const r = resolveRecoveryPolicy({ base, head: BASE, repo, env: on });
    assert.deepEqual(r.proposal.relaxations, [`branch ${pattern} rule is dropped`]);
    const target = { kind: "branch", name: pattern };
    const repair = { action: "repair-code", workflow: "CI", target, change: small };
    assert.equal(authorise(r, repair).allowed, false);
  }
});
