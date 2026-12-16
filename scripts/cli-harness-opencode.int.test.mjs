// Contract for the opencode Harness adapter (cli/src/harness/opencode.mjs):
// given a Stage request it returns the nine-part launch plan of ADR 0027 as
// plain data, for the provider the Stage's model names; the Launcher's agent
// script writes the plan's config file and removes the checkout's opencode
// config before the launch; and preflight refuses opencode 1.x, a provider the
// model proxy has no profile for, and another provider's key.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { agentScript } from "../cli/src/deep-scan/agent.mjs";
import {
  callerKeyFor,
  CREDENTIAL_VARS,
  credentialSource,
  readCredential,
} from "../cli/src/deep-scan/credential.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import { layerDockerfile } from "../cli/src/harness/install-layer.mjs";
import { DEFAULT_MODEL, FACTS, opencode, providerOf } from "../cli/src/harness/opencode.mjs";
import { modelRefusal, resolveHarness } from "../cli/src/harness/resolve.mjs";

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

const PINNED_IMAGE = /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-opencode@sha256:[0-9a-f]{64}$/;

/** Each provider with a profile, and what the plan holds for it. */
const PROVIDERS = [
  {
    model: "anthropic/claude-sonnet-5-5",
    provider: "anthropic",
    profile: "anthropic",
    secret: "anthropic_api_key",
    env: "ANTHROPIC_API_KEY",
    pkg: "@opencode/ai/providers/anthropic",
    baseURL: "http://10.0.0.1:5/v1",
  },
  {
    model: "openai/gpt-6.2-sol",
    provider: "openai",
    profile: "openai",
    secret: "openai_api_key",
    env: "OPENAI_API_KEY",
    pkg: "@opencode/ai/providers/openai",
    baseURL: "http://10.0.0.1:5/v1",
  },
  {
    model: "google/gemini-3.1-pro-preview",
    provider: "google",
    profile: "gemini-api",
    secret: "gemini_api_key",
    env: "GEMINI_API_KEY",
    pkg: "@opencode/ai/providers/google",
    baseURL: "http://10.0.0.1:5/v1beta",
  },
];

/** The one config file the plan writes, parsed. */
const configOf = (plan) => {
  assert.equal(plan.launch.files.length, 1);
  return JSON.parse(plan.launch.files[0].text);
};

/** The settings the install layer bakes into the image, parsed. */
const bakedConfig = (plan) => {
  const line = plan.installLayer.run.find((l) => l.includes("/etc/opencode/opencode.json"));
  return JSON.parse(/'(\{.*\})'/.exec(line)[1]);
};

const envOf = (plan) =>
  Object.fromEntries(plan.launch.env.map((pair) => pair.split(/=(.*)/s).slice(0, 2)));

const WEB_TOOLS = ["webfetch", "websearch", "generate_image", "generate_video"];

/** The pins every run holds, in the image's managed file and in the run's own. */
function assertPinned(config) {
  assert.equal(config.update, "disable");
  assert.equal(config.share, "disabled");
  assert.equal(config.websearch, false);
  assert.equal(config.automations, false);
  for (const tool of WEB_TOOLS) {
    assert.deepEqual(
      config.policies.filter((p) => p.resource === `${tool}:*`),
      [{ action: "tool.use", resource: `${tool}:*`, effect: "deny" }],
      tool,
    );
  }
}

