// Implementation scope modes: the policy file, what each path class means in each mode,
// and the one rule under them all, that the trusted base's policy decides and the diff's cannot.
// See ADR 0074.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkGrant,
  currentPlan,
  readPolicyText,
} from "../.github/agent-runtime/agent-command.mjs";
import { planRuntime } from "../.github/agent-runtime/plan-evaluate.mjs";
import { pathMatchesGlob } from "../cli/src/factory/plan/risk.mjs";
import { evaluateEligibility } from "../cli/src/plan/eligibility.mjs";
import { evaluatePlan } from "../cli/src/plan/evaluate.mjs";
import { scopeDigest } from "../cli/src/plan/approval.mjs";
import {
  classifyPath,
  resolvePolicy,
  withinScope,
  SCOPE_MODES,
  POLICY_PATH,
} from "../cli/src/plan/scope-mode.mjs";
import { fakeGithub } from "./fixtures/approval/fake-github.mjs";

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/scope-mode/${name}`, import.meta.url), "utf8"));
const PATHS = fixture("paths.json");
const POLICIES = fixture("policies.json");

const header = (allowed, extra = {}) => ({
  plan_version: 1,
  risk: "low",
  risk_reason: "Small.",
  allowed_paths: allowed,
  size: "s",
  qa: "none: docs.",
  test_plan: [],
  ...extra,
});
const planText = (h) =>
  `## Agent plan\n\n\`\`\`agent-kit-plan\n${JSON.stringify(h)}\n\`\`\`\n\nDo it.\n`;
const supervised = JSON.stringify({ version: 1, mode: "supervised", can_push_workflows: true });
const outcomeOf = (allowed, policyText, extra) =>
  evaluatePlan(planText(header(allowed, extra)), { policyText });

for (const [kind, list] of Object.entries(PATHS)) {
  for (const path of list) {
    test(`classifyPath: ${JSON.stringify(path)} is ${kind}`, () => {
      assert.equal(classifyPath(path, {}, pathMatchesGlob), kind);
    });
  }
}

test("a policy's own approval-required paths only add to the sensitive class", () => {
  const policy = { extraSensitive: ["infra/**"] };
  assert.equal(classifyPath("infra/a.tf", policy, pathMatchesGlob), "sensitive");
  assert.equal(classifyPath("infra/a.tf", {}, pathMatchesGlob), "ordinary");
  assert.equal(classifyPath(".env", policy, pathMatchesGlob), "refused");
});

for (const { name, text, mode, extra, scope, canPushWorkflows } of POLICIES.valid) {
  test(`policy file accepted: ${name}`, () => {
    const read = resolvePolicy(text);
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.equal(read.policy.mode, mode);
    assert.deepEqual(read.policy.extraSensitive, extra ?? []);
    assert.deepEqual(read.policy.scopePaths, scope ?? null);
    assert.equal(read.policy.canPushWorkflows, canPushWorkflows ?? false);
  });
}

for (const { name, text, error } of POLICIES.invalid) {
  test(`policy file refused: ${name}`, () => {
    const body =
      text === "TOO_MANY"
        ? JSON.stringify({
            version: 1,
            mode: "supervised",
            approval_required_paths: Array.from({ length: 51 }, (_, i) => `p${i}`),
          })
        : text;
    const read = resolvePolicy(body);
    assert.equal(read.ok, false);
    assert.match(read.errors.join("\n"), new RegExp(error));
  });
}

test("no file is restricted mode, and the modes are the three the design names", () => {
  for (const missing of [undefined, null]) {
    const read = resolvePolicy(missing);
    assert.deepEqual([read.ok, read.source, read.policy.mode], [true, "default", "restricted"]);
  }
  assert.deepEqual([...SCOPE_MODES], ["restricted", "supervised", "custom"]);
});

