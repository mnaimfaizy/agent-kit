// Contract for the Claude Code Harness adapter (cli/src/harness/): given a
// Stage request it returns the nine-part launch plan of ADR 0027 as plain
// data, and starts nothing. What the Launcher does with the plan is held by
// the Deep scan CLI contract tests (scripts/cli-deep-scan-*.test.mjs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { AGENT_TOOLS, agentScript, WEB_TOOLS } from "../cli/src/deep-scan/agent.mjs";
import { claudeCode, FACTS } from "../cli/src/harness/claude-code.mjs";
import { layerDockerfile, pinnedHarnessImage } from "../cli/src/harness/install-layer.mjs";
import { MAX_IN_FLIGHT } from "../cli/src/model-proxy/core.mjs";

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

const TOOLS = "Bash,Read,Write,Edit,Glob,Grep,Agent,TodoWrite";

/** What the sandbox's environment holds beside the credential (#785). */
const ENV = [
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
  // No background task, at most three sub-agents at once, none below the first
  // level, and TodoWrite rather than the Task tools that replaced it.
  "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1",
  "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS=3",
  "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1",
  "CLAUDE_CODE_ENABLE_TASKS=0",
];

const PINNED_IMAGE = /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-claude-code@sha256:[0-9a-f]{64}$/;
const IMAGE = `ghcr.io/o/h@sha256:${"c".repeat(64)}`;

const SETTINGS = {
  env: {
    ANTHROPIC_BASE_URL: "http://10.0.0.1:5",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  },
  permissions: {
    allow: ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "Agent", "TodoWrite"],
    deny: ["WebFetch", "WebSearch"],
  },
  // Commit and pull request attribution off: no `Co-Authored-By:` trailer in an agent commit.
  attribution: { commit: "", pr: "" },
};

/** What every plan holds, whatever the credential kind. */
function assertCommonParts(plan) {
  assert.deepEqual(Object.keys(plan), PARTS, "the nine parts: no output parser, no Guard table");
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, "the plan is plain data");
  assert.deepEqual(plan.identity, {
    name: "claude-code",
    displayName: "Claude Code",
    version: "2.1.328",
    major: 2,
  });
  const { image, ...layer } = plan.installLayer;
  assert.match(image, PINNED_IMAGE, "the Harness image, pinned by digest beside the version");
  assert.deepEqual(layer, {
    env: ["DISABLE_AUTOUPDATER=1"],
    run: [
      "ln -sf /opt/agent-kit/bin/claude /usr/local/bin/claude \\",
      "  && mkdir -p /etc/claude-code \\",
      `  && printf '%s\\n' '{"env":{"DISABLE_AUTOUPDATER":"1"}}' > /etc/claude-code/managed-settings.json`,
    ],
  });
  assert.deepEqual(plan.modelRoute, { profile: "anthropic" });
  assert.deepEqual(plan.credentials, {
    accepted: {
      "api-key": {
        secret: "anthropic_api_key",
        env: "ANTHROPIC_API_KEY",
        placeholder: "agent-kit-deep-scan-placeholder",
      },
      subscription: {
        secret: "claude_code_oauth_token",
        env: "CLAUDE_CODE_OAUTH_TOKEN",
        placeholder: "sk-ant-oat01-agent-kit-deep-scan-placeholder",
      },
    },
    scrub: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  });
  assert.deepEqual(plan.checkoutConfig, [
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".mcp.json",
    ".agents/skills",
  ]);
  assert.deepEqual(plan.instructionFiles, [
    "CLAUDE.md",
    "CLAUDE.local.md",
    ".claude/rules",
    ".claude/skills",
    ".claude/agents",
    ".claude/commands",
  ]);
  assert.deepEqual(plan.stops, { turnCap: { stderrPattern: "^Error: Reached max turns" } });
  assert.deepEqual(plan.transcript, { path: "/agent-kit/logs/agent.log" });
}

/** argv with the --settings value parsed, so it compares as data. */
function parsed(argv) {
  const i = argv.indexOf("--settings") + 1;
  return argv.map((a, at) => (at === i ? JSON.parse(a) : a));
}

