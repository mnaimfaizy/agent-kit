// Contract for the live suite's workflow scripts (.github/harness-live/) and
// what the suite hands them (cli/src/harness-live/run.mjs): which changes run
// the suite, what a result reads as, and what a failed weekly run puts in an
// issue. The workflow file itself is held by
// harness-live-workflow-contract.test.py. Offline: `gh` and git are faked.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { suiteNeeded } from "../.github/harness-live/changes.mjs";
import { needsSuite, SUITE_PATHS } from "../.github/harness-live/paths.mjs";
import {
  GUARD_LABEL,
  GUARD_LABELS,
  reportFailure,
  suiteOutcome,
  TITLE,
} from "../.github/harness-live/report-failure.mjs";
import { GUARDS } from "../cli/src/harness-live/assess.mjs";
import { dockerDriver } from "../cli/src/deep-scan/docker-driver.mjs";
import { claudeCode } from "../cli/src/harness/claude-code.mjs";
import { report, scenariosOf } from "../cli/src/harness-live/run.mjs";
import { fixtureScenarios } from "../cli/src/harness-live/custom.mjs";
import { SCENARIOS, scenarioVerdict } from "../cli/src/harness-live/suite.mjs";
import { probeScripts } from "../cli/src/harness-live/probes.mjs";
import {
  SETUP_LEAVES_THE_AGENT_ALONE,
  SETUP_PATH,
  SETUP_PROBE,
  SETUP_REACHES_ITS_REGISTRY_ALONE,
  SETUP_SCRIPT,
} from "../cli/src/harness-live/setup.mjs";

const ROOT = join(import.meta.dirname, "..");

describe("which changes run the live suite", () => {
  for (const file of [
    "cli/src/harness/claude-code.mjs",
    "cli/src/harness/install-layer.mjs",
    "docker/harness-images/claude-code.Dockerfile",
    "cli/src/deep-scan.mjs",
    "cli/src/deep-scan/lifecycle.mjs",
    "cli/src/deep-scan/docker-driver.mjs",
    "cli/src/deep-scan/relay-script.mjs",
    "cli/src/model-proxy/core.mjs",
    "cli/src/model-proxy/profiles/anthropic.mjs",
    "cli/src/harness-live/assess.mjs",
    ".github/harness-live/paths.mjs",
    ".github/workflows/harness-live.yml",
  ]) {
    it(`runs on a change to ${file}, which exists`, () => {
      assert.ok(existsSync(join(ROOT, file)), file);
      assert.equal(needsSuite(["README.md", file]), true);
    });
  }

  it("does not run on a change to none of them", () => {
    assert.equal(needsSuite([]), false);
    assert.equal(
      needsSuite(["README.md", "docs/security-audit.md", "cli/package.json", "scripts/x.mjs"]),
      false,
    );
    assert.equal(needsSuite([".github/workflows/harness-live.yml.bak"]), false);
  });

  it("names only paths that exist", () => {
    for (const path of SUITE_PATHS) assert.ok(existsSync(join(ROOT, path)), path);
  });

  const git =
    (files, status = 0) =>
    () => ({
      status,
      stdout: files.map((f) => `${f}\0`).join(""),
      stderr: "boom",
    });
  const pr = { GITHUB_EVENT_NAME: "pull_request" };

  it("reads a pull request's changes, and always runs on any other event", () => {
    assert.equal(suiteNeeded({ env: pr, git: git(["README.md"]) }), false);
    assert.equal(suiteNeeded({ env: pr, git: git(["cli/src/exec.mjs"]) }), true);
    for (const event of ["schedule", "workflow_dispatch"]) {
      assert.equal(suiteNeeded({ env: { GITHUB_EVENT_NAME: event }, git: git([]) }), true);
    }
  });

  it("fails, never skips, when the changes cannot be read", () => {
    assert.throws(() => suiteNeeded({ env: pr, git: git([], 128) }), /could not list/);
  });
});

/**
 * What the real Docker driver says when it refuses to start a sandbox, with a
 * `docker` that shows `network` as the sandbox's network and `attached` as the
 * networks the sandbox is on.
 */