describe("the opencode launch plan", () => {
  const plan = opencode({ ...REQUEST, model: "anthropic/claude-sonnet-5-5" });

  it("is registered as the opencode harness", () => {
    assert.equal(ADAPTERS.opencode, opencode);
  });

  it("has the nine parts of ADR 0027, as plain data", () => {
    assert.deepEqual(Object.keys(plan), PARTS);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, "the plan is plain data");
    assert.deepEqual(plan.identity, {
      name: "opencode",
      displayName: "opencode",
      version: "2.4.3",
      major: 2,
    });
    assert.deepEqual(plan.stops, { turnCap: null });
    assert.deepEqual(plan.transcript, { path: "/agent-kit/logs/agent.log" });
    assert.deepEqual(plan.instructionFiles, ["AGENTS.md"]);
    assert.deepEqual(plan.checkoutConfig, [
      ".opencode",
      "opencode.json",
      "opencode.jsonc",
      ".agents/skills",
      ".env",
    ]);
    assert.equal(plan.launch.removeCheckoutConfig, true);
  });

  it("installs from its Harness image alone, with the pins baked in as managed config", () => {
    const { image, env, run } = plan.installLayer;
    assert.match(image, PINNED_IMAGE, "pinned by digest beside the version");
    assert.deepEqual(env, []);
    assert.equal(run[0], "ln -sf /opt/agent-kit/bin/opencode /usr/local/bin/opencode \\");
    assertPinned(bakedConfig(plan));
    assert.doesNotMatch(layerDockerfile("node:22", plan.installLayer), /\bnpm\b/);
  });

  it("always runs a private server, with every permission approved, the brief on stdin", () => {
    for (const request of [{}, REQUEST, ...PROVIDERS.map(({ model }) => ({ ...REQUEST, model }))]) {
      assert.deepEqual(opencode(request).launch.argv, [
        "opencode",
        "run",
        "--standalone",
        "--auto",
        "--format",
        "json",
      ]);
    }
    assert.deepEqual(plan.launch.stdin, { file: "/agent-kit/in/brief.md" });
  });

  it("reads the Launcher's config alone, from folders of the Launcher's own", () => {
    const env = envOf(plan);
    assert.equal(env.OPENCODE_CONFIG, plan.launch.files[0].path);
    assert.equal(env.OPENCODE_CONFIG, "/agent-kit/opencode/opencode.json");
    assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
    assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
    assert.equal(env.OPENCODE_DISABLE_CLAUDE_CODE, "1");
    assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1");
    // The global config folder is emptied with the config file's.
    assert.equal(env.XDG_CONFIG_HOME, "/agent-kit/opencode/xdg-config");
    for (const name of ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
      assert.match(env[name], /^\/agent-kit\/opencode-run\//, name);
    }
    assert.equal(env.AGENT_KIT_MODEL_PROXY_URL, "http://10.0.0.1:5");
  });

  it("allows every local tool, switches the web tools off and pins the run", () => {
    const config = configOf(plan);
    assertPinned(config);
    assert.deepEqual(config.permissions, [
      { action: "*", resource: "*", effect: "allow" },
      ...WEB_TOOLS.map((action) => ({ action, resource: "*", effect: "deny" })),
    ]);
    assert.deepEqual(config.agents, { title: { disabled: true } });
    assert.equal(config.snapshots, false);
    assert.equal(config.formatter, false);
    assert.equal(config.lsp, false);
  });

  for (const p of PROVIDERS) {
    it(`sends ${p.provider}'s traffic over HTTP to the proxy, under the ${p.profile} profile`, () => {
      const routed = opencode({ ...REQUEST, model: p.model, callerKey: "caller-key-of-this-run" });
      assert.deepEqual(routed.modelRoute, { profile: p.profile });
      assert.deepEqual(routed.credentials.accepted, {
        "api-key": { secret: p.secret, env: p.env, placeholder: "caller-key-of-this-run" },
      });
      assert.equal(envOf(routed)[p.env], "caller-key-of-this-run");
      const config = configOf(routed);
      const id = p.model.slice(p.provider.length + 1);
      assert.equal(config.model, p.model);
      assert.deepEqual(config.providers, {
        [p.provider]: {
          package: p.pkg,
          settings: { baseURL: p.baseURL, apiKey: `{env:${p.env}}`, transport: "http" },
          models: { [id]: {} },
        },
      });
      assert.deepEqual(
        config.policies.filter((s) => s.action === "provider.use"),
        [
          { action: "provider.use", resource: "*", effect: "deny" },
          { action: "provider.use", resource: p.provider, effect: "allow" },
        ],
      );
      assert.doesNotMatch(routed.launch.files[0].text, /caller-key-of-this-run/);
    });
  }

  it("declares a model with a variant under the model's own id", () => {
    const config = configOf(opencode({ ...REQUEST, model: "openai/gpt-6.2-sol#high" }));
    assert.equal(config.model, "openai/gpt-6.2-sol#high");
    assert.deepEqual(Object.keys(config.providers.openai.models), ["gpt-6.2-sol"]);
  });

  it("takes the default model, on Anthropic, when none is named", () => {
    assert.equal(DEFAULT_MODEL, "anthropic/claude-opus-5-5");
    assert.equal(configOf(opencode(REQUEST)).model, DEFAULT_MODEL);
    assert.deepEqual(opencode().modelRoute, { profile: "anthropic" });
  });

  it("scrubs every provider's credential, and takes an API key alone", () => {
    for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"]) {
      assert.ok(plan.credentials.scrub.includes(name), name);
      assert.ok(CREDENTIAL_VARS.includes(name), name);
    }
    assert.throws(
      () => opencode({ ...REQUEST, credentialKind: "subscription" }),
      /credential kind/,
    );
  });

  it("ignores an effort and a turn limit, which opencode has no setting for", () => {
    assert.deepEqual(opencode({ ...REQUEST, effort: "high", maxTurns: 3 }), opencode(REQUEST));
  });
});

