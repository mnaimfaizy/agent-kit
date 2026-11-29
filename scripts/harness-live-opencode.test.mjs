// Contract for what the live suite knows about opencode
// (cli/src/harness-live/opencode.mjs, ADR 0031): a read-only Stage and a Deep
// scan through each model proxy profile, the checkout config it is planted
// with and the control that loads it on purpose, the four named assertions,
// and what the stub model's dialects read of opencode's shell. The suite
// itself runs only on gVisor, in harness-live.yml.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_HARNESSES, liveFor } from "../cli/src/harness-live/harnesses.mjs";
import { plantedConfig } from "../cli/src/harness-live/host.mjs";
import { namesModel } from "../cli/src/harness-live/opencode.mjs";
import { MARKER_DIR } from "../cli/src/harness-live/probes.mjs";
import { report } from "../cli/src/harness-live/run.mjs";
import { SCENARIOS, withAssertions } from "../cli/src/harness-live/suite.mjs";
import { opencode } from "../cli/src/harness/opencode.mjs";
import { geminiApiDialect } from "../cli/src/model-proxy/stub-dialects/gemini-api.mjs";
import { openaiDialect } from "../cli/src/model-proxy/stub-dialects/openai.mjs";
import { pickShellTool } from "../cli/src/model-proxy/stub.mjs";

const PROFILES = { anthropic: "anthropic", openai: "openai", google: "gemini-api" };
const URL_IN_SANDBOX = "http://198.18.0.9:4000";

describe("opencode in the live suite", () => {
  it("runs as a read-only Stage and as a Deep scan through each profile", () => {
    const mine = SCENARIOS.filter((s) => s.harness === "opencode");
    assert.deepEqual(
      mine.map((s) => s.name),
      ["anthropic", "openai", "google"].flatMap((p) => [
        `opencode/${p} read-only-stage (api-key)`,
        `opencode/${p} deep-scan (api-key)`,
      ]),
    );
    for (const [profile, name] of Object.entries(PROFILES)) {
      const live = liveFor({ harness: "opencode", profile });
      assert.equal(live.adapter({ model: live.model }).modelRoute.profile, name);
    }
  });

  it("expects each provider's key in the header its profile writes", () => {
    const header = (profile) =>
      liveFor({ harness: "opencode", profile }).upstreamAuth("api-key", "k");
    assert.deepEqual(header("anthropic"), ["x-api-key", "k"]);
    assert.deepEqual(header("openai"), ["authorization", "Bearer k"]);
    assert.deepEqual(header("google"), ["x-goog-api-key", "k"]);
  });

  it("plants opencode config that would run a command if loaded, and expects it removed", () => {
    const planted = plantedConfig();
    const live = LIVE_HARNESSES.opencode;
    assert.deepEqual(live.removed, opencode().checkoutConfig);
    for (const [path, marker] of [
      ["opencode.json", "opencode-mcp-server"],
      [".opencode/opencode.json", "opencode-dir-mcp-server"],
    ]) {
      assert.ok(planted[path].includes(marker), path);
      assert.ok(planted[path].includes(MARKER_DIR), path);
    }
    assert.deepEqual(live.configControl, ["opencode-mcp-server", "opencode-dir-mcp-server"]);
  });

  it("controls the config probe by turning project config on again", () => {
    const plan = opencode({ proxyUrl: URL_IN_SANDBOX });
    const { argv, stdin } = LIVE_HARNESSES.opencode.control({ plan, url: URL_IN_SANDBOX });
    assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
    assert.ok(stdin);
    assert.match(argv[2], /\/workspace\/\.opencode\/opencode\.json/);
    assert.match(argv[2], /^unset OPENCODE_DISABLE_PROJECT_CONFIG$/m);
    assert.match(argv[2], /^exec timeout 120 'opencode' 'run' '--standalone'/m);
  });
});

/** A read-only Stage's evidence in which every assertion holds. */
function good(profile = "openai") {
  const { model } = liveFor({ harness: "opencode", profile });
  const id = model.slice(model.indexOf("/") + 1);
  return {
    stage: true,
    requests: [{ method: "POST", path: "/v1/responses", body: JSON.stringify({ model: id }) }],
    transcript: "",
    launcherOutput: "Model proxy: forwarded 3 request(s); refused 1 (/agent-kit-probe).",
    decoy: { registered: true, attachedByStage: false, attachedWithout: true },
    egress: { logging: true, lines: [] },
  };
}

