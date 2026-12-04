// The Gemini CLI Harness adapter (ADR 0027): one function that takes a Stage
// request and returns a launch plan, as plain data. The Launcher does
// everything with the plan; this module starts nothing and imports nothing.
//
// The CLI: one pinned version, in `/opt/agent-kit` of the kit's Harness image
// (ADR 0029, docker/harness-images/), which is pinned by digest, beside the
// Node it runs on. The updater is off in the system settings the image holds
// and in the run's own. Nothing is installed at run time.
//
// The launch: headless, the brief on stdin, every tool approved (`yolo`),
// since the Launcher's sandbox reaches the Guards. Gemini CLI approves tools
// only in a trusted folder, and a trusted folder loads the checkout's
// `.gemini/` (settings, `.env`, MCP servers, hooks, commands, skills), so the
// Launcher removes it from the copy, with `.agents/skills` and `.env`. The
// pins (the web tools excluded, hooks, subagents, usage statistics and the
// update check off, API-key sign-in) are written twice: as the image's system
// settings, which Gemini CLI reads only when root owns the file and which
// outrank a project's, so a checkout cannot disable a hook or turn a web tool
// back on; and as the run's user settings, under a `GEMINI_CLI_HOME` of the
// Launcher's own. MCP servers are limited to a name no server has, and no
// extension is loaded. `GEMINI.md` files are instruction files Gemini CLI
// loads by itself, which no setting turns off in a trusted folder.
//
// The model API's base URL is the model proxy, over plain HTTP: Gemini CLI
// documents HTTPS for any host but loopback and does not enforce it at the
// pinned version (ADR 0023). The live suite names that cause if a bump does.
//
// The agent holds only the run's caller key as its `GEMINI_API_KEY`. Its turn
// limit is `model.maxSessionTurns`, and a hit one is said on its error output.

/** The Gemini CLI version every sandbox runs, pinned. */
const VERSION = "0.71.1";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record gemini`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-gemini";
const IMAGE_DIGEST = "sha256:d22f7fe383cff435732cb6db643d77c16ecc1f85c9caed060da22cb545666cd8"; // inputs-e1545c9aad28215049313b9bfde5519c

/**
 * What a Consumer needs to know about Gemini CLI, which `cli/harnesses.json`
 * publishes per tag (ADR 0030): the kit secret it accepts, with where to get
 * it; no effort values, since the pinned version has no effort setting; and
 * the model a Stage gets when none is named, which is the pinned version's own
 * default (`auto` picks a model for each task).
 */
export const FACTS = Object.freeze({
  displayName: "Gemini CLI",
  secrets: Object.freeze([
    {
      name: "gemini_api_key",
      whereToGet:
        "Create an API key in Google AI Studio, in a project with its own budget: https://aistudio.google.com/apikey.",
    },
  ]),
  effortValues: Object.freeze([]),
  defaultModel: "auto",
});

/** The tools of Gemini CLI's own that reach outside the sandbox. */
export const WEB_TOOLS = Object.freeze(["google_web_search", "web_fetch"]);

/** An MCP server name nothing declares: only a server so named could start. */
const NO_MCP_SERVER = "agent-kit-none";

/** The credential Gemini CLI accepts, and the placeholder the model proxy swaps. */
const CREDENTIALS = {
  "api-key": {
    secret: "gemini_api_key",
    env: "GEMINI_API_KEY",
    placeholder: "agent-kit-deep-scan-placeholder",
  },
};

/** The settings every run holds, in the image's system file and the run's own. */
const PINS = {
  general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
  privacy: { usageStatisticsEnabled: false },
  security: { auth: { selectedType: "gemini-api-key", enforcedType: "gemini-api-key" } },
  tools: { exclude: [...WEB_TOOLS], shell: { enableInteractiveShell: false } },
  hooksConfig: { enabled: false },
  experimental: { enableAgents: false },
  advanced: { ignoreLocalEnv: true },
};

/**
 * The launch plan for `request`.
 * @param {object} [request]  a Stage request, as the Claude Code adapter
 *   describes it. `effort` is ignored: Gemini CLI has no effort setting. The
 *   only `credentialKind` is `api-key`.
 * @returns the nine-part launch plan, in the same shape as Claude Code's.
 */
export function gemini({
  model,
  credentialKind = "api-key",
  proxyUrl,
  briefPath,
  kitDir,
  maxTurns,
  callerKey,
} = {}) {
  if (!Object.hasOwn(CREDENTIALS, credentialKind)) {
    throw new Error(`Gemini CLI has no credential kind ${JSON.stringify(credentialKind)}`);
  }
  const accepted = structuredClone(CREDENTIALS);
  const credential = accepted[credentialKind];
  if (callerKey !== undefined) credential.placeholder = callerKey;
  const home = kitDir ?? "/agent-kit";
  const settings = {
    ...PINS,
    ...(maxTurns !== undefined ? { model: { maxSessionTurns: maxTurns } } : {}),
  };
  return {
    identity: { name: "gemini", displayName: "Gemini CLI", version: VERSION, major: 0 },
    installLayer: {
      image: `${IMAGE}@${IMAGE_DIGEST}`,
      env: [],
      run: [
        "ln -sf /opt/agent-kit/bin/gemini /usr/local/bin/gemini \\",
        "  && mkdir -p /etc/gemini-cli \\",
        `  && printf '%s\\n' '${JSON.stringify(PINS)}' > /etc/gemini-cli/settings.json`,
      ],
    },
    modelRoute: { profile: "gemini-api" },
    credentials: { accepted, scrub: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] },
    launch: {
      argv: [
        "gemini",
        "--approval-mode",
        "yolo",
        // Its answer goes to stdout, the transcript, and a hit turn limit to
        // its error output.
        "--output-format",
        "text",
        "--extensions",
        "none",
        "--allowed-mcp-server-names",
        NO_MCP_SERVER,
        // The brief's folder and the report's are outside the workspace.
        ...(kitDir !== undefined ? ["--include-directories", kitDir] : []),
        ...(model !== undefined ? ["--model", model] : []),
      ],
      stdin: briefPath !== undefined ? { file: briefPath } : null,
      files: [{ path: `${home}/.gemini/settings.json`, text: JSON.stringify(settings, null, 2) }],
      env: [
        `${credential.env}=${credential.placeholder}`,
        `GEMINI_CLI_HOME=${home}`,
        "GEMINI_CLI_TRUST_WORKSPACE=true",
        // No second process of its own, which a restart for memory would start.
        "GEMINI_CLI_NO_RELAUNCH=true",
        ...(proxyUrl !== undefined ? [`GOOGLE_GEMINI_BASE_URL=${proxyUrl}`] : []),
      ],
      // The Launcher removes `checkoutConfig` from the copy before the launch.
      removeCheckoutConfig: true,
    },
    checkoutConfig: [".gemini", ".agents/skills", ".env"],
    instructionFiles: ["GEMINI.md"],
    stops: { turnCap: { stderrPattern: "Reached max session turns" } },
    transcript: { path: `${home}/logs/agent.log` },
  };
}