test("custom scope: a glob is inside only when its fixed part is", () => {
  const scope = ["src", "docs/**"];
  for (const inside of ["src/**", "src/a/b.mjs", "src", "docs/guide/**", "docs/*.md", "**/x"]) {
    assert.equal(withinScope(inside, scope), inside === "**/x" ? false : true, inside);
  }
  for (const outside of ["**", "*", "s*c/x", "srcx/a", "lib/**", "src*/a", "./../src"]) {
    assert.equal(withinScope(outside, scope), false, outside);
  }
  assert.equal(withinScope("anything/**", ["**"]), true);
});

test("restricted is the default: sensitive paths are refused, ordinary source is eligible", () => {
  for (const policyText of [null, JSON.stringify({ version: 1 })]) {
    const sensitive = outcomeOf([".github/workflows/ci.yml"], policyText);
    assert.equal(sensitive.outcome, "ineligible");
    assert.match(sensitive.reasons[0], /restricted mode cannot change/);
    assert.equal(outcomeOf(["docs/**", "src/**"], policyText).outcome, "eligible");
    assert.equal(outcomeOf(["CLAUDE.md"], policyText).outcome, "ineligible");
    assert.equal(
      outcomeOf(["packages/a/.claude/skills/x/SKILL.md"], policyText).outcome,
      "ineligible",
    );
  }
});

test("supervised: a sensitive path needs approval, and an approved plan is eligible", () => {
  const needs = outcomeOf([".github/workflows/ci.yml", "docs/**"], supervised);
  assert.deepEqual([needs.outcome, needs.mode], ["approval_required", "supervised"]);
  assert.deepEqual(needs.sensitivePaths, [".github/workflows/ci.yml"]);
  for (const path of [".github/agent-runtime/x.mjs", "AGENTS.md", ".agents/skills/a/SKILL.md"]) {
    assert.equal(outcomeOf([path], supervised).outcome, "approval_required", path);
  }
  const approved = evaluateEligibility(header(["AGENTS.md"]), {
    mode: "supervised",
    approved: true,
  });
  assert.equal(approved.outcome, "eligible");
});

test("no mode grants secrets, .git or privileged execution", () => {
  const custom = JSON.stringify({
    version: 1,
    mode: "custom",
    scope_paths: ["**"],
    can_push_workflows: true,
  });
  for (const policyText of [null, supervised, custom]) {
    for (const path of [".env", ".git/config", ".husky/pre-commit", ".mcp.json", ".gitmodules"]) {
      const result = outcomeOf([path], policyText);
      assert.equal(result.outcome, "ineligible", `${path} under ${policyText}`);
      assert.deepEqual(result.forbiddenPaths, [path]);
    }
    assert.equal(outcomeOf(["opencode.json"], policyText).outcome, "ineligible");
    assert.equal(outcomeOf(["**"], policyText).outcome !== "ineligible", policyText !== null);
  }
});

test("platform capability: workflow changes need the policy to declare the token can push them", () => {
  const without = JSON.stringify({ version: 1, mode: "supervised" });
  const result = outcomeOf([".github/workflows/ci.yml"], without);
  assert.equal(result.outcome, "ineligible");
  assert.match(result.reasons[0], /platform cannot publish workflow changes/);
  assert.equal(outcomeOf([".github/agent-runtime/x.mjs"], without).outcome, "approval_required");
  assert.equal(outcomeOf([".github/workflows/ci.yml"], supervised).outcome, "approval_required");
});

test("custom scope: a plan outside the scope is ineligible, one inside follows supervised rules", () => {
  const custom = JSON.stringify({
    version: 1,
    mode: "custom",
    scope_paths: ["src", ".github/agent-runtime"],
    approval_required_paths: ["src/payments/**"],
  });
  assert.equal(outcomeOf(["src/a/**"], custom).outcome, "eligible");
  const outside = outcomeOf(["src/a/**", "docs/**"], custom);
  assert.equal(outside.outcome, "ineligible");
  assert.match(outside.reasons[0], /custom scope does not cover: docs\/\*\*/);
  assert.equal(outcomeOf(["src/payments/x.mjs"], custom).outcome, "approval_required");
  assert.equal(outcomeOf([".github/agent-runtime/x.mjs"], custom).outcome, "approval_required");
  // A sensitive path outside the scope is never reached by approval.
  assert.equal(outcomeOf(["CLAUDE.md"], custom).outcome, "ineligible");
});

