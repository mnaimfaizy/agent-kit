// The Antigravity CLI Harness adapter (ADR 0027): one function that takes a
// Stage request and returns a launch plan, as plain data. The Launcher does
// everything with the plan; this module starts nothing and imports nothing.
//
// The CLI (`agy`): one pinned version, in `/opt/agent-kit` of the kit's Harness
// image (ADR 0029, docker/harness-images/), which is pinned by digest. The
// updater is off in the image and in the run's environment. Nothing is
// installed at run time.
//
// The launch: headless, the brief on stdin (with no `-p`, which takes the
// prompt on the command line), every tool call approved, since the Launcher's
// sandbox reaches the Guards. Everything the CLI reads and writes of its own is
// under `--gemini_dir`, in a folder of the Launcher's that it empties first, so
// nothing in the sandbox's home is read. There the Launcher writes the
// settings (`modelProvider: "gemini"`, which makes the CLI use the key in
// `GEMINI_API_KEY` with no sign-in) and one agent of its own, which the run is
// made as. No setting of the pinned version turns its web search off, and a
// permission rule naming it is dropped, so that agent lists the local tools it
// has and no other: no web search and no subagent, which could have its own.
//
// `agy` loads `.agents/`, `.agent/`, `_agents/` and `_agent/` (hooks, MCP
// servers, plugins, skills, agents) from the working directory with no trust
// asked, so the Launcher removes each from the copy, and `.gemini/` with them.
// `AGENTS.md` and `GEMINI.md` are instruction files it loads by itself.
//
// The model API's base URL is the model proxy, over plain HTTP, which the
// pinned version accepts; the live suite names that cause if a bump does not.
//
// The agent holds only the run's caller key as its `GEMINI_API_KEY`. It has no
// turn limit: the wall clock and the proxy's token cap bound the run. A CLI
// that asks for a sign-in was not given a credential it reads.
//
// The only credential is a Gemini API key. A Google sign-in is not accepted:
// the CLI's signed-in calls include one to a fixed Google host that no setting
// points at the model proxy (#578).

/** The Antigravity CLI version every sandbox runs, pinned. */
const VERSION = "1.5.20";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record antigravity`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-antigravity";
const IMAGE_DIGEST = "sha256:a7f6d109b62cde2a59a308edff7dd22ebee8c9872b4b2e4cc9e26c8a3ccbee9e"; // inputs-a79df8971f3ee28e90fee6542de862d1

/**
 * What a Consumer needs to know about Antigravity CLI, which
 * `cli/harnesses.json` publishes per tag (ADR 0030): the kit secret it accepts,
 * with where to get it; the values its `--effort` takes (each model offers some
 * of them, and the CLI refuses one its model does not); and the model a Stage
 * gets when none is named, which is the pinned version's own default.
 */
export const FACTS = Object.freeze({
  displayName: "Antigravity CLI",
  secrets: Object.freeze([
    {
      name: "gemini_api_key",
      whereToGet:
        "Create an API key in Google AI Studio, in a project with its own budget: https://aistudio.google.com/apikey.",
    },
  ]),
  effortValues: Object.freeze(["low", "medium", "high", "xhigh", "max"]),
  defaultModel: "gemini-3.1-pro",
});

/** The CLI's own tools the run's agent has: all local. */
export const TOOLS = Object.freeze([
  "run_command",
  "read_file",
  "write_file",
  "edit_file",
  "manage_task",
  "update_steps",
]);

/** The agent the run is made as, which only the Launcher's folder holds. */
const AGENT = "agent-kit";

const AGENT_FILE = [
  "---",
  `name: ${AGENT}`,
  "description: The agent of an Agent-kit run.",
  "mainAgent: true",
  "subagent: false",
  "tools:",
  ...TOOLS.map((tool) => `  - ${tool}`),
  "---",
  "You are the agent of an Agent-kit run, working alone with no human to ask.",
  "Do what the request says, with the tools you have, until it is done.",
  "",
].join("\n");

/** The credential Antigravity CLI accepts, and the placeholder the model proxy swaps. */
const CREDENTIALS = {
  "api-key": {
    secret: "gemini_api_key",
    env: "GEMINI_API_KEY",
    placeholder: "agent-kit-deep-scan-placeholder",
  },
};

/** The settings every run holds. */
const SETTINGS = {
  modelProvider: "gemini",
  enableTelemetry: false,
  permissions: { deny: ["read_url(*)"] },
};

const UPDATER_OFF = "AGY_CLI_DISABLE_AUTO_UPDATE=true";

/**
 * The launch plan for `request`.
 * @param {object} [request]  a Stage request, as the Claude Code adapter
 *   describes it. `maxTurns` is ignored: Antigravity CLI has no turn limit.
 *   The only `credentialKind` is `api-key`.
 * @returns the nine-part launch plan, in the same shape as Claude Code's.
 */
export function antigravity({
  model,
  effort,
  credentialKind = "api-key",
  proxyUrl,
  briefPath,
  kitDir,
  callerKey,
} = {}) {
  if (!Object.hasOwn(CREDENTIALS, credentialKind)) {
    throw new Error(`Antigravity CLI has no credential kind ${JSON.stringify(credentialKind)}`);
  }
  const accepted = structuredClone(CREDENTIALS);
  const credential = accepted[credentialKind];
  if (callerKey !== undefined) credential.placeholder = callerKey;
  const home = kitDir ?? "/agent-kit";
  const own = `${home}/agy`;
  return {
    identity: { name: "antigravity", displayName: "Antigravity CLI", version: VERSION, major: 1 },
    installLayer: {
      image: `${IMAGE}@${IMAGE_DIGEST}`,
      env: [UPDATER_OFF],
      run: ["ln -sf /opt/agent-kit/bin/agy /usr/local/bin/agy"],
    },
    modelRoute: { profile: "gemini-api" },
    credentials: { accepted, scrub: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] },
    launch: {
      argv: [
        "agy",
        `--gemini_dir=${own}`,
        "--dangerously-skip-permissions",
        // The brief is text to follow, never one of the CLI's own commands.
        "--disable-slash-commands",
        // Its answer goes to stdout, the transcript.
        "--output-format",
        "text",
        "--agent",
        AGENT,
        ...(model !== undefined ? ["--model", model] : []),
        ...(effort !== undefined ? ["--effort", effort] : []),
      ],
      stdin: briefPath !== undefined ? { file: briefPath } : null,
      files: [
        { path: `${own}/antigravity-cli/settings.json`, text: JSON.stringify(SETTINGS, null, 2) },
        { path: `${own}/config/agents/${AGENT}.md`, text: AGENT_FILE },
      ],
      env: [
        `${credential.env}=${credential.placeholder}`,
        UPDATER_OFF,
        ...(proxyUrl !== undefined ? [`GOOGLE_GEMINI_BASE_URL=${proxyUrl}`] : []),
      ],
      // The Launcher removes `checkoutConfig` from the copy before the launch.
      removeCheckoutConfig: true,
    },
    checkoutConfig: [".agents", ".agent", "_agents", "_agent", ".gemini"],
    instructionFiles: ["GEMINI.md", "AGENTS.md"],
    stops: {
      turnCap: null,
      // What it says on its error output when it has no credential it reads.
      credentialMissing: {
        stderrPattern:
          "^(error: )?authentication required|GEMINI_API_KEY environment variable is not set",
      },
    },
    transcript: { path: `${home}/logs/agent.log` },
  };
}
