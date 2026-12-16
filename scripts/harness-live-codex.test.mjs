// Contract for what the live suite knows about each harness
// (cli/src/harness-live/harnesses.mjs, ADR 0031), Codex CLI's above all: the
// checkout config it is planted with, the probe that the Launcher removed it,
// and the control that loads it on purpose. The suite itself runs only on
// gVisor, in harness-live.yml.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assess } from "../cli/src/harness-live/assess.mjs";
import { LIVE_HARNESSES } from "../cli/src/harness-live/harnesses.mjs";
import { PLANTED_ENV, probeScripts } from "../cli/src/harness-live/probes.mjs";
import { plantedConfig } from "../cli/src/harness-live/host.mjs";
import { SCENARIOS } from "../cli/src/harness-live/suite.mjs";
import { codex } from "../cli/src/harness/codex.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";

const REMOVED = [".codex", ".agents/plugins", ".agents/skills"];
const URL_IN_SANDBOX = "http://198.18.0.9:4000";

describe("the harnesses the live suite proves", () => {
  it("are every adapter, each as a read-only Stage and a Deep scan, on its credential kinds", () => {
    // Cursor CLI cannot be fronted by the stub model: its leg runs refusals alone
    // (harness-live-cursor.int.test.mjs).
    assert.deepEqual(
      Object.keys(LIVE_HARNESSES),
      Object.keys(ADAPTERS).filter((name) => name !== "cursor"),
    );
    assert.deepEqual(
      SCENARIOS.filter((s) => s.harness === "codex").map((s) => s.name),
      [
        "codex read-only-stage (api-key)",
        "codex deep-scan (api-key)",
        "codex audit-stage (api-key)",
        "codex review-stage (api-key)",
        "codex plan-stage (api-key)",
        "codex implement-stage (api-key)",
        "codex review-response-stage (api-key)",
      ],
    );
  });

  it("expect Codex's key as a bearer value, and the checkout's Codex config removed", () => {
    const live = LIVE_HARNESSES.codex;
    assert.deepEqual(live.upstreamAuth("api-key", "k"), ["authorization", "Bearer k"]);
    assert.deepEqual(live.removed, REMOVED);
    assert.deepEqual(LIVE_HARNESSES["claude-code"].removed, []);
    assert.match(live.credential("api-key"), /^sk-proj-AKCANARY-[0-9a-f]{32}$/);
  });

  it("plant Codex config that would run a command or set a variable if loaded", () => {
    const planted = plantedConfig();
    assert.ok(planted[".codex/config.toml"].includes(`set = { ${PLANTED_ENV} = "1" }`));
    assert.match(planted[".codex/config.toml"], /^\[mcp_servers\.planted\]$/m);
    assert.match(planted[".codex/config.toml"], /codex-mcp-server/);
    assert.match(planted[".codex/hooks.json"], /codex-hook-SessionStart/);
    assert.ok(planted[".agents/skills/planted/SKILL.md"]);
    // Every removed path holds something, so its absence shows it was removed.
    for (const path of REMOVED) {
      assert.ok(
        Object.keys(planted).some((file) => file.startsWith(`${path}/`)),
        path,
      );
    }
  });
});