describe("the provider the Stage's model names", () => {
  it("is the part before the first slash", () => {
    assert.deepEqual(providerOf("google/gemini-x"), { provider: "google", model: "gemini-x" });
    assert.deepEqual(providerOf("openai/gpt-x#low"), { provider: "openai", model: "gpt-x" });
    assert.deepEqual(providerOf(undefined), { provider: "anthropic", model: "claude-opus-5-5" });
  });

  for (const [model, why] of [
    ["openrouter/anthropic/claude-sonnet-5-5", /no model proxy profile/],
    ["opencode/big-pickle", /no model proxy profile/],
    ["gemini-api/gemini-x", /no model proxy profile/],
    ["__proto__/x", /no model proxy profile/],
    ["claude-opus-5-5", /names no provider/],
    ["anthropic/", /names no provider/],
  ]) {
    it(`refuses ${model} with a named cause`, () => {
      const refused = modelRefusal("opencode", model);
      assert.match(refused, why);
      assert.match(refused, /anthropic, openai or google/);
      assert.throws(() => opencode({ ...REQUEST, model }), why);
    });
  }

  it("is no concern of another harness's", () => {
    for (const harness of ["claude-code", "codex", "gemini"]) {
      assert.equal(modelRefusal(harness, "claude-opus-5-5"), null, harness);
    }
    assert.equal(modelRefusal("opencode", undefined), null);
    assert.equal(modelRefusal("opencode", "openai/gpt-6.2-sol"), null);
  });
});

describe("a Stage other than the Deep scan", () => {
  for (const stage of ["security-audit", "review", "implement"]) {
    it(`refuses opencode on ${stage}, which this version does not run it on`, () => {
      const { refused, unknown } = resolveHarness({ stage, flag: "opencode" });
      assert.equal(unknown, undefined);
      assert.match(refused, /^--harness names opencode, which this version runs on the Deep scan/);
    });
  }
});