test("an invalid policy file refuses the plan whatever it names", () => {
  for (const text of ["", "not json", JSON.stringify({ version: 1, mode: "everything" })]) {
    const result = outcomeOf(["docs/**"], text);
    assert.equal(result.outcome, "ineligible");
    assert.equal(result.replan, true);
    assert.match(result.reasons.join(), /implementation policy is refused/);
  }
});

test("a policy change in the plan's own diff cannot approve itself", () => {
  // The plan asks for a supervised policy while the trusted base is restricted: the base decides.
  const asked = outcomeOf([POLICY_PATH], null);
  assert.equal(asked.outcome, "ineligible");
  assert.match(asked.reasons[0], /restricted mode cannot change/);
  // Under a supervised base the policy file is sensitive: it needs a grant like a workflow.
  assert.equal(outcomeOf([POLICY_PATH], supervised).outcome, "approval_required");
  assert.equal(classifyPath(POLICY_PATH, {}, pathMatchesGlob), "sensitive");
  // A policy text the diff would introduce is never an input to the evaluation: only the base's is.
  const widened = JSON.stringify({ version: 1, mode: "custom", scope_paths: ["**"] });
  assert.equal(outcomeOf(["docs/**", POLICY_PATH], null).outcome, "ineligible");
  assert.notEqual(outcomeOf(["docs/**", POLICY_PATH], widened).outcome, "ineligible");
});

test("a grant is bound to the policy it was made under", () => {
  const h = header(["docs/**", "AGENTS.md"]);
  const a = outcomeOf(h.allowed_paths, supervised);
  const b = outcomeOf(
    h.allowed_paths,
    JSON.stringify({
      version: 1,
      mode: "supervised",
      can_push_workflows: true,
      approval_required_paths: ["x"],
    }),
  );
  assert.notEqual(a.identity, b.identity);
  assert.notEqual(scopeDigest(h, a.identity), scopeDigest(h, b.identity));
  assert.notEqual(scopeDigest(h, a.identity), scopeDigest(h));
  assert.equal(scopeDigest(h, undefined), scopeDigest(h));
});

const POLICY_FILE = fileURLToPath(
  new URL("./fixtures/scope-mode/supervised-policy.json", import.meta.url),
);
const MARKER = "<!-- agent-kit-plan -->";
const comment = (h, policyText) => {
  const text = planText(h);
  const evaluation = planRuntime.evaluatePlanResult(Buffer.from(text), { policyText });
  const block = /^```agent-kit-plan[\s\S]*?^```$/m.exec(text)[0];
  return `${MARKER}\n\n${planRuntime.renderSummary({ n: 1, evaluation, prose: "Do it.", headerBlock: block })}`;
};

test("readPolicyText: no file named, or none at the path, is restricted; an unreadable one throws", () => {
  assert.equal(readPolicyText({}), null);
  assert.equal(readPolicyText({ IMPLEMENTATION_POLICY_FILE: "/nonexistent/policy.json" }), null);
  assert.equal(
    readPolicyText({ IMPLEMENTATION_POLICY_FILE: POLICY_FILE }),
    readFileSync(POLICY_FILE, "utf8"),
  );
  assert.throws(() => readPolicyText({ IMPLEMENTATION_POLICY_FILE: "/" }), /could not be read/);
});

