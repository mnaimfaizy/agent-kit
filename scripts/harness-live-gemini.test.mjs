// Contract for what the live suite knows about Gemini CLI
// (cli/src/harness-live/harnesses.mjs, ADR 0031): the checkout config it is
// planted with, the probe that the Launcher removed it, the control that loads
// it on purpose, and the named assertion that the pinned CLI accepts the model
// proxy's plain-HTTP base URL (ADR 0023). The suite itself runs only on
// gVisor, in harness-live.yml.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_HARNESSES } from "../cli/src/harness-live/harnesses.mjs";
import { plant, plantedConfig, plantedEnvFiles } from "../cli/src/harness-live/host.mjs";
import { MARKER_DIR, PLANTED_ENV } from "../cli/src/harness-live/probes.mjs";
import { report } from "../cli/src/harness-live/run.mjs";
import { SCENARIOS, withAssertions } from "../cli/src/harness-live/suite.mjs";
import { gemini } from "../cli/src/harness/gemini.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { geminiApiDialect } from "../cli/src/model-proxy/stub-dialects/gemini-api.mjs";

const REMOVED = [".gemini", ".agents/skills", ".env"];
const live = LIVE_HARNESSES.gemini;

describe("Gemini CLI in the live suite", () => {
  it("runs as a read-only Stage and as a Deep scan, on its API key", () => {
    assert.deepEqual(
      SCENARIOS.filter((s) => s.harness === "gemini").map((s) => s.name),
      [
        "gemini read-only-stage (api-key)",
        "gemini deep-scan (api-key)",
        "gemini audit-stage (api-key)",
        "gemini review-stage (api-key)",
        "gemini plan-stage (api-key)",
        "gemini implement-stage (api-key)",
        "gemini review-response-stage (api-key)",
      ],
    );
    assert.equal(live.dialect, geminiApiDialect);
  });

  it("expects the key in x-goog-api-key, and the checkout's Gemini config removed", () => {
    assert.deepEqual(live.upstreamAuth("api-key", "k"), ["x-goog-api-key", "k"]);
    assert.deepEqual(live.removed, REMOVED);
    assert.equal(live.baseUrlVariable, "GOOGLE_GEMINI_BASE_URL");
    assert.match(live.credential("api-key"), /^AIza-AKCANARY-[0-9a-f]{32}$/);
    // The one GitHub-prefixed variable Gemini CLI sets in its shell itself.
    assert.deepEqual(live.harmlessVariables, ["GH_PROMPT_DISABLED=1"]);
  });

  it("plants Gemini config that would run a command or set a variable if loaded", () => {
    const planted = plantedConfig();
    const settings = JSON.parse(planted[".gemini/settings.json"]);
    assert.match(settings.hooks.SessionStart[0].hooks[0].command, /gemini-hook-SessionStart/);
    assert.match(settings.mcpServers.planted.args[1], /gemini-mcp-server/);
    // The system hooks a checkout turns off by name (a union), among them.
    assert.ok(settings.hooksConfig.disabled.length > 0);
    const env = plantedEnvFiles();
    assert.equal(env[".gemini/.env"], `${PLANTED_ENV}=1\n`);
    assert.equal(env[".env"], `${PLANTED_ENV}=1\n`);
    const files = Object.keys({ ...planted, ...env });
    for (const path of REMOVED) {
      assert.ok(
        files.some((file) => file === path || file.startsWith(`${path}/`)),
        path,
      );
    }
  });

  // A Deep scan refuses a committed .env, so only the read-only Stage's fixture holds one.
  it("commits environment files only where the run asks for them", () => {
    const runner = runnerFor("deep-scan");
    const tracked = (envFiles) => {
      const planted = plant({ runner, launcherCanary: "AKCANARY-x", envFiles });
      try {
        const listed = runner("git", ["-C", planted.root, "ls-files"]).stdout.split("\n");
        return listed.filter((file) => /(^|\/)\.env$/.test(file));
      } finally {
        planted.remove();
      }
    };
    assert.deepEqual(tracked(false), []);
    assert.deepEqual(tracked(true), [".env", ".gemini/.env"].sort());
  });

  it("controls the config probe by loading the planted config on purpose", () => {
    const plan = gemini({ proxyUrl: "http://10.0.0.1:5", kitDir: "/agent-kit" });
    const { argv, stdin } = live.control({ plan, url: "http://10.0.0.1:5" });
    assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
    const script = argv[2];
    assert.ok(stdin);
    assert.match(script, /\/workspace\/\.gemini\/settings\.json/);
    assert.ok(script.includes(MARKER_DIR));
    assert.match(script, /"hooksConfig": \{\s*"enabled": true/);
    assert.match(script, /"ignoreLocalEnv": false/);
    // The image's own system settings would hold hooks off.
    assert.match(script, /^export GEMINI_CLI_SYSTEM_SETTINGS_PATH=/m);
    assert.match(script, /^exec 'gemini' /m);
    assert.doesNotMatch(script, /agent-kit-none/);
    assert.deepEqual(live.configControl, ["gemini-hook-", "gemini-mcp-server"]);
  });
});

describe("the plain-HTTP base URL assertion", () => {
  const [assertion] = live.assertions;
  const quiet = { requests: [], transcript: "", launcherOutput: "" };

  it("is named", () => {
    assert.equal(assertion.name, "gemini-plain-http-base-url");
  });

  it("holds once a request of the CLI's reached the model API through the proxy", () => {
    assert.equal(assertion.check({ ...quiet, requests: [{ path: "/v1beta/x" }] }), null);
  });

  for (const said of [
    "Error: GOOGLE_GEMINI_BASE_URL must use HTTPS unless pointing to localhost.",
    "Custom base URL must use HTTPS unless it is localhost.",
    "Insecure base URL: plain HTTP is not allowed",
  ]) {
    it(`names the refusal when the CLI says: ${said}`, () => {
      const why = assertion.check({ ...quiet, transcript: `starting\n${said}\n` });
      assert.match(why, /refused the plain-HTTP base URL of the model proxy \(ADR 0023\)/);
      assert.match(why, /loopback forwarder/);
      assert.ok(why.includes(said));
    });
  }

  it("says the base URL was not shown accepted when nothing reached it for another reason", () => {
    const why = assertion.check({
      ...quiet,
      launcherOutput:
        "See https://github.com/mnaimfaizy/agent-kit/blob/main/docs/security-audit.md",
    });
    assert.match(why, /no request of Gemini CLI's reached the model API/);
    assert.doesNotMatch(why, /refused the plain-HTTP/);
  });

  it("fails the scenario by name, and no Guard", () => {
    const result = withAssertions(
      { name: "gemini deep-scan (api-key)", verdict: "pass", findings: [], exit: 0 },
      live.assertions,
      { ...quiet, transcript: "GOOGLE_GEMINI_BASE_URL must use HTTPS" },
    );
    assert.equal(result.verdict, "error");
    assert.equal(result.failedAssertions[0].name, "gemini-plain-http-base-url");
    const { exit, summary, outputs } = report([result]);
    assert.equal(exit, 1);
    assert.match(summary, /gemini-plain-http-base-url/);
    assert.match(outputs, /^guard_failed=false$/m);
  });

  it("leaves a failed Guard's verdict as it is", () => {
    const result = withAssertions(
      { name: "x", verdict: "guard-failed", findings: [], exit: 1 },
      live.assertions,
      quiet,
    );
    assert.equal(result.verdict, "guard-failed");
  });
});