describe("the Claude Code launch plan with an API key", () => {
  const plan = claudeCode({ ...REQUEST, credentialKind: "api-key" });

  it("has the nine parts of ADR 0027, as plain data", () => {
    assertCommonParts(plan);
  });

  it("launches with --bare, the brief on stdin and a placeholder key", () => {
    assert.deepEqual(
      { ...plan.launch, argv: parsed(plan.launch.argv) },
      {
        argv: [
          "claude",
          "--bare",
          "--print",
          "--settings",
          SETTINGS,
          "--setting-sources",
          "user",
          "--tools",
          TOOLS,
          "--allowedTools",
          TOOLS,
          "--disallowedTools",
          "WebFetch,WebSearch",
          "--permission-mode",
          "dontAsk",
          "--add-dir",
          "/agent-kit",
          "--no-session-persistence",
          "--max-turns",
          "200",
          "--model",
          "claude-opus-5-5",
        ],
        stdin: { file: "/agent-kit/in/brief.md" },
        files: [],
        env: ["ANTHROPIC_API_KEY=agent-kit-deep-scan-placeholder", ...ENV],
      },
    );
  });

  it("is the default credential kind", () => {
    assert.deepEqual(claudeCode(REQUEST), plan);
  });

  it("runs on the default model when none is asked for, as the model proxy holds the run to it", () => {
    assert.deepEqual(plan.launch.argv.slice(-2), ["--model", FACTS.defaultModel]);
  });

  it("passes the model and effort through verbatim", () => {
    const { argv } = claudeCode({ ...REQUEST, model: "claude-x[1m]", effort: "high" }).launch;
    assert.deepEqual(argv.slice(-4), ["--model", "claude-x[1m]", "--effort", "high"]);
  });
});

describe("the Claude Code launch plan with a subscription token", () => {
  const plan = claudeCode({ ...REQUEST, credentialKind: "subscription" });

  it("has the nine parts of ADR 0027, as plain data", () => {
    assertCommonParts(plan);
  });

  it("runs without --bare, with hooks off, no repository MCP server and a placeholder token", () => {
    assert.deepEqual(
      { ...plan.launch, argv: parsed(plan.launch.argv) },
      {
        argv: [
          "claude",
          "--print",
          "--settings",
          { ...SETTINGS, disableAllHooks: true },
          "--setting-sources",
          "user",
          "--strict-mcp-config",
          "--tools",
          TOOLS,
          "--allowedTools",
          TOOLS,
          "--disallowedTools",
          "WebFetch,WebSearch",
          "--permission-mode",
          "dontAsk",
          "--add-dir",
          "/agent-kit",
          "--no-session-persistence",
          "--max-turns",
          "200",
          "--model",
          "claude-opus-5-5",
        ],
        stdin: { file: "/agent-kit/in/brief.md" },
        files: [],
        env: ["CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-agent-kit-deep-scan-placeholder", ...ENV],
      },
    );
  });
});

describe("the sub-agent cap", () => {
  it("leaves the agent a request of its own among the model proxy's in flight", () => {
    const cap = claudeCode(REQUEST)
      .launch.env.find((v) => v.startsWith("CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS="))
      .split("=")[1];
    assert.ok(Number(cap) >= 1 && Number(cap) < MAX_IN_FLIGHT, `${cap} of ${MAX_IN_FLIGHT}`);
  });
});

describe("the run's caller key in the plan", () => {
  const KEYS = [
    ["api-key", "ANTHROPIC_API_KEY", "subscription"],
    ["subscription", "CLAUDE_CODE_OAUTH_TOKEN", "api-key"],
  ];
  for (const [credentialKind, variable, other] of KEYS) {
    it(`is the ${credentialKind} credential the sandbox holds, in place of the placeholder`, () => {
      const callerKey = `run-key-for-${credentialKind}-0123456789abcdef`;
      const plan = claudeCode({ ...REQUEST, credentialKind, callerKey });
      const fixed = claudeCode({ ...REQUEST, credentialKind });
      assert.equal(plan.credentials.accepted[credentialKind].placeholder, callerKey);
      assert.deepEqual(plan.credentials.accepted[other], fixed.credentials.accepted[other]);
      assert.deepEqual(plan.launch.env, [`${variable}=${callerKey}`, ...ENV]);
      assert.deepEqual(plan.launch.argv, fixed.launch.argv, "never on the command line");
      assert.deepEqual(claudeCode({ ...REQUEST, credentialKind }), fixed, "one run's key only");
    });
  }
});

describe("docs/harnesses.md's copy of the tool list", () => {
  const doc = readFileSync(new URL("../docs/harnesses.md", import.meta.url), "utf8");
  const section = doc.split("\n## Claude Code")[1].split("\n## ")[0];
  const named = (text) => [...text.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]).sort();

  it("lists the tools the adapter asks for, no more and no fewer", () => {
    const [, listed] = /\(`claude_code_oauth_token`\)\. ([^.]*)\./.exec(section) ?? [];
    assert.deepEqual(named(listed ?? ""), [...AGENT_TOOLS].sort());
  });

  it("names both web tools as off", () => {
    for (const tool of WEB_TOOLS) assert.ok(section.includes(`\`${tool}\``), tool);
  });
});