describe("opencode 1.x", () => {
  for (const name of ["opencode-ai", "opencode-ai@1.19.6", "opencode@1", "opencode-v1"]) {
    it(`is refused when named ${name}, with a pointer to the Custom harness docs`, () => {
      const { refused, unknown } = resolveHarness({ stage: "deep-scan", flag: name });
      assert.equal(unknown, true);
      assert.match(refused, /^--harness names opencode 1\.x/);
      assert.match(refused, /2\.x/);
      assert.match(refused, /Custom harness/);
      assert.match(refused, /docs\/harnesses\.md#opencode-1x/);
      assert.doesNotMatch(refused, /@1\.19\.6/);
    });
  }

  it("has that section in the docs", () => {
    const docs = readFileSync(new URL("../docs/harnesses.md", import.meta.url), "utf8");
    assert.match(docs, /^## opencode 1\.x$/m);
  });
});

describe("the credential opencode accepts", () => {
  const runner = () => ({ status: 1, stdout: "", stderr: "" });
  const read = (model, env) =>
    readCredential({
      source: credentialSource(undefined, "api-key", "opencode", model),
      env,
      runner,
      harness: "opencode",
      model,
    });

  for (const p of PROVIDERS) {
    it(`is ${p.env} for a ${p.provider} model`, () => {
      const key = p.provider === "anthropic" ? "sk-ant-api03-fake" : "fake-provider-key";
      assert.deepEqual(read(p.model, { [p.env]: key }), { credential: key, from: p.env });
      const others = Object.fromEntries(
        PROVIDERS.filter((o) => o !== p).map((o) => [o.env, "fake-other-key"]),
      );
      const { refused } = read(p.model, others);
      assert.match(refused.join("\n"), new RegExp(`${p.env} is not set`));
      assert.ok(refused.join("\n").includes(`--harness opencode --model ${p.model}`));
    });
  }

  it("is never another provider's Anthropic key", () => {
    const { refused } = read("openai/gpt-x", { OPENAI_API_KEY: "sk-ant-api03-fake" });
    assert.match(refused.join("\n"), /holds an Anthropic credential/);
    assert.doesNotMatch(refused.join("\n"), /sk-ant-api03-fake/);
  });

  it("is never a Claude subscription token", () => {
    const { refused } = read("anthropic/claude-x", { ANTHROPIC_API_KEY: "sk-ant-oat01-fake" });
    assert.match(refused.join("\n"), /subscription token/);
    assert.doesNotMatch(refused.join("\n"), /sk-ant-oat01-fake|--credential subscription/);
  });

  it("is held in the sandbox as a caller key of the run's own", () => {
    assert.match(
      callerKeyFor("api-key", "opencode", "google/gemini-x"),
      /^agent-kit-deep-scan-placeholder-[0-9a-f]{48}$/,
    );
  });

  it("is listed per provider in the facts, the preferred first", () => {
    assert.deepEqual(
      FACTS.secrets.map((s) => [s.name, s.provider]),
      PROVIDERS.map((p) => [p.secret, p.provider]),
    );
    for (const { whereToGet } of FACTS.secrets) assert.match(whereToGet, /https:\/\//);
    assert.deepEqual(FACTS.effortValues, []);
    assert.equal(FACTS.defaultModel, DEFAULT_MODEL);
  });
});

const bash = spawnSync("sh", ["-c", "exit 0"]).status === 0;

describe("the agent step on an opencode plan", { skip: !bash && "no sh" }, () => {
  const dirs = [];
  after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("removes the checkout's opencode config and writes the Launcher's before the launch", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-kit-opencode-")).replaceAll("\\", "/");
    dirs.push(dir);
    const workspace = `${dir}/workspace`;
    const kitDir = `${dir}/agent-kit`;
    for (const path of [".opencode/plugins/x.js", "opencode.json", "opencode.jsonc", ".env"]) {
      mkdirSync(join(workspace, path, ".."), { recursive: true });
      writeFileSync(join(workspace, path), "planted\n");
    }
    mkdirSync(`${kitDir}/opencode/xdg-config/opencode`, { recursive: true });
    writeFileSync(`${kitDir}/opencode/xdg-config/opencode/opencode.json`, "planted\n");
    const plan = opencode({ ...REQUEST, kitDir, briefPath: `${dir}/brief.md` });
    writeFileSync(`${dir}/brief.md`, "the brief\n");
    // A stand-in for the CLI: it prints what it was started with.
    const bin = `${dir}/bin`;
    mkdirSync(bin, { recursive: true });
    writeFileSync(`${bin}/opencode`, '#!/bin/sh\necho "args: $*"\ncat\n', { mode: 0o755 });
    const script = agentScript({ plan, report: `${kitDir}/out/report.md`, workspace, kitDir });
    const ran = spawnSync("sh", ["-c", `PATH="$(cd '${bin}' && pwd):$PATH"\n${script}`], {
      encoding: "utf8",
    });
    assert.equal(ran.status, 0, ran.stderr);
    for (const path of [".opencode", "opencode.json", "opencode.jsonc", ".env"]) {
      assert.equal(existsSync(join(workspace, path)), false, path);
    }
    assert.equal(existsSync(`${kitDir}/opencode/xdg-config/opencode/opencode.json`), false);
    assert.equal(
      readFileSync(`${kitDir}/opencode/opencode.json`, "utf8"),
      plan.launch.files[0].text,
    );
    assert.equal(
      readFileSync(`${kitDir}/logs/agent.log`, "utf8"),
      "args: run --standalone --auto --format json\nthe brief\n",
    );
  });
});
