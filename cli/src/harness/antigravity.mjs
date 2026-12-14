// Antigravity CLI (`agy`): one pinned version in the kit image; nothing is
// installed at run time. Headless, brief on stdin (no `-p`). `--gemini_dir` is
// emptied first so the sandbox home is unread, and `modelProvider: "gemini"`
// uses `GEMINI_API_KEY` with no sign-in. No setting turns web search off, so
// the agent lists local tools only. `agy` loads `.agents/`, `.agent/`,
// `_agents/` and `_agent/` with no trust prompt, so the Launcher removes them.
// A Google sign-in is refused: those calls hit a fixed host the proxy cannot front.

/** The Antigravity CLI version every sandbox runs, pinned. */
const VERSION = "1.5.20";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record antigravity`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-antigravity";
const IMAGE_DIGEST = "sha256:db9e91a505fb28977a0d1a13af747060eba9facdf16385c0461a5a08726c06be"; // inputs-7f6aaef296738b4eb2ed3d0e2588a7b3

/**
 * Effort values are what `--effort` takes on the pinned CLI (a model may
 * refuse one). `defaultModel` is that pin's own default.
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