test("the implement gate says why a plan cannot be implemented, before the agent starts", () => {
  const h = header(["docs/**", ".github/workflows/ci.yml"]);
  const fake = fakeGithub({ comments: [{ body: comment(h) }], permissions: {} });
  const env = { GITHUB_REPOSITORY: "o/r" };
  const refused = checkGrant({ env, issue: 7, gh: fake.gh, now: 0 });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /Plan 1 cannot be implemented: restricted mode cannot change/);
  const needs = checkGrant({
    env: { ...env, IMPLEMENTATION_POLICY_FILE: POLICY_FILE },
    issue: 7,
    gh: fake.gh,
    now: 0,
  });
  assert.equal(needs.ok, false);
  assert.match(needs.text, /needs approval/);
});

test("the plan a grant covers is read with the base policy, so no policy in the diff changes it", () => {
  const h = header([POLICY_PATH]);
  const comments = [{ user: { login: "github-actions[bot]" }, body: comment(h) }];
  const opts = { author: "github-actions[bot]", marker: MARKER };
  assert.equal(currentPlan(comments, { ...opts, policyText: null }).outcome, "ineligible");
  assert.equal(
    currentPlan(comments, { ...opts, policyText: supervised }).outcome,
    "approval_required",
  );
  assert.notEqual(
    currentPlan(comments, { ...opts, policyText: null }).scope,
    currentPlan(comments, { ...opts, policyText: supervised }).scope,
  );
});

const publisher = await import("../.github/agent-runtime/implement-publish.mjs");
const policyOf = (text) => resolvePolicy(text).policy;
const SUPERVISED = policyOf(supervised);
const SUPERVISED_NO_PUSH = policyOf(JSON.stringify({ version: 1, mode: "supervised" }));
const CUSTOM = policyOf(
  JSON.stringify({ version: 1, mode: "custom", scope_paths: ["src", ".github/agent-runtime"] }),
);
const granted = { granted: true, token: "app" };

test("the publisher carries scope-mode.mjs whole, and classifies every path alike", () => {
  const core = readFileSync(new URL("../cli/src/plan/scope-mode.mjs", import.meta.url), "utf8");
  const runtime = readFileSync(
    new URL("../.github/agent-runtime/implement-publish.mjs", import.meta.url),
    "utf8",
  );
  // Its file header says where the file is used, which the copy's own header already does.
  const body = core.slice(core.indexOf("\n\n") + 2).trimEnd();
  assert.ok(runtime.includes(body), "implement-publish.mjs must hold scope-mode.mjs");
  for (const [kind, list] of Object.entries(PATHS)) {
    for (const path of list) {
      assert.equal(publisher.classifyPath(path, {}, pathMatchesGlob), kind, path);
    }
  }
});

test("the classifier refuses or asks about every name the harness list refuses", () => {
  for (const name of [
    "AGENTS.override.md",
    "GEMINI.md",
    ".agent",
    ".agents",
    "_agent",
    "_agents",
    ".codex",
    ".cursor",
    ".cursorrules",
    ".env",
    ".gemini",
    ".opencode",
    "opencode.json",
    "opencode.jsonc",
  ]) {
    for (const path of [`${name}/x`, `a/${name}/x`, name]) {
      assert.notEqual(classifyPath(path, {}, pathMatchesGlob), "ordinary", path);
      assert.equal(publisher.isHarnessPath(path), true, path);
    }
  }
});

test("publication: restricted refuses every sensitive path, whatever else stands", () => {
  const restricted = policyOf(null === undefined ? "" : JSON.stringify({ version: 1 }));
  for (const path of [".github/workflows/ci.yml", "AGENTS.md", ".agents/skills/a/SKILL.md"]) {
    assert.match(
      publisher.scopeRefusal({ paths: [path], policy: restricted, ...granted }),
      /restricted mode cannot publish/,
    );
  }
  assert.equal(publisher.scopeRefusal({ paths: ["src/a.mjs"], policy: restricted }), null);
});

