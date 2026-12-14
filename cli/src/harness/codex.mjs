// Codex reads one config, the Launcher's, from a `CODEX_HOME` outside the
// workspace. WebSockets are off so every model request is one the `openai`
// profile judges. `project_doc_max_bytes = 0` loads no `AGENTS.md`: the brief
// hands the agent everything. `--strict-config` fails a pin that does not
// know one of these settings. The agent holds only the run's caller key.

/** The Codex CLI version every sandbox runs, pinned. */
const VERSION = "0.172.0";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record codex`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-codex";
const IMAGE_DIGEST = "sha256:987c3c106226b35afdce2c9ce983253718623c56843c7b362196516ac966a2e3"; // inputs-070b8818f9d8f4a50bd20b9db465686c

/** The system config line that keeps the update check off on any image. */
const UPDATE_CHECK_OFF = "check_for_update_on_startup = false";

/**
 * Effort values are the reasoning efforts the pinned default model takes
 * (`codex debug models --bundled`). `defaultModel` is that pin's own default.
 */
export const FACTS = Object.freeze({
  displayName: "Codex CLI",
  secrets: Object.freeze([
    {
      name: "openai_api_key",
      whereToGet:
        "Create an API key in the OpenAI platform, in a project with its own budget: https://platform.openai.com/api-keys.",
    },
  ]),
  effortValues: Object.freeze(["low", "medium", "high", "xhigh", "max", "ultra"]),
  defaultModel: "gpt-6.2-sol",
});

/** The name of the kit's model provider in Codex's config. */
const PROVIDER = "agent-kit";

/**
 * Every Codex feature switched off: what reaches outside the sandbox, what
 * runs a config's own commands, and what the model proxy would refuse (a
 * compressed request, a connection retried without end).
 */
export const FEATURES_OFF = Object.freeze([
  "apps",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "computer_use",
  "daemon_auto_start",
  "enable_request_compression",
  "hooks",
  "image_generation",
  "in_app_browser",
  "plugin_sharing",
  "plugins",
  "remote_plugin",
  "shell_snapshot",
  "skill_mcp_dependency_install",
  "tool_suggest",
  "unbounded_connection_retries",
  "workspace_dependencies",
]);

/**
 * The credential Codex CLI accepts: the kit secret, the variable it reads in
 * the sandbox, and the placeholder it holds there, which the model proxy swaps.
 */
const CREDENTIALS = {
  "api-key": {
    secret: "openai_api_key",
    env: "OPENAI_API_KEY",
    placeholder: "sk-agent-kit-deep-scan-placeholder",
  },
};

/** The Launcher's config file, as TOML. Without a proxy address, no base URL. */
function configToml({ proxyUrl, workspace }) {
  // A TOML basic string takes JSON's escapes.
  const quoted = (s) => JSON.stringify(s);
  return [
    "# Written by the agent-kit Launcher for this run.",
    `model_provider = ${quoted(PROVIDER)}`,
    'approval_policy = "never"',
    'sandbox_mode = "danger-full-access"',
    'web_search = "disabled"',
    UPDATE_CHECK_OFF,
    "project_doc_max_bytes = 0",
    "",
    "[analytics]",
    "enabled = false",
    "",
    "[feedback]",
    "enabled = false",
    "",
    "[history]",
    'persistence = "none"',
    "",
    `[projects.${quoted(workspace)}]`,
    'trust_level = "untrusted"',
    "",
    "[features]",
    ...FEATURES_OFF.map((feature) => `${feature} = false`),
    "",
    `[model_providers.${PROVIDER}]`,
    `name = ${quoted(PROVIDER)}`,
    ...(proxyUrl !== undefined ? [`base_url = ${quoted(`${proxyUrl}/v1`)}`] : []),
    'env_key = "OPENAI_API_KEY"',
    'wire_api = "responses"',
    "supports_websockets = false",
    "",
    `[model_providers.${PROVIDER}.capabilities]`,
    'remote_compaction = "unsupported"',
    "external_web_access = false",
    "",
  ].join("\n");
}

/**
 * The launch plan for `request`.
 * @param {object} [request]  a Stage request, as the Claude Code adapter
 *   describes it, with `workspace`, the repository's folder in the sandbox.
 *   `maxTurns` is ignored: Codex CLI has no turn limit. The only
 *   `credentialKind` is `api-key`.
 * @returns the nine-part launch plan, in the same shape as Claude Code's.
 */
export function codex({
  model,
  effort,
  credentialKind = "api-key",
  proxyUrl,
  briefPath,
  kitDir = "/agent-kit",
  workspace = "/workspace",
  callerKey,
} = {}) {
  if (!Object.hasOwn(CREDENTIALS, credentialKind)) {
    throw new Error(`Codex CLI has no credential kind ${JSON.stringify(credentialKind)}`);
  }
  const accepted = structuredClone(CREDENTIALS);
  const credential = accepted[credentialKind];
  if (callerKey !== undefined) credential.placeholder = callerKey;
  const home = `${kitDir}/codex`;
  return {
    identity: { name: "codex", displayName: "Codex CLI", version: VERSION, major: 0 },
    installLayer: {
      image: `${IMAGE}@${IMAGE_DIGEST}`,
      env: [],
      run: [
        "ln -sf /opt/agent-kit/bin/codex /usr/local/bin/codex \\",
        "  && mkdir -p /etc/codex \\",
        `  && printf '%s\\n' '${UPDATE_CHECK_OFF}' > /etc/codex/config.toml`,
      ],
    },
    modelRoute: { profile: "openai" },
    credentials: {
      accepted,
      scrub: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
    },
    launch: {
      argv: [
        "codex",
        "exec",
        // Its events go to stdout, the transcript, and not to its error output.
        "--json",
        "--strict-config",
        "--skip-git-repo-check",
        "--ephemeral",
        "--ignore-rules",
        "--dangerously-bypass-approvals-and-sandbox",
        ...(model !== undefined ? ["--model", model] : []),
        ...(effort !== undefined ? ["--config", `model_reasoning_effort="${effort}"`] : []),
        // The prompt is read from stdin.
        "-",
      ],
      stdin: briefPath !== undefined ? { file: briefPath } : null,
      files: [{ path: `${home}/config.toml`, text: configToml({ proxyUrl, workspace }) }],
      env: [
        `${credential.env}=${credential.placeholder}`,
        `CODEX_HOME=${home}`,
        // Codex takes its base URL from the config; the shell is told it too,
        // as OpenAI's own clients read it: the API's base, `/v1` included.
        ...(proxyUrl !== undefined ? [`OPENAI_BASE_URL=${proxyUrl}/v1`] : []),
      ],
      // The Launcher removes `checkoutConfig` from the copy before the launch.
      removeCheckoutConfig: true,
    },
    checkoutConfig: [".codex", ".agents/plugins", ".agents/skills"],
    instructionFiles: ["AGENTS.md", "AGENTS.override.md"],
    stops: { turnCap: null },
    transcript: { path: `${kitDir}/logs/agent.log` },
  };
}