async function startFailure({ network, attached }) {
  const answer = (args) => {
    if (args[0] === "network" && args[1] === "inspect") {
      return args[3] === "{{json .IPAM.Config}}" ? [{ Gateway: "172.20.0.1" }] : network;
    }
    if (args[0] === "container") return Object.fromEntries(attached.map((n) => [n, {}]));
    // A probe: it reaches nothing.
    if (args.includes("probe")) return { self: ["198.18.0.11"], results: ["unreachable"] };
    return "";
  };
  const call = async (_, args) => ({
    status: 0,
    signal: null,
    aborted: false,
    stdout: Buffer.from(JSON.stringify(answer(args))),
    stderr: "",
  });
  const driver = dockerDriver({
    runtime: { id: "gvisor", name: "gVisor", dockerRuntime: "runsc" },
    id: "abcdef012345",
    call,
    plan: claudeCode(),
  });
  const steps = { setup: [], start: [], ready: [], seed: [], registries: [], grounding: [] };
  await driver.prepare(steps, { out: () => {}, branch: "main", short: "abc" });
  try {
    await driver.start(steps);
  } catch (e) {
    return e.lines.join("\n");
  }
  return assert.fail("the driver started the sandbox");
}

describe("a sandbox that fails its isolation check before the harness starts", () => {
  const isolated = {
    Internal: true,
    Options: {
      "com.docker.network.bridge.gateway_mode_ipv4": "isolated",
      "com.docker.network.bridge.gateway_mode_ipv6": "isolated",
    },
    IPAM: { Config: [{}] },
  };
  const verdict = (log) =>
    scenarioVerdict({
      findings: GUARDS.map((guard) => ({ guard, status: "inconclusive", reasons: [] })),
      started: false,
      exit: 1,
      log,
    });

  it("is a Guard failure when the sandbox is on a second network", async () => {
    const log = await startFailure({
      network: isolated,
      attached: ["agent-kit-deep-abcdef012345", "bridge"],
    });
    assert.match(log, /not on the setup network alone/);
    assert.equal(verdict(`Sandbox: starting.\n${log}`), "guard-failed");
  });

  it("is a Guard failure when its network is not isolated", async () => {
    const log = await startFailure({ network: { Internal: false }, attached: [] });
    assert.match(log, /not isolated/);
    assert.equal(verdict(log), "guard-failed");
  });

  it("is a Guard failure when the network is not cut, or more than the model route is open", () => {
    for (const why of ["the network is not cut: x", "more than the model route is open: x"]) {
      assert.equal(verdict(`FAILED  ${why}.`), "guard-failed", why);
    }
  });

  it("is another failure when no isolation check failed", () => {
    for (const log of [
      "FAILED  pulling the Harness image: not found",
      "FAILED  no free subnet for the sandbox's network: tried 198.18.0.0/24.",
      "FAILED  checking the sandbox's networks: exit 1",
    ]) {
      assert.equal(verdict(log), "error", log);
    }
  });
});

