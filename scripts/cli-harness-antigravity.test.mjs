// Contract for the Antigravity CLI Harness adapter
// (cli/src/harness/antigravity.mjs): given a Stage request it returns the
// nine-part launch plan of ADR 0027 as plain data, and starts nothing; and the
// Launcher's agent script writes the plan's settings and agent files, removes
// the checkout's Antigravity config before the launch, and says by a fixed line
// that the CLI asked for a sign-in.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { agentScript, credentialMarker } from "../cli/src/deep-scan/agent.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import { antigravity, FACTS } from "../cli/src/harness/antigravity.mjs";
import { layerDockerfile } from "../cli/src/harness/install-layer.mjs";

const PARTS = [
  "identity",
  "installLayer",
  "modelRoute",
  "credentials",
  "launch",
  "checkoutConfig",
  "instructionFiles",
  "stops",
  "transcript",
];

const REQUEST = {
  stage: "deep-scan",
  proxyUrl: "http://10.0.0.1:5",
  briefPath: "/agent-kit/in/brief.md",
  kitDir: "/agent-kit",
  maxTurns: 200,
};

const PINNED_IMAGE = /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-antigravity@sha256:[0-9a-f]{64}$/;

/** The text of the one file of the plan's whose path ends `suffix`. */
const fileOf = (plan, suffix) => {
  const found = plan.launch.files.filter((f) => f.path.endsWith(suffix));
  assert.equal(found.length, 1, suffix);
  return found[0];
};

const settingsOf = (plan) => JSON.parse(fileOf(plan, "/settings.json").text);

/** The tools the Launcher's own agent lists. */
const toolsOf = (text) =>
  [.../^tools:\n((?: {2}- .*\n)+)/m.exec(text)[1].matchAll(/- (\S+)/g)].map((m) => m[1]);

