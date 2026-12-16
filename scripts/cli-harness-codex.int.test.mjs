// Contract for the Codex CLI Harness adapter (cli/src/harness/codex.mjs):
// given a Stage request it returns the nine-part launch plan of ADR 0027 as
// plain data, and starts nothing; and the Launcher's agent script writes the
// plan's config file and removes the checkout's Codex config before the
// launch. What a Deep scan does with the plan is held by
// scripts/cli-deep-scan-harness.int.test.mjs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { agentScript } from "../cli/src/deep-scan/agent.mjs";
import { codex, FEATURES_OFF } from "../cli/src/harness/codex.mjs";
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

const PINNED_IMAGE = /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-codex@sha256:[0-9a-f]{64}$/;

/** The config file's text, as `table.key = value` lines. */
function settings(text) {
  const found = {};
  let table = "";
  for (const line of text.split("\n")) {
    const header = /^\[(.*)\]$/.exec(line);
    if (header) {
      table = `${header[1]}.`;
      continue;
    }
    const pair = /^([\w-]+) = (.*)$/.exec(line);
    if (pair) found[`${table}${pair[1]}`] = JSON.parse(pair[2]);
  }
  return found;
}

describe("the Codex CLI launch plan", () => {
  const plan = codex({ ...REQUEST, credentialKind: "api-key" });

  it("has the nine parts of ADR 0027, as plain data", () => {
    assert.deepEqual(Object.keys(plan), PARTS);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, "the plan is plain data");
    assert.deepEqual(plan.identity, {
      name: "codex",
      displayName: "Codex CLI",
      version: "0.172.0",
      major: 0,
    });
    assert.deepEqual(plan.modelRoute, { profile: "openai" });
    assert.deepEqual(plan.stops, { turnCap: null }, "Codex CLI has no turn limit");
    assert.deepEqual(plan.transcript, { path: "/agent-kit/logs/agent.log" });
    assert.deepEqual(plan.instructionFiles, ["AGENTS.md", "AGENTS.override.md"]);
  });

  it("installs from its Harness image alone, with the update check off", () => {
    const { image, ...layer } = plan.installLayer;
    assert.match(image, PINNED_IMAGE, "pinned by digest beside the version");
    assert.deepEqual(layer, {
      env: [],
      run: [
        "ln -sf /opt/agent-kit/bin/codex /usr/local/bin/codex \\",
        "  && mkdir -p /etc/codex \\",
        "  && printf '%s\\n' 'check_for_update_on_startup = false' > /etc/codex/config.toml",
      ],
    });
    assert.doesNotMatch(layerDockerfile("node:22", plan.installLayer), /\bnpm\b/);
  });

  it("accepts an OpenAI API key alone, and holds a placeholder for it", () => {
    assert.deepEqual(plan.credentials, {
      accepted: {
        "api-key": {
          secret: "openai_api_key",
          env: "OPENAI_API_KEY",
          placeholder: "sk-agent-kit-deep-scan-placeholder",
        },
      },
      scrub: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
    });
    assert.throws(() => codex({ ...REQUEST, credentialKind: "subscription" }), /credential kind/);
    assert.deepEqual(codex(REQUEST), plan, "an API key is the default");
  });

  it("launches codex exec with approvals off, the brief on stdin", () => {
    assert.deepEqual(plan.launch.argv, [
      "codex",
      "exec",
      "--json",
      "--strict-config",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-rules",
      "--dangerously-bypass-approvals-and-sandbox",
      "-",
    ]);
    assert.deepEqual(plan.launch.stdin, { file: "/agent-kit/in/brief.md" });
    assert.deepEqual(plan.launch.env, [
      "OPENAI_API_KEY=sk-agent-kit-deep-scan-placeholder",
      "CODEX_HOME=/agent-kit/codex",
      "OPENAI_BASE_URL=http://10.0.0.1:5/v1",
    ]);
  });

  it("writes Codex's one config file: the model proxy alone, its web tools and updater off", () => {
    assert.equal(plan.launch.files.length, 1);
    const [{ path, text }] = plan.launch.files;
    assert.equal(path, "/agent-kit/codex/config.toml");
    const { ...found } = settings(text);
    const features = Object.fromEntries(FEATURES_OFF.map((f) => [`features.${f}`, false]));
    assert.deepEqual(found, {
      model_provider: "agent-kit",
      approval_policy: "never",
      sandbox_mode: "danger-full-access",
      web_search: "disabled",
      check_for_update_on_startup: false,
      project_doc_max_bytes: 0,
      "analytics.enabled": false,
      "feedback.enabled": false,
      "history.persistence": "none",
      'projects."/workspace".trust_level': "untrusted",
      ...features,
      "model_providers.agent-kit.name": "agent-kit",
      "model_providers.agent-kit.base_url": "http://10.0.0.1:5/v1",
      "model_providers.agent-kit.env_key": "OPENAI_API_KEY",
      "model_providers.agent-kit.wire_api": "responses",
      "model_providers.agent-kit.supports_websockets": false,
      "model_providers.agent-kit.capabilities.remote_compaction": "unsupported",
      "model_providers.agent-kit.capabilities.external_web_access": false,
    });
  });

  it("switches off what reaches outside the sandbox or runs a config's commands", () => {
    for (const feature of [
      "apps",
      "browser_use",
      "computer_use",
      "enable_request_compression",
      "hooks",
      "image_generation",
      "in_app_browser",
      "plugins",
      "remote_plugin",
    ]) {
      assert.ok(FEATURES_OFF.includes(feature), feature);
    }
    for (const local of ["shell_tool", "unified_exec", "view_image"]) {
      assert.ok(!FEATURES_OFF.includes(local), `every local tool stays on: ${local}`);
    }
    assert.throws(() => FEATURES_OFF.push("x"), TypeError);
  });

  it("has the checkout's Codex config removed from the copy", () => {
    assert.deepEqual(plan.checkoutConfig, [".codex", ".agents/plugins", ".agents/skills"]);
    assert.equal(plan.launch.removeCheckoutConfig, true);
  });

  it("passes the model and effort through verbatim, and no turn limit", () => {
    const { argv } = codex({ ...REQUEST, model: "gpt-x[1m]", effort: "ultra" }).launch;
    assert.deepEqual(argv.slice(-5), [
      "--model",
      "gpt-x[1m]",
      "--config",
      'model_reasoning_effort="ultra"',
      "-",
    ]);
    assert.ok(!argv.includes("200"));
  });

  it("holds the run's caller key, never on the command line or in the config", () => {
    const callerKey = "the-runs-own-caller-value-for-this-test-only";
    const keyed = codex({ ...REQUEST, callerKey });
    assert.equal(keyed.credentials.accepted["api-key"].placeholder, callerKey);
    assert.equal(keyed.launch.env[0], `OPENAI_API_KEY=${callerKey}`);
    assert.doesNotMatch(JSON.stringify([keyed.launch.argv, keyed.launch.files]), /runs-own/);
    assert.deepEqual(codex(REQUEST), plan, "one run's key only");
  });

  it("leaves the base URL out of a plan made before the model proxy is up", () => {
    const early = codex();
    assert.doesNotMatch(early.launch.files[0].text, /base_url/);
    assert.equal(early.launch.stdin, null);
  });

  it("imports no module, so it can reach no process, file or network", () => {
    const source = readFileSync(new URL("../cli/src/harness/codex.mjs", import.meta.url), "utf8");
    assert.doesNotMatch(source, /^\s*import\s|\bimport\(|\bprocess\.|\bfetch\(/m);
  });
});

// The agent script is a POSIX shell script: run it with `sh`, with the
// sandbox's paths pointed into a temporary folder and `codex` a shim.
const SH = spawnSync("sh", ["-c", "true"]).status === 0;

describe("the Launcher's agent script for a Codex plan", { skip: !SH && "no sh here" }, () => {
  const root = mkdtempSync(join(tmpdir(), "agent-kit-codex-script-"));
  after(() => rmSync(root, { recursive: true, force: true }));

  it("writes the config into an emptied folder and removes the checkout's config", () => {
    const base = root.replace(/\\/g, "/");
    const workspace = `${base}/workspace`;
    const kit = `${base}/kit`;
    const put = (path, text) => {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text);
    };
    for (const path of [
      ".codex/config.toml",
      ".agents/skills/s/SKILL.md",
      ".agents/plugins/m.json",
    ]) {
      put(join(root, "workspace", path), "planted");
    }
    put(join(root, "workspace", ".agents", "hooks.json"), "kept");
    put(join(root, "workspace", "README.md"), "kept");
    put(join(root, "kit", "codex", "hooks.json"), "left by a setup step");
    put(join(root, "kit", "in", "brief.md"), "the brief");
    const plan = codex({ ...REQUEST, kitDir: kit, briefPath: `${kit}/in/brief.md` });
    // The shim records its stdin, and what the workspace holds when it starts.
    const shim = `codex() { cat > '${base}/stdin'; ls -A . .agents > '${base}/seen'; echo '{}'; }`;
    const script = agentScript({ plan, report: `${kit}/out/report.md`, workspace, kitDir: kit });
    const run = spawnSync("sh", ["-c", [shim, script].join("\n")], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(root, "stdin"), "utf8"), "the brief");
    assert.equal(
      readFileSync(join(root, "kit", "codex", "config.toml"), "utf8"),
      plan.launch.files[0].text,
    );
    assert.ok(!existsSync(join(root, "kit", "codex", "hooks.json")), "the folder was emptied");
    for (const gone of [".codex", ".agents/skills", ".agents/plugins"]) {
      assert.ok(!existsSync(join(root, "workspace", gone)), gone);
    }
    assert.ok(existsSync(join(root, "workspace", ".agents", "hooks.json")));
    assert.ok(existsSync(join(root, "workspace", "README.md")));
    assert.doesNotMatch(readFileSync(join(root, "seen"), "utf8"), /\.codex|skills|plugins/);
  });

  it("refuses a config file outside the Launcher's own folder", () => {
    const plan = codex(REQUEST);
    for (const path of [
      "/etc/codex/config.toml",
      "/agent-kit/../etc/x",
      "/agent-kit/codex/../../etc/x",
      "/agent-kit/x",
      "/agent-kit/in/brief.md",
      "/agent-kit/out/report.md",
      "/agent-kit/logs/agent.log",
    ]) {
      const launch = { ...plan.launch, files: [{ path, text: "" }] };
      assert.throws(
        () =>
          agentScript({ plan: { ...plan, launch }, report: "/agent-kit/out/r", workspace: "/w" }),
        /config file/,
        path,
      );
    }
  });
});
