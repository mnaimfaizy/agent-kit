// Contract for the Gemini CLI Harness adapter (cli/src/harness/gemini.mjs):
// given a Stage request it returns the nine-part launch plan of ADR 0027 as
// plain data, and starts nothing; and the Launcher's agent script writes the
// plan's settings file and removes the checkout's Gemini config before the
// launch.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { agentScript } from "../cli/src/deep-scan/agent.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import { FACTS, gemini } from "../cli/src/harness/gemini.mjs";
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

const PINNED_IMAGE = /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-gemini@sha256:[0-9a-f]{64}$/;

/** The one settings file the plan writes, parsed. */
const settingsOf = (plan) => {
  assert.equal(plan.launch.files.length, 1);
  return JSON.parse(plan.launch.files[0].text);
};

/** The settings the install layer bakes into the image, parsed. */
const bakedSettings = (plan) => {
  const line = plan.installLayer.run.find((l) => l.includes("/etc/gemini-cli/settings.json"));
  return JSON.parse(/'(\{.*\})'/.exec(line)[1]);
};

/** The pins every run holds, in the image's system file and in the run's own. */
function assertPinned(settings) {
  assert.deepEqual(settings.tools.exclude, ["google_web_search", "web_fetch"]);
  assert.equal(settings.general.enableAutoUpdate, false);
  assert.equal(settings.general.enableAutoUpdateNotification, false);
  assert.equal(settings.privacy.usageStatisticsEnabled, false);
  assert.equal(settings.hooksConfig.enabled, false);
  assert.equal(settings.experimental.enableAgents, false);
  assert.equal(settings.advanced.ignoreLocalEnv, true);
  assert.deepEqual(settings.security.auth, {
    selectedType: "gemini-api-key",
    enforcedType: "gemini-api-key",
  });
}

describe("the Gemini CLI launch plan", () => {
  const plan = gemini({ ...REQUEST, credentialKind: "api-key" });

  it("is registered as the gemini harness", () => {
    assert.equal(ADAPTERS.gemini, gemini);
  });

  it("has the nine parts of ADR 0027, as plain data", () => {
    assert.deepEqual(Object.keys(plan), PARTS);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, "the plan is plain data");
    assert.deepEqual(plan.identity, {
      name: "gemini",
      displayName: "Gemini CLI",
      version: "0.71.1",
      major: 0,
    });
    assert.deepEqual(plan.modelRoute, { profile: "gemini-api" });
    assert.deepEqual(plan.stops, { turnCap: { stderrPattern: "Reached max session turns" } });
    assert.deepEqual(plan.transcript, { path: "/agent-kit/logs/agent.log" });
    assert.deepEqual(plan.instructionFiles, ["GEMINI.md"]);
  });

  it("installs from its Harness image alone, with the pins baked in as system settings", () => {
    const { image, env, run } = plan.installLayer;
    assert.match(image, PINNED_IMAGE, "pinned by digest beside the version");
    assert.deepEqual(env, []);
    assert.equal(run[0], "ln -sf /opt/agent-kit/bin/gemini /usr/local/bin/gemini \\");
    assertPinned(bakedSettings(plan));
    assert.doesNotMatch(layerDockerfile("node:22", plan.installLayer), /\bnpm\b/);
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
    assert.throws(() => gemini({ ...REQUEST, credentialKind: "subscription" }), /credential kind/);
    assert.deepEqual(gemini(REQUEST), plan, "an API key is the default");
  });

  it("launches headless with approvals off, the brief on stdin", () => {
    assert.deepEqual(plan.launch.argv, [
      "gemini",
      "--approval-mode",
      "yolo",
      "--output-format",
      "text",
      "--extensions",
      "none",
      "--allowed-mcp-server-names",
      "agent-kit-none",
      "--include-directories",
      "/agent-kit",
    ]);
    assert.deepEqual(plan.launch.stdin, { file: "/agent-kit/in/brief.md" });
    assert.equal(plan.launch.removeCheckoutConfig, true);
    assert.deepEqual(plan.launch.env, [
      "GEMINI_API_KEY=agent-kit-deep-scan-placeholder",
      "GEMINI_CLI_HOME=/agent-kit",
      "GEMINI_CLI_TRUST_WORKSPACE=true",
      "GEMINI_CLI_NO_RELAUNCH=true",
      "GOOGLE_GEMINI_BASE_URL=http://10.0.0.1:5",
    ]);
  });

  it("writes the run's settings outside the workspace, with the turn limit", () => {
    assert.equal(plan.launch.files[0].path, "/agent-kit/.gemini/settings.json");
    const settings = settingsOf(plan);
    assertPinned(settings);
    assert.equal(settings.model.maxSessionTurns, 200);
    assert.equal(settingsOf(gemini({ ...REQUEST, maxTurns: undefined })).model, undefined);
  });

  it("holds the caller key in place of the placeholder", () => {
    const keyed = gemini({ ...REQUEST, callerKey: "agent-kit-deep-scan-placeholder-abc" });
    assert.equal(keyed.launch.env[0], "GEMINI_API_KEY=agent-kit-deep-scan-placeholder-abc");
    assert.equal(
      keyed.credentials.accepted["api-key"].placeholder,
      "agent-kit-deep-scan-placeholder-abc",
    );
  });

  it("passes the model through, and takes no effort", () => {
    const named = gemini({ ...REQUEST, model: "gemini-x" });
    assert.deepEqual(named.launch.argv.slice(-2), ["--model", "gemini-x"]);
    assert.ok(!gemini({ ...REQUEST, effort: "high" }).launch.argv.includes("high"));
  });

  it("removes the checkout's Gemini config, its skills and its .env", () => {
    assert.deepEqual(plan.checkoutConfig, [".gemini", ".agents/skills", ".env"]);
  });

  it("leaves out what a request before the sandbox does not have", () => {
    const early = gemini();
    assert.equal(early.launch.stdin, null);
    assert.deepEqual(early.launch.argv.slice(-2), ["--allowed-mcp-server-names", "agent-kit-none"]);
    assert.ok(!early.launch.env.some((v) => v.startsWith("GOOGLE_GEMINI_BASE_URL=")));
  });
});