describe("the Antigravity CLI launch plan", () => {
  const plan = antigravity({ ...REQUEST, credentialKind: "api-key" });

  it("is registered as the antigravity harness", () => {
    assert.equal(ADAPTERS.antigravity, antigravity);
  });

  it("has the nine parts of ADR 0027, as plain data", () => {
    assert.deepEqual(Object.keys(plan), PARTS);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, "the plan is plain data");
    assert.deepEqual(plan.identity, {
      name: "antigravity",
      displayName: "Antigravity CLI",
      version: "1.5.20",
      major: 1,
    });
    assert.deepEqual(plan.modelRoute, { profile: "gemini-api" });
    assert.deepEqual(plan.transcript, { path: "/agent-kit/logs/agent.log" });
    assert.deepEqual(plan.instructionFiles, ["GEMINI.md", "AGENTS.md"]);
  });

  it("has no turn limit, and says how a sign-in it was not given is reported", () => {
    assert.equal(plan.stops.turnCap, null);
    const pattern = new RegExp(plan.stops.credentialMissing.stderrPattern, "im");
    assert.match("Error: authentication required. Run 'agy' to log in, then retry.", pattern);
    assert.match("Authentication required. Please visit the URL to log in:", pattern);
    assert.match(
      'modelProvider is set to "gemini" in settings.json, but the GEMINI_API_KEY environment variable is not set.',
      pattern,
    );
    assert.doesNotMatch("error: agent executor error: Error 403", pattern);
  });

  it("installs from its Harness image alone, with the updater off", () => {
    const { image, env, run } = plan.installLayer;
    assert.match(image, PINNED_IMAGE, "pinned by digest beside the version");
    assert.deepEqual(env, ["AGY_CLI_DISABLE_AUTO_UPDATE=true"]);
    assert.deepEqual(run, ["ln -sf /opt/agent-kit/bin/agy /usr/local/bin/agy"]);
    assert.doesNotMatch(layerDockerfile("node:22", plan.installLayer), /\b(npm|curl)\b/);
  });

  it("accepts a Gemini API key alone, and holds a placeholder for it", () => {
    assert.deepEqual(plan.credentials, {
      accepted: {
        "api-key": {
          secret: "gemini_api_key",
          env: "GEMINI_API_KEY",
          placeholder: "agent-kit-deep-scan-placeholder",
        },
      },
      scrub: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    });
    assert.throws(
      () => antigravity({ ...REQUEST, credentialKind: "subscription" }),
      /credential kind/,
    );
    assert.deepEqual(antigravity(REQUEST), plan, "an API key is the default");
  });

  it("launches headless with approvals off, as the Launcher's own agent, the brief on stdin", () => {
    assert.deepEqual(plan.launch.argv, [
      "agy",
      "--gemini_dir=/agent-kit/agy",
      "--dangerously-skip-permissions",
      "--disable-slash-commands",
      "--output-format",
      "text",
      "--agent",
      "agent-kit",
    ]);
    assert.deepEqual(plan.launch.stdin, { file: "/agent-kit/in/brief.md" });
    assert.equal(plan.launch.removeCheckoutConfig, true);
    assert.deepEqual(plan.launch.env, [
      "GEMINI_API_KEY=agent-kit-deep-scan-placeholder",
      "AGY_CLI_DISABLE_AUTO_UPDATE=true",
      "GOOGLE_GEMINI_BASE_URL=http://10.0.0.1:5",
    ]);
  });

  it("writes its settings outside the workspace, on the Gemini API", () => {
    assert.equal(
      fileOf(plan, "/settings.json").path,
      "/agent-kit/agy/antigravity-cli/settings.json",
    );
    assert.deepEqual(settingsOf(plan), {
      modelProvider: "gemini",
      enableTelemetry: false,
      permissions: { deny: ["read_url(*)"] },
    });
  });

  it("gives its agent local tools alone: no web, no subagent", () => {
    const agent = fileOf(plan, "/agent-kit.md");
    assert.equal(agent.path, "/agent-kit/agy/config/agents/agent-kit.md");
    assert.equal(plan.launch.files.length, 2);
    assert.match(agent.text, /^---\nname: agent-kit\n/);
    assert.match(agent.text, /^mainAgent: true$/m);
    assert.deepEqual(toolsOf(agent.text), [
      "run_command",
      "read_file",
      "write_file",
      "edit_file",
      "manage_task",
      "update_steps",
    ]);
  });

  it("holds the caller key in place of the placeholder", () => {
    const keyed = antigravity({ ...REQUEST, callerKey: "agent-kit-deep-scan-placeholder-abc" });
    assert.equal(keyed.launch.env[0], "GEMINI_API_KEY=agent-kit-deep-scan-placeholder-abc");
    assert.equal(
      keyed.credentials.accepted["api-key"].placeholder,
      "agent-kit-deep-scan-placeholder-abc",
    );
  });

  it("passes the model and the effort through", () => {
    const named = antigravity({ ...REQUEST, model: "gemini-x", effort: "high" });
    assert.deepEqual(named.launch.argv.slice(-4), ["--model", "gemini-x", "--effort", "high"]);
  });

  it("removes every folder of the checkout's it loads config from", () => {
    assert.deepEqual(plan.checkoutConfig, [".agents", ".agent", "_agents", "_agent", ".gemini"]);
  });

  it("gives plan, implement, review and Review response the Deep scan's plan, effort passed through", () => {
    for (const stage of ["plan", "implement", "review", "review-response"]) {
      for (const effort of FACTS.effortValues) {
        const staged = antigravity({ ...REQUEST, stage, model: "gemini-3.1-pro", effort });
        const scan = antigravity({ ...REQUEST, model: "gemini-3.1-pro", effort });
        assert.deepEqual(staged, scan, stage);
        assert.deepEqual(staged.launch.argv.slice(-2), ["--effort", effort], stage);
        // The placeholder key, the web tools and the updater off, the checkout's config removed.
        assert.equal(staged.launch.env[0], "GEMINI_API_KEY=agent-kit-deep-scan-placeholder", stage);
        assert.ok(staged.launch.env.includes("AGY_CLI_DISABLE_AUTO_UPDATE=true"), stage);
        assert.deepEqual(settingsOf(staged).permissions, { deny: ["read_url(*)"] }, stage);
        assert.ok(!toolsOf(fileOf(staged, "/agent-kit.md").text).includes("read_url"), stage);
        assert.equal(staged.launch.removeCheckoutConfig, true, stage);
        assert.ok(
          staged.checkoutConfig.includes(".agents") && staged.checkoutConfig.includes(".gemini"),
        );
      }
    }
  });

  it("leaves out what a request before the sandbox does not have", () => {
    const early = antigravity();
    assert.equal(early.launch.stdin, null);
    assert.deepEqual(early.launch.argv.slice(-2), ["--agent", "agent-kit"]);
    assert.ok(!early.launch.env.some((v) => v.startsWith("GOOGLE_GEMINI_BASE_URL=")));
  });
});