test("publication: supervised needs a grant, and a workflow also a token that can push one", () => {
  const paths = [".github/agent-runtime/x.mjs", "src/a.mjs"];
  assert.match(publisher.scopeRefusal({ paths, policy: SUPERVISED }), /needs a grant/);
  assert.equal(publisher.scopeRefusal({ paths, policy: SUPERVISED, ...granted }), null);
  const workflow = [".github/workflows/ci.yml"];
  assert.match(
    publisher.scopeRefusal({ paths: workflow, policy: SUPERVISED, granted: true, token: "job" }),
    /platform cannot publish workflow changes/,
  );
  assert.match(
    publisher.scopeRefusal({ paths: workflow, policy: SUPERVISED_NO_PUSH, ...granted }),
    /platform cannot publish workflow changes/,
  );
  assert.equal(publisher.scopeRefusal({ paths: workflow, policy: SUPERVISED, ...granted }), null);
});

test("publication: the Factory carries no grant, so it publishes no sensitive path", () => {
  const refusal = publisher.scopeRefusal({
    paths: ["AGENTS.md"],
    policy: SUPERVISED,
    ...granted,
    factory: true,
  });
  assert.match(refusal, /Factory build does not carry a grant/);
  assert.equal(
    publisher.scopeRefusal({ paths: ["src/a.mjs"], policy: SUPERVISED, factory: true }),
    null,
  );
});

test("publication: custom scope limits every path, and sensitive paths inside it still need the grant", () => {
  assert.equal(publisher.scopeRefusal({ paths: ["src/a.mjs"], policy: CUSTOM }), null);
  assert.match(publisher.scopeRefusal({ paths: ["docs/a.md"], policy: CUSTOM }), /does not cover/);
  assert.match(
    publisher.scopeRefusal({ paths: [".github/agent-runtime/x.mjs"], policy: CUSTOM }),
    /needs a grant/,
  );
  assert.equal(
    publisher.scopeRefusal({ paths: [".github/agent-runtime/x.mjs"], policy: CUSTOM, ...granted }),
    null,
  );
});

test("publication: secrets, .git and privileged execution are refused in every mode, granted or not", () => {
  for (const policy of [policyOf(JSON.stringify({ version: 1 })), SUPERVISED, CUSTOM]) {
    for (const path of [".env", ".git/hooks/pre-commit", ".husky/pre-commit", ".mcp.json"]) {
      assert.match(
        publisher.scopeRefusal({ paths: ["src/a.mjs", path], policy, ...granted }),
        /no scope grants/,
        path,
      );
    }
  }
  assert.match(
    publisher.scopeRefusal({ paths: ["a//b"], policy: SUPERVISED, ...granted }),
    /unsafe to check out/,
  );
});

test("publication: a policy extra is sensitive only where the policy says", () => {
  const policy = policyOf(
    JSON.stringify({ version: 1, mode: "supervised", approval_required_paths: ["infra/**"] }),
  );
  const match = pathMatchesGlob;
  assert.match(publisher.scopeRefusal({ paths: ["infra/a.tf"], policy, match }), /needs a grant/);
  assert.equal(publisher.scopeRefusal({ paths: ["infra/a.tf"], policy, match, ...granted }), null);
  assert.equal(publisher.scopeRefusal({ paths: ["docs/a.md"], policy, match }), null);
});

test("a policy's own paths match through the same case and trailing-dot fold as the built-in ones", () => {
  const { policy } = resolvePolicy(
    JSON.stringify({ version: 1, mode: "supervised", approval_required_paths: ["secrets/**"] }),
  );
  for (const path of ["secrets/k.txt", "SECRETS/k.txt", "secrets./k.txt", "Secrets/deep/k"]) {
    assert.equal(classifyPath(path, policy, pathMatchesGlob), "sensitive", path);
  }
  assert.equal(classifyPath("secret/k.txt", policy, pathMatchesGlob), "ordinary");
});