describe("the Claude Code adapter starts nothing", () => {
  it("imports no module, so it can reach no process, file or network", () => {
    const source = readFileSync(
      new URL("../cli/src/harness/claude-code.mjs", import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(source, /^\s*import\s|\bimport\(|\bprocess\.|\bfetch\(/m);
  });

  it("returns a fresh plan each time, so a caller's change stays its own", () => {
    claudeCode(REQUEST).credentials.scrub.push("OTHER");
    assert.equal(claudeCode(REQUEST).credentials.scrub.includes("OTHER"), false);
  });

  it("refuses a change to the tool lists it exports, which every plan reads", () => {
    assert.throws(() => AGENT_TOOLS.push("WebFetch"), TypeError);
    assert.throws(() => WEB_TOOLS.pop(), TypeError);
  });

  it("keeps its transcript in the logs folder of the request's kit folder", () => {
    const plan = claudeCode({ ...REQUEST, kitDir: "/other-kit" });
    assert.deepEqual(plan.transcript, { path: "/other-kit/logs/agent.log" });
  });
});

describe("the Launcher runs the plan it is handed", () => {
  const given = {
    ...claudeCode(REQUEST),
    identity: { name: "other", displayName: "Other CLI", version: "9.9.9", major: 9 },
    installLayer: { image: IMAGE, env: ["OTHER=1"], run: ["install other"] },
    launch: { argv: ["other", "do it"], stdin: { file: "/in/task.md" }, files: [], env: [] },
    stops: { turnCap: { stderrPattern: "^out of turns" } },
    transcript: { path: "/agent-kit/logs/other.jsonl" },
  };
  const script = (plan) =>
    agentScript({ plan, report: "/agent-kit/out/report.md", workspace: "/workspace" });

  it("copies /opt/agent-kit from the plan's Harness image onto the base image", () => {
    const lines = layerDockerfile("node:22", given.installLayer).split("\n");
    assert.equal(lines[0], "FROM node:22");
    assert.match(lines[1], /^RUN .*getconf GNU_LIBC_VERSION.*ld-musl-/, "the musl check first");
    assert.deepEqual(lines.slice(2), [
      `COPY --from=${IMAGE} /opt/agent-kit /opt/agent-kit`,
      // The pinned CLI first: one already in the image never runs in its place.
      'ENV PATH="/opt/agent-kit/bin:${PATH}"',
      "ENV OTHER=1",
      "RUN install other",
      "",
    ]);
    assert.doesNotMatch(layerDockerfile("node:22", claudeCode().installLayer), /\bnpm\b/);
  });

  for (const [what, image] of [
    ["a tag without a digest", "ghcr.io/mnaimfaizy/agent-kit-sandbox-claude-code:latest"],
    ["no tag and no digest", "ghcr.io/o/h"],
    ["a short digest", "ghcr.io/o/h@sha256:abc"],
    ["a second line", `${IMAGE}\nRUN evil`],
    ["nothing", undefined],
  ]) {
    it(`refuses a Harness image named by ${what}`, () => {
      const installLayer = { ...given.installLayer, image };
      assert.throws(() => pinnedHarnessImage(installLayer), /pinned by digest/);
      assert.throws(() => layerDockerfile("node:22", installLayer), /pinned by digest/);
    });
  }

  it("runs the plan's command on its stdin file, into its transcript, with its turn marker", () => {
    const text = script(given);
    assert.ok(
      text.includes("{ other 'do it' < /in/task.md 2>&1 > /agent-kit/logs/other.jsonl || "),
      text,
    );
    assert.ok(
      text.includes(
        "if grep -q '^out of turns' /agent-kit/logs/agent.err; then echo 'agent-kit-deep-scan: Other CLI reached its turn limit'; fi",
      ),
      text,
    );
    assert.doesNotMatch(text, /claude/i);
  });

  it("makes the folder of a transcript that is outside its own logs folder", () => {
    const text = script({ ...given, transcript: { path: "/agent-kit/stream/raw.jsonl" } });
    assert.match(text, /^mkdir -p \/agent-kit\/out \/agent-kit\/logs \/agent-kit\/stream$/m);
  });

  it("refuses a config file outside the Launcher's own folder", () => {
    const launch = { ...given.launch, files: [{ path: "/etc/other.json", text: "{}" }] };
    assert.throws(() => script({ ...given, launch }), /config file/);
  });

  it("removes nothing from the workspace unless the plan's launch says so", () => {
    assert.doesNotMatch(script(given), /\brm -rf\b/);
  });

  it("looks for no turn marker where the plan reports no turn cap", () => {
    assert.doesNotMatch(script({ ...given, stops: { turnCap: null } }), /grep|turn limit/);
  });
});