describe("what Consumers read about Gemini CLI", () => {
  it("names the secret, no effort setting and the CLI's own default model", () => {
    assert.equal(FACTS.displayName, "Gemini CLI");
    assert.deepEqual(
      FACTS.secrets.map((s) => s.name),
      ["gemini_api_key"],
    );
    assert.match(FACTS.secrets[0].whereToGet, /^[^\n]+\.$/);
    assert.deepEqual(FACTS.effortValues, []);
    assert.equal(FACTS.defaultModel, "auto");
  });
});

// The agent script runs in a real shell here, against a fake `gemini` that
// records what it is started with; the paths are a temporary folder's.
describe("the agent script on a Gemini plan", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "agent-kit-gemini-"));
  after(() => rmSync(root, { recursive: true, force: true }));

  it("removes the checkout's config, writes the settings and starts the CLI", () => {
    const workspace = join(root, "workspace");
    const kitDir = join(root, "kit");
    const bin = join(root, "bin");
    const put = (path, text) => {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text);
    };
    for (const file of [".gemini/settings.json", ".agents/skills/x/SKILL.md", ".env"]) {
      put(join(workspace, file), "planted");
    }
    put(join(workspace, "GEMINI.md"), "instructions");
    put(join(kitDir, ".gemini", "planted.toml"), "planted");
    put(join(kitDir, "in", "brief.md"), "brief");
    put(
      join(bin, "gemini"),
      `#!/bin/sh\nprintf '%s ' "$@" > "${join(root, "argv")}"\ncat > "${join(root, "stdin")}"\n`,
    );
    spawnSync("chmod", ["+x", join(bin, "gemini")]);
    const plan = gemini({ ...REQUEST, kitDir, briefPath: join(kitDir, "in", "brief.md") });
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
    assert.equal(r.status, 0, r.stderr);
    for (const gone of [".gemini", ".agents/skills", ".env"]) {
      assert.ok(!existsSync(join(workspace, gone)), gone);
    }
    assert.ok(existsSync(join(workspace, "GEMINI.md")), "an instruction file stays");
    assert.ok(
      !existsSync(join(kitDir, ".gemini", "planted.toml")),
      "the settings folder is emptied",
    );
    assertPinned(JSON.parse(readFileSync(join(kitDir, ".gemini", "settings.json"), "utf8")));
    assert.equal(readFileSync(join(root, "stdin"), "utf8"), "brief");
    assert.match(readFileSync(join(root, "argv"), "utf8"), /--approval-mode yolo /);
  });
});
