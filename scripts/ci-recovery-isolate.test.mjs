import { test } from "node:test";
import assert from "node:assert/strict";
import { OPERATIONS, RECOVERY_LIMITS } from "../cli/src/ci-recovery/budget.mjs";
import {
  SUPPORTED_HARNESSES,
  agentEnv,
  commandEnv,
  gateCommand,
  planIsolation,
} from "../cli/src/ci-recovery/isolate.mjs";

const env = { AGENT_KIT_CI_RECOVERY_HARNESS: "claude-code" };

test("each operation is planned with its own caps and no publication", () => {
  for (const operation of OPERATIONS) {
    const plan = planIsolation({ operation, env, bisection: true });
    assert.equal(plan.status, "planned");
    assert.deepEqual(plan.limits, RECOVERY_LIMITS[operation]);
    assert.equal(plan.publication, "none");
    assert.equal(plan.network, "model-proxy-only");
  }
});

test("diagnosis takes its own model and effort, every other operation the repair settings", () => {
  const settings = { model: "m-repair", effort: "high" };
  const both = { ...env, AGENT_KIT_CI_RECOVERY_DIAGNOSIS_MODEL: "m-diag" };
  assert.equal(planIsolation({ operation: "diagnosis", env: both, settings }).model, "m-diag");
  assert.equal(planIsolation({ operation: "diagnosis", env: both, settings }).effort, "high");
  for (const operation of ["suggestion", "repair"])
    assert.equal(planIsolation({ operation, env: both, settings }).model, "m-repair");
});

test("an unsupported or unset harness is refused before anything starts", () => {
  for (const harness of ["cursor", "custom:x", "CLAUDE-CODE", "../claude-code"]) {
    const plan = planIsolation({
      operation: "repair",
      env: { AGENT_KIT_CI_RECOVERY_HARNESS: harness },
    });
    assert.deepEqual(
      [plan.status, plan.reason, plan.model],
      ["refused", "harness-unsupported", "not-started"],
    );
  }
  assert.equal(planIsolation({ operation: "repair" }).reason, "harness-unset");
  assert.equal(planIsolation({ operation: "nap", env }).reason, "unknown-operation");
});

test("a harness the live suite proves is supported, and only those", () => {
  assert.ok(SUPPORTED_HARNESSES.includes("claude-code"));
  assert.ok(!SUPPORTED_HARNESSES.includes("cursor"));
});

test("bisection is off unless the caller says exactly true", () => {
  for (const bisection of [undefined, false, "true", 1, "yes"])
    assert.equal(planIsolation({ operation: "bisection", env, bisection }).reason, "bisection-off");
  assert.equal(
    planIsolation({ operation: "bisection", env, bisection: true }).readOnlyCommands,
    true,
  );
  assert.equal(planIsolation({ operation: "repair", env }).readOnlyCommands, false);
});

test("the agent's environment is PATH plus its harness's proxy variable, whatever the caller holds", () => {
  const held = ["GITHUB", "TOKEN"].join("_");
  const saved = process.env[held];
  process.env[held] = "held-by-the-workflow";
  try {
    assert.deepEqual(commandEnv("/bin"), { PATH: "/bin" });
    assert.deepEqual(agentEnv("claude-code", "http://127.0.0.1:1", "/bin"), {
      PATH: "/bin",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    });
    assert.ok(!(held in commandEnv()) && !(held in agentEnv("codex", "http://x")));
  } finally {
    if (saved === undefined) delete process.env[held];
    else process.env[held] = saved;
  }
  assert.throws(() => agentEnv("cursor", "http://x"), /unsupported harness/);
});

test("network commands are denied however they are spelled", () => {
  for (const command of [
    "curl http://127.0.0.1:9",
    "/usr/bin/curl x",
    "wget -q x",
    "echo hi && nc -z host 1",
    "git push origin HEAD",
    "git fetch",
    "npm install left-pad",
    "cat < /dev/tcp/127.0.0.1/80",
    "node -e \"fetch('https://example.invalid')\"",
    "gh api user",
    "git -C . push origin HEAD",
    "git -c http.x=y fetch",
    "git --no-pager -C /x pull",
    "git submodule update --init",
    "npm --silent install left-pad",
    "npm --prefix x i",
    "npx cowsay hi",
    "pnpm dlx cowsay",
    "yarn dlx cowsay",
    "pip3 download x",
    "true && git push",
  ])
    assert.deepEqual(gateCommand(command), { allowed: false, reason: "network" }, command);
  for (const command of [
    "git status",
    "node --test a.test.mjs",
    "printf ok > fix.txt",
    "git commit -m x",
  ])
    assert.deepEqual(gateCommand(command), { allowed: true }, command);
});

test("a bisection may read the repository and keep its bisect state, nothing else", () => {
  const ok = [
    "git log --oneline -n 5",
    "git rev-list HEAD",
    "git show HEAD",
    "git diff HEAD~1",
    "git bisect start HEAD HEAD~3",
    "git bisect good abc123",
    "git bisect bad",
    "git bisect reset",
  ];
  for (const command of ok)
    assert.deepEqual(gateCommand(command, { bisection: true }), { allowed: true }, command);
  const bad = [
    "git bisect run sh -c true",
    "git bisect replay x",
    "git log --output=leak.txt",
    "git diff --ext-diff",
    "git log; touch x",
    "git log | tee x",
    "git log > x",
    "git log $(touch x)",
    "git -c core.pager=x log",
    "git commit -m x",
    "git checkout -b x",
    "printf x > fix.txt",
    "rm -rf .",
    "node --test a.test.mjs",
    "",
  ];
  for (const command of bad)
    assert.equal(gateCommand(command, { bisection: true }).allowed, false, command);
});
