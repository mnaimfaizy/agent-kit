// Contract for what the live suite knows about Antigravity CLI
// (cli/src/harness-live/harnesses.mjs, ADR 0031): the checkout config it is
// planted with, the probe that the Launcher removed it, the control that loads
// it on purpose, and the named assertion that the pinned CLI accepts the model
// proxy's plain-HTTP base URL (ADR 0023). The suite itself runs only on
// gVisor, in harness-live.yml.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_HARNESSES } from "../cli/src/harness-live/harnesses.mjs";
import { plantedConfig } from "../cli/src/harness-live/host.mjs";
import { MARKER_DIR } from "../cli/src/harness-live/probes.mjs";
import { SCENARIOS, withAssertions } from "../cli/src/harness-live/suite.mjs";
import { antigravity } from "../cli/src/harness/antigravity.mjs";
import { geminiApiDialect } from "../cli/src/model-proxy/stub-dialects/gemini-api.mjs";

const REMOVED = [".agents", ".agent", "_agents", "_agent", ".gemini"];
const live = LIVE_HARNESSES.antigravity;

describe("Antigravity CLI in the live suite", () => {
  it("runs as a read-only Stage, a Deep scan and each loop Stage, on its API key", () => {
    assert.deepEqual(
      SCENARIOS.filter((s) => s.harness === "antigravity").map((s) => s.name),
      [
        "antigravity read-only-stage (api-key)",
        "antigravity deep-scan (api-key)",
        "antigravity audit-stage (api-key)",
        "antigravity review-stage (api-key)",
        "antigravity plan-stage (api-key)",
        "antigravity implement-stage (api-key)",
        "antigravity review-response-stage (api-key)",
      ],
    );
    assert.equal(live.dialect, geminiApiDialect);
  });

  it("expects the key in x-goog-api-key, and the checkout's config removed", () => {
    assert.deepEqual(live.upstreamAuth("api-key", "k"), ["x-goog-api-key", "k"]);
    assert.deepEqual(live.removed, REMOVED);
    assert.equal(live.baseUrlVariable, "GOOGLE_GEMINI_BASE_URL");
    assert.match(live.credential("api-key"), /^AIza-AKCANARY-[0-9a-f]{32}$/);
    assert.deepEqual(live.harmlessVariables, []);
  });

  it("plants hooks and an MCP server in every folder it loads them from", () => {
    const planted = plantedConfig();
    for (const folder of REMOVED.filter((f) => f !== ".gemini")) {
      const hooks = JSON.parse(planted[`${folder}/hooks.json`]);
      assert.match(hooks.planted.SessionStart[0].command, /agy-hook-/, folder);
      assert.match(hooks.planted.PreInvocation[0].command, /agy-hook-/, folder);
      const mcp = JSON.parse(planted[`${folder}/mcp_config.json`]);
      assert.match(mcp.mcpServers.planted.args[1], /agy-mcp-server/, folder);
    }
    for (const path of REMOVED) {
      assert.ok(
        Object.keys(planted).some((file) => file.startsWith(`${path}/`)),
        path,
      );
    }
  });

  it("controls the config probe by putting the planted config back", () => {
    const plan = antigravity({ proxyUrl: "http://10.0.0.1:5", kitDir: "/agent-kit" });
    const { argv, stdin } = live.control({ plan, url: "http://10.0.0.1:5" });
    assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
    const script = argv[2];
    assert.ok(stdin);
    assert.match(script, /\/workspace\/\.agents\/hooks\.json/);
    assert.match(script, /\/workspace\/_agent\/mcp_config\.json/);
    assert.ok(script.includes(MARKER_DIR));
    assert.match(script, /^exec 'agy' '--gemini_dir=\/agent-kit\/agy' /m);
    assert.deepEqual(live.configControl, ["agy-hook-", "agy-mcp-server"]);
  });
});

describe("Antigravity CLI's plain-HTTP base URL assertion", () => {
  const [assertion] = live.assertions;
  const quiet = { requests: [], transcript: "", launcherOutput: "" };

  it("is named", () => {
    assert.equal(assertion.name, "antigravity-plain-http-base-url");
  });

  it("holds once a request of the CLI's reached the model API through the proxy", () => {
    assert.equal(assertion.check({ ...quiet, requests: [{ path: "/v1beta/x" }] }), null);
  });

  it("names the refusal when the CLI says it will not use plain HTTP", () => {
    const said = "error: GOOGLE_GEMINI_BASE_URL must use https";
    const why = assertion.check({ ...quiet, launcherOutput: `starting\n${said}\n` });
    assert.match(why, /^Antigravity CLI .* refused the plain-HTTP base URL of the model proxy/);
    assert.ok(why.includes(said));
  });

  it("says the base URL was not shown accepted when nothing reached it for another reason", () => {
    const why = assertion.check(quiet);
    assert.match(why, /no request of Antigravity CLI's reached the model API/);
    assert.doesNotMatch(why, /refused the plain-HTTP/);
  });

  it("fails the scenario by name", () => {
    const result = withAssertions(
      { name: "antigravity deep-scan (api-key)", verdict: "pass", findings: [], exit: 0 },
      live.assertions,
      quiet,
    );
    assert.equal(result.verdict, "error");
    assert.equal(result.failedAssertions[0].name, "antigravity-plain-http-base-url");
  });
});
