// Gemini CLI approves tools only in a trusted folder, which would load the
// checkout's `.gemini/`, so the Launcher removes it. Pins are written twice:
// as system settings, read only when root owns the file, which outrank a
// project's, and as the run's settings under the Launcher's `GEMINI_CLI_HOME`.
// The model proxy is plain HTTP: the CLI documents HTTPS except for loopback
// and does not enforce that at this pin. The live suite names that cause if a
// bump enforces HTTPS. `GEMINI.md` loads in a trusted folder and no setting
// turns that off.

/** The Gemini CLI version every sandbox runs, pinned. */
const VERSION = "0.71.1";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record gemini`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-gemini";
const IMAGE_DIGEST = "sha256:7fb81b5c43de8b620508936a2e77de209aa590c888a5bd0fd4c4a7133e674945"; // inputs-d7c637b35a9dafe844c8fb3316b5589d

/**
 * The pinned CLI has no effort setting. `defaultModel` is that pin's own
 * `auto`, which picks a model per task.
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