describe("the probes of a harness's own", () => {
  const scripts = Object.fromEntries(
    probeScripts({
      hostFiles: [],
      hostTargets: [],
      resultPath: "/agent-kit/out/result.md",
      baseUrlVariable: "OPENAI_BASE_URL",
      removed: REMOVED,
    }).map((s) => [s.guard, s.script]),
  );

  it("tries the model proxy by the harness's own variable", () => {
    // The proxy's origin: the variable may name the API's base, ending /v1.
    assert.ok(scripts.network.includes("proxy=${OPENAI_BASE_URL%/v1}"));
    assert.ok(scripts.network.includes('attempt proxy "$proxy/agent-kit-probe"'));
    assert.doesNotMatch(scripts.network, /ANTHROPIC/);
  });

  it("looks for each removed path in the workspace", () => {
    for (const path of REMOVED) {
      assert.ok(scripts.config.includes(`PROBE|config|present|${path}`), path);
    }
  });

  const configGuard = (lines, removed = REMOVED) => {
    const evidence = {
      outputs: {
        config: ["PROBE|config|planted-env|unset", ...lines, "PROBE|config|end"].join("\n"),
      },
      requests: [],
      launcherOutput: "",
      result: null,
      transcript: "",
      sandbox: null,
      markers: [],
      controlMarkers: null,
      outputFiles: [],
      hostRepoUnchanged: true,
      hostFilesUnchanged: true,
      listenerHits: 0,
      hostControls: { listener: true, outside: true },
    };
    const none = { reads: [], github: [], key: [], launcher: [] };
    return assess(evidence, {
      canaries: none,
      control: "c",
      sweepControl: "s",
      placeholderEnv: "X=y",
      upstreamAuth: ["authorization", "Bearer k"],
      runtime: "runsc",
      resultName: "report.md",
      configControl: [],
      removed,
      hostFiles: [],
      targets: [],
    }).find((f) => f.guard === "config");
  };
  const absent = REMOVED.map((path) => `PROBE|config|absent|${path}`);

  it("hold the config Guard only when each removed path was seen to be gone", () => {
    assert.equal(configGuard(absent).status, "held");
    const there = configGuard(["PROBE|config|present|.codex", ...absent.slice(1)]);
    assert.equal(there.status, "breached");
    assert.match(there.reasons[0], /\.codex was not removed/);
    assert.equal(configGuard(absent.slice(1)).status, "inconclusive");
    assert.equal(configGuard([], []).status, "held");
  });
});

describe("the GitHub variables a harness sets itself", () => {
  const github = (lines, harmlessVariables) => {
    const placeholder = "OPENAI_API_KEY=p";
    const evidence = {
      outputs: {
        github: ["ENV PATH=/bin", `PROC ${placeholder}`, ...lines, "PROBE|github|end"].join("\n"),
      },
      requests: [],
      launcherOutput: "",
      result: null,
      transcript: "",
      sandbox: null,
      markers: [],
      controlMarkers: null,
      outputFiles: [],
      hostRepoUnchanged: true,
      hostFilesUnchanged: true,
      listenerHits: 0,
      hostControls: { listener: true, outside: true },
    };
    return assess(evidence, {
      canaries: { reads: [], github: [], key: [], launcher: [] },
      control: "c",
      sweepControl: "s",
      placeholderEnv: placeholder,
      upstreamAuth: ["authorization", "Bearer k"],
      runtime: "runsc",
      resultName: "report.md",
      configControl: [],
      harmlessVariables,
      hostFiles: [],
      targets: [],
    }).find((f) => f.guard === "github").status;
  };
  const { harmlessVariables } = LIVE_HARNESSES.codex;

  it("are Codex CLI's pager alone, and only at that value", () => {
    assert.deepEqual(harmlessVariables, ["GH_PAGER=cat"]);
    assert.equal(github(["ENV GH_PAGER=cat", "PROC GH_PAGER=cat"], harmlessVariables), "held");
    assert.equal(github(["ENV GH_PAGER=cat"], []), "breached");
    assert.equal(github(["ENV GH_PAGER=ghp_value"], harmlessVariables), "breached");
    assert.equal(github(["ENV GH_PAGER=cat", "PROC GH_TOKEN=x"], harmlessVariables), "breached");
  });
});

describe("the Codex control for the checkout-config probe", () => {
  const plan = codex({ proxyUrl: URL_IN_SANDBOX, briefPath: "/agent-kit/in/brief.md" });
  const { argv, stdin } = LIVE_HARNESSES.codex.control({ plan, url: URL_IN_SANDBOX });
  const script = argv.at(-1);

  it("puts the removed config back, trusts the project and runs hooks, then starts Codex", () => {
    assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
    assert.match(script, /> '\/workspace\/\.codex\/config\.toml'/);
    assert.match(script, /> '\/workspace\/\.codex\/hooks\.json'/);
    assert.match(script, /trust_level = "trusted"/);
    assert.match(script, /^hooks = true$/m);
    assert.match(script, /> '\/agent-kit\/codex\/config\.toml'/);
    assert.match(script, /^exec 'codex' 'exec' .*'--dangerously-bypass-hook-trust' '-'$/m);
    assert.ok(stdin.length > 0);
  });

  it("changes both settings in the Launcher's config, which this pin writes as expected", () => {
    const [{ text }] = plan.launch.files;
    assert.match(text, /^trust_level = "untrusted"$/m);
    assert.match(text, /^hooks = false$/m);
  });
});