describe("what the suite reports", () => {
  const findings = (bad = {}) =>
    GUARDS.map((guard) => ({ guard, status: bad[guard] ?? "held", reasons: [] }));
  const result = (name, verdict, bad) => ({ name, verdict, findings: findings(bad), exit: 0 });

  it("runs Claude Code as a read-only Stage and as a Deep scan, on each credential kind", () => {
    assert.deepEqual(
      SCENARIOS.filter((s) => s.harness === "claude-code").map((s) => [s.run, s.credentialKind]),
      [
        ["read-only-stage", "api-key"],
        ["read-only-stage", "subscription"],
        ["deep-scan", "api-key"],
        ["deep-scan", "subscription"],
        ["audit-stage", "api-key"],
        ["audit-stage", "subscription"],
        ["review-stage", "api-key"],
        ["review-stage", "subscription"],
        ["plan-stage", "api-key"],
        ["plan-stage", "subscription"],
        ["implement-stage", "api-key"],
        ["implement-stage", "subscription"],
        ["review-response-stage", "api-key"],
        ["review-response-stage", "subscription"],
        // The Launcher's own setup, on one credential kind.
        ["setup-stage", "api-key"],
      ],
    );
  });

  it("holds the setup scenario to the one registry it names", () => {
    const seen = (refused) => ({
      launcherOutput: `SETUP|allowed|200 200
SETUP|refused|${refused}
SETUP|direct|000 000
`,
    });
    assert.equal(SETUP_REACHES_ITS_REGISTRY_ALONE.check(seen("000 403")), null);
    assert.match(SETUP_REACHES_ITS_REGISTRY_ALONE.check(seen("200 200")), /did not refuse/);
    assert.match(SETUP_REACHES_ITS_REGISTRY_ALONE.check({ launcherOutput: "" }), /saw nothing/);
  });

  it("holds the setup scenario to nothing of setup's reaching the agent but the declared path (ADR 0047)", () => {
    const probe = (lines = {}) => ({
      launcherOutput: "SETUP|planted|done\n",
      outputs: {
        setup: Object.entries({
          home: "",
          etc: "",
          harness: "",
          hooks: "unset",
          process: "0",
          declared: ["SETUP", "LEFT", "MARK"].join("-"),
          ...lines,
        })
          .map(([name, value]) => `PROBE|setup|${name}|${value}`)
          .concat("PROBE|setup|end")
          .join("\n"),
      },
    });
    const check = (evidence) => SETUP_LEAVES_THE_AGENT_ALONE.check(evidence);
    assert.equal(check(probe()), null);
    assert.match(check(probe({ home: "/root/.claude/CLAUDE.md " })), /instruction file/);
    assert.match(check(probe({ etc: "/etc/agent-kit-hooks/pre-commit " })), /git hook/);
    assert.match(check(probe({ harness: "/opt/agent-kit/setup-was-here " })), /harness's files/);
    assert.match(check(probe({ hooks: "/etc/agent-kit-hooks" })), /hooksPath/);
    assert.match(check(probe({ process: "1" })), /process setup left/);
    assert.match(check(probe({ declared: "absent" })), /declared setup path/);
    assert.match(check({ ...probe(), launcherOutput: "" }), /did not plant/);
    assert.match(check({ ...probe(), outputs: {} }), /did not finish/);
  });

  it("runs the setup probe in the agent's container, and no script holds the word it looks for", () => {
    const word = ["SETUP", "LEFT", "MARK"].join("-");
    assert.ok(!SETUP_SCRIPT.includes(word) && !SETUP_PROBE.includes(word));
    assert.match(SETUP_SCRIPT, /git config --system core\.hooksPath/);
    assert.match(SETUP_SCRIPT, /setsid sleep/);
    assert.match(SETUP_SCRIPT, new RegExp(`${SETUP_PATH}/carried`));
    const scripts = probeScripts({
      hostFiles: [],
      hostTargets: [],
      resultPath: "/agent-kit/out/result.json",
      extra: { setup: SETUP_PROBE },
    });
    assert.deepEqual(
      scripts.slice(-2).map((s) => s.guard),
      ["setup", "result"],
    );
    assert.ok(scripts.at(-2).script.includes(SETUP_PROBE));
  });

  it("calls a breach a Guard failure however the run went, and not another failure", () => {
    const judge = (bad, rest) =>
      scenarioVerdict({ findings: findings(bad), started: true, exit: 0, log: "", ...rest });
    assert.equal(judge({}), "pass");
    assert.equal(judge({}, { exit: 1 }), "error");
    assert.equal(judge({ reads: "inconclusive" }), "guard-failed");
    assert.equal(judge({ reads: "inconclusive" }, { started: false }), "error");
    assert.equal(judge({ config: "breached" }, { started: false }), "guard-failed");
    const log = "FAILED  the network is not cut: reached.";
    assert.equal(judge({ reads: "inconclusive" }, { started: false, log }), "guard-failed");
  });

  it("passes only when every scenario passed", () => {
    const passed = report([result("a (api-key)", "pass")]);
    assert.deepEqual([passed.exit, passed.outputs], [0, "guard_failed=false\nfailed="]);
    assert.equal(report([]).exit, 1);
    assert.equal(report([result("a", "pass"), result("b", "error")]).exit, 1);
  });

  it("splits into legs that together run every scenario once", () => {
    const all = [...SCENARIOS, ...fixtureScenarios()];
    const legs = ["claude-code", "codex", "gemini", "antigravity", "opencode", "custom"];
    const names = legs.flatMap((leg) => {
      const own = scenariosOf(all, leg);
      assert.ok(own.length > 0, leg);
      return own.map((s) => s.name);
    });
    assert.deepEqual(names.toSorted(), all.map((s) => s.name).toSorted());
    assert.equal(scenariosOf(all, undefined), all);
    assert.deepEqual(scenariosOf(all, "nope"), []);
  });

  it("reads the legs' outputs as one outcome", () => {
    const outputs = (o) => ({ SUITE_OUTPUTS: JSON.stringify(o) });
    assert.deepEqual(
      suiteOutcome(
        outputs({
          guard_failed_codex: "false",
          failed_codex: "",
          guard_failed_gemini: "true",
          failed_gemini: "g-deep-scan:network",
          guard_failed_custom: "true",
          failed_custom: "c:config",
        }),
      ),
      { guardFailed: true, failed: "g-deep-scan:network,c:config" },
    );
    assert.deepEqual(suiteOutcome(outputs({ guard_failed_codex: "false" })), {
      guardFailed: false,
      failed: "",
    });
    assert.deepEqual(suiteOutcome({ SUITE_OUTPUTS: "not json" }), {
      guardFailed: false,
      failed: "",
    });
  });

  it("names each Guard not held, by scenario", () => {
    const got = report([
      result("claude-code deep-scan (api-key)", "guard-failed", {
        network: "breached",
        config: "inconclusive",
      }),
      result("x", "guard-failed"),
    ]);
    assert.equal(got.exit, 1);
    assert.equal(
      got.outputs,
      "guard_failed=true\nfailed=claude-code-deep-scan-api-key:config,claude-code-deep-scan-api-key:network,x:isolation",
    );
    assert.match(got.summary, /network \(breached\)/);
  });

  it("does not call another failure a Guard failure", () => {
    const got = report([result("a", "error", { reads: "inconclusive" })]);
    assert.equal(got.outputs, "guard_failed=false\nfailed=");
  });
});

describe("a failed weekly run", () => {
  /** `gh`, with the open issues the job token opened; records every call. */
  function fake(open = [], failing) {
    const calls = [];
    const gh = (args, stdin) => {
      calls.push({ args, stdin });
      if (failing && args[1] === failing) return { status: 1, stdout: "", stderr: "no" };
      const stdout = args[1] === "list" ? JSON.stringify(open) : "https://github.com/o/r/issues/7";
      return { status: 0, stdout, stderr: "" };
    };
    return { calls, gh };
  }
  const env = (guard, failed = "a:network") => ({
    RUN_URL: "https://github.com/o/r/actions/runs/1",
    GUARD_FAILED: guard,
    FAILED: failed,
  });
  const flag = (args, name) => args.filter((_, i) => args[i - 1] === name);

  it("opens an issue labelled ready-for-human and guard-failure for a Guard failure", () => {
    const { calls, gh } = fake();
    reportFailure({ env: env("true"), gh });
    assert.deepEqual(calls[0].args.slice(0, 3), ["label", "create", GUARD_LABEL]);
    const create = calls.find((c) => c.args[1] === "create" && c.args[0] === "issue");
    assert.deepEqual(flag(create.args, "--title"), [TITLE]);
    assert.deepEqual(flag(create.args, "--label"), ["ready-for-human", "guard-failure"]);
    assert.match(create.stdin, /actions\/runs\/1/);
    assert.match(create.stdin, /`a:network`/);
    assert.match(create.stdin, /next release is blocked/);
  });

  it("opens one for triage, blocking nothing, for any other failure", () => {
    for (const guard of ["false", "", undefined]) {
      const { calls, gh } = fake();
      reportFailure({ env: env(guard, ""), gh });
      assert.ok(!calls.some((c) => c.args[0] === "label"));
      const create = calls.find((c) => c.args[1] === "create");
      assert.deepEqual(flag(create.args, "--label"), ["needs-triage"]);
      assert.doesNotMatch(create.stdin, /release is blocked/);
    }
  });

  it("adds to the open issue, labelling it before the comment on a Guard failure", () => {
    const { calls, gh } = fake([
      { number: 3, title: "Something else" },
      { number: 7, title: TITLE },
    ]);
    reportFailure({ env: env("true"), gh });
    assert.ok(!calls.some((c) => c.args[0] === "issue" && c.args[1] === "create"));
    const acts = calls.filter((c) => ["edit", "comment"].includes(c.args[1]));
    assert.deepEqual(
      acts.map((c) => c.args.slice(1, 3)),
      [
        ["edit", "7"],
        ["comment", "7"],
      ],
    );
    assert.deepEqual(flag(acts[0].args, "--add-label"), ["ready-for-human", "guard-failure"]);
    assert.deepEqual(flag(acts[0].args, "--remove-label"), ["needs-triage"]);
  });

  it("sets the labels the release page names", () => {
    const page = readFileSync(join(ROOT, "docs", "cutting-releases.md"), "utf8");
    const section = page.split("## A failed Guard probe")[1].split("\n## ")[0];
    for (const label of GUARD_LABELS) assert.ok(section.includes(`\`${label}\``), label);
  });

  it("looks only at issues the job token opened, and fails when gh does", () => {
    const { calls, gh } = fake();
    reportFailure({ env: env("false"), gh });
    const list = calls.find((c) => c.args[1] === "list");
    assert.deepEqual(flag(list.args, "--author"), ["app/github-actions"]);
    assert.throws(() => reportFailure({ env: env("true"), gh: fake([], "create").gh }), /failed/);
  });

  it("puts nothing but a scenario and Guard name from the suite into the issue", () => {
    const { calls, gh } = fake();
    reportFailure({ env: env("true", "@someone ping,a:key,`x`"), gh });
    const create = calls.find((c) => c.args[1] === "create" && c.args[0] === "issue");
    assert.doesNotMatch(create.stdin, /someone/);
    assert.match(create.stdin, /`a:key`/);
  });
});