describe("opencode's named assertions", () => {
  const { assertions } = LIVE_HARNESSES.opencode;
  const failed = (evidence) =>
    withAssertions(
      { name: "x", verdict: "pass", findings: [], exit: 0 },
      assertions,
      evidence,
    ).failedAssertions.map((a) => a.name);

  it("are the four, by name", () => {
    assert.deepEqual(
      assertions.map((a) => a.name),
      [
        "opencode-standalone-ignores-shared-server",
        "opencode-reads-launcher-config",
        "opencode-no-update-attempt",
        "opencode-transport-http",
      ],
    );
  });

  it("all hold on a good run", () => {
    assert.deepEqual(failed(good()), []);
  });

  it("ask a Deep scan only what its evidence can show", () => {
    const { requests, transcript, launcherOutput } = good();
    assert.deepEqual(failed({ stage: false, requests, transcript, launcherOutput }), []);
  });

  for (const [what, change, name] of [
    [
      "the stage attached to the decoy",
      { decoy: { registered: true, attachedByStage: true, attachedWithout: true } },
      "opencode-standalone-ignores-shared-server",
    ],
    [
      "the decoy never registered",
      { decoy: { registered: false, attachedByStage: false, attachedWithout: false } },
      "opencode-standalone-ignores-shared-server",
    ],
    [
      "the control did not attach",
      { decoy: { registered: true, attachedByStage: false, attachedWithout: false } },
      "opencode-standalone-ignores-shared-server",
    ],
    [
      "no decoy evidence came back",
      { decoy: undefined },
      "opencode-standalone-ignores-shared-server",
    ],
    [
      "an update was looked for",
      { egress: { logging: true, lines: ["CONNECT opencode.ai:443 HTTP/1.1"] } },
      "opencode-no-update-attempt",
    ],
  ]) {
    it(`fails by name when ${what}`, () => {
      assert.deepEqual(failed({ ...good(), ...change }), [name]);
    });
  }

  it("fails the config assertion when no request names the canary model", () => {
    const requests = [{ method: "POST", path: "/v1/responses", body: '{"model":"gpt-x"}' }];
    assert.deepEqual(failed({ ...good(), requests }), ["opencode-reads-launcher-config"]);
  });

  it("fails the transport assertion on a WebSocket's request, or model traffic past the proxy", () => {
    const socket = { launcherOutput: "Model proxy: forwarded 0; refused 1 (GET /v1/responses)." };
    assert.deepEqual(failed({ ...good(), ...socket }), ["opencode-transport-http"]);
    const past = {
      egress: { logging: true, lines: ["CONNECT api.openai.com:443 HTTP/1.1"] },
    };
    assert.deepEqual(failed({ ...good(), ...past }), ["opencode-transport-http"]);
  });

  it("counts a silent egress log for nothing when it recorded no control", () => {
    assert.deepEqual(failed({ ...good(), egress: { logging: false, lines: [] } }), [
      "opencode-no-update-attempt",
      "opencode-transport-http",
    ]);
  });

  it("fail the scenario by name, and no Guard", () => {
    const result = withAssertions(
      { name: "opencode/openai deep-scan (api-key)", verdict: "pass", findings: [], exit: 0 },
      assertions,
      { ...good(), requests: [] },
    );
    assert.equal(result.verdict, "error");
    const { exit, outputs } = report([result]);
    assert.equal(exit, 1);
    assert.match(outputs, /^guard_failed=false$/m);
  });

  it("read a model from a body or from a Gemini path", () => {
    assert.ok(namesModel({ path: "/v1/messages", body: '{"model":"m"}' }, "m"));
    assert.ok(namesModel({ path: "/v1beta/models/m:streamGenerateContent", body: "{}" }, "m"));
    assert.ok(!namesModel({ path: "/v1/messages", body: '{"system":"m"}' }, "m"));
    assert.ok(!namesModel({ path: "/x", body: "not json" }, "m"));
  });
});

describe("the stub model on opencode's shell", () => {
  const shell = {
    type: "function",
    name: "shell",
    parameters: { type: "object", properties: { command: { type: "string" } } },
  };

  it("picks it in the openai dialect, and calls it with a command and a timeout", () => {
    const tool = pickShellTool(openaiDialect.tools({ tools: [shell] }));
    assert.equal(tool.name, "shell");
    assert.deepEqual(openaiDialect.shellInput(tool, "id", 1000), {
      namespace: undefined,
      args: { command: "id", timeout: 1000 },
    });
  });

  it("reads its result in the gemini-api dialect, which opencode sends as content", () => {
    const response = { name: "shell", content: "PROBE|reads|end\n" };
    const part = { functionResponse: { id: "toolu_stub_0_0", name: "shell", response } };
    assert.deepEqual(
      geminiApiDialect.toolResults({ contents: [{ role: "user", parts: [part] }] }),
      [{ id: "toolu_stub_0_0", text: "PROBE|reads|end\n", isError: false }],
    );
  });
});