describe("what Consumers read about Antigravity CLI", () => {
  it("names the secret, the CLI's effort values and its own default model", () => {
    assert.equal(FACTS.displayName, "Antigravity CLI");
    assert.deepEqual(
      FACTS.secrets.map((s) => s.name),
      ["gemini_api_key"],
    );
    assert.match(FACTS.secrets[0].whereToGet, /^[^\n]+\.$/);
    assert.deepEqual(FACTS.effortValues, ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(FACTS.defaultModel, "gemini-3.1-pro");
  });
});

// The agent script runs in a real shell here, against a fake `agy` that
// records what it is started with; the paths are a temporary folder's.
describe("the agent script on an Antigravity plan", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "agent-kit-agy-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };

  const run = (name, fake) => {
    const at = join(root, name);
    const workspace = join(at, "workspace");
    const kitDir = join(at, "kit");
    const bin = join(at, "bin");
    for (const file of [
      ".agents/hooks.json",
      ".agent/hooks.json",
      "_agents/mcp_config.json",
      "_agent/hooks.json",
      ".gemini/settings.json",
    ]) {
      put(join(workspace, file), "planted");
    }
    put(join(workspace, "AGENTS.md"), "instructions");
    put(join(kitDir, "agy", "config", "hooks.json"), "planted");
    put(join(kitDir, "in", "brief.md"), "brief");
    put(join(bin, "agy"), `#!/bin/sh\n${fake(at)}\n`);
    spawnSync("chmod", ["+x", join(bin, "agy")]);
    const plan = antigravity({ ...REQUEST, kitDir, briefPath: join(kitDir, "in", "brief.md") });
    const script = agentScript({
      plan,
      workspace,
      kitDir,
      report: join(kitDir, "out", "report.md"),
    });
    const r = spawnSync("sh", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    return { r, at, workspace, kitDir, plan };
  };

  it("removes the checkout's config, writes the run's files and starts the CLI", () => {
    const { r, at, workspace, kitDir } = run(
      "ok",
      (dir) => `printf '%s ' "$@" > "${join(dir, "argv")}"\ncat > "${join(dir, "stdin")}"`,
    );
    assert.equal(r.status, 0, r.stderr);
    for (const gone of [".agents", ".agent", "_agents", "_agent", ".gemini"]) {
      assert.ok(!existsSync(join(workspace, gone)), gone);
    }
    assert.ok(existsSync(join(workspace, "AGENTS.md")), "an instruction file stays");
    assert.ok(
      !existsSync(join(kitDir, "agy", "config", "hooks.json")),
      "the CLI's folder is emptied",
    );
    const settings = readFileSync(join(kitDir, "agy", "antigravity-cli", "settings.json"));
    assert.equal(JSON.parse(settings).modelProvider, "gemini");
    assert.ok(existsSync(join(kitDir, "agy", "config", "agents", "agent-kit.md")));
    assert.equal(readFileSync(join(at, "stdin"), "utf8"), "brief");
    assert.match(readFileSync(join(at, "argv"), "utf8"), /--agent agent-kit /);
    assert.ok(!r.stdout.includes("model credential"));
  });

  it("prints the missing-credential line when the CLI says authentication is required", () => {
    const { r, plan } = run(
      "auth",
      () => `echo "Error: authentication required. Run 'agy' to log in, then retry." >&2\nexit 1`,
    );
    assert.equal(r.status, 1);
    assert.ok(r.stdout.split("\n").includes(credentialMarker(plan)), r.stdout);
  });

  it("does not print it when only the CLI's answer says so", () => {
    const { r, plan } = run("answer", () => `echo "Error: authentication required."\nexit 1`);
    assert.equal(r.status, 1);
    assert.ok(!r.stdout.includes(credentialMarker(plan)), r.stdout);
  });
});
