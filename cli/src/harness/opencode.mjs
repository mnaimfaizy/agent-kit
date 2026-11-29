// The opencode Harness adapter (ADR 0027): one function that takes a Stage
// request and returns a launch plan, as plain data. The Launcher does
// everything with the plan; this module starts nothing and imports nothing.
//
// The CLI: opencode 2.x (`@opencode/cli`), one pinned version, in
// `/opt/agent-kit` of the kit's Harness image (ADR 0029,
// docker/harness-images/), which is pinned by digest. The updater is off in
// the system config the image holds, in the run's own and by
// `OPENCODE_DISABLE_AUTOUPDATE`. Nothing is installed at run time. opencode
// 1.x (`opencode-ai`) is another harness, which the kit does not run.
//
// The provider is the Stage's model's: opencode names a model
// `provider/model`, and each provider here has a model proxy profile
// (ADR 0023). The accepted credential is that provider's API key.
//
// The launch: `opencode run`, the brief on stdin, always `--standalone`
// (without it, 2.x attaches to a shared per-user server that read its
// environment when it started), with every permission approved (`--auto`),
// since the Launcher's sandbox reaches the Guards. opencode reads the
// Launcher's config (`OPENCODE_CONFIG`) and a global config folder of the
// Launcher's own; project config is off, and the Launcher removes it from the
// copy too. The config names the model, one provider whose base URL is the
// model proxy over HTTP (`transport: "http"`, since opencode would otherwise
// open a WebSocket to OpenAI), and denies every other provider. Web search,
// web fetch and the image and video tools, sharing, the update check, the
// model catalogue's fetch, automations, snapshots, formatters, language
// servers and the title agent (a model call of its own) are off. The pins are
// written twice: as the image's system config, which opencode loads last, so
// nothing outranks it, and in the run's config.
//
// The agent holds only the run's caller key as its provider's key. opencode's
// step limit ends a run as if it had finished, so it is left unset: the wall
// clock and the proxy's token cap bound the run.

/** The opencode version every sandbox runs, pinned. */
const VERSION = "2.4.3";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record opencode`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-opencode";
const IMAGE_DIGEST = "sha256:6f7c304a8aa75ad823d0f345eeab7024f3bd502ece39211723b05a2ed8699450"; // inputs-bada713720af3f1339b1c796d7efa4ec

/**
 * The providers opencode runs on, by its own id for each: the model proxy
 * profile that fronts it, the kit secret that holds its key and the variable
 * that key is read from, the package opencode speaks its API with, and where
 * its API's paths begin on the proxy.
 */
export const PROVIDERS = Object.freeze({
  anthropic: Object.freeze({
    displayName: "Anthropic",
    profile: "anthropic",
    secret: "anthropic_api_key",
    env: "ANTHROPIC_API_KEY",
    package: "@opencode/ai/providers/anthropic",
    path: "/v1",
    whereToGet:
      "For an anthropic/ model: create an API key in a dedicated Anthropic Console workspace with its own spend limit: https://console.anthropic.com/settings/keys.",
  }),
  openai: Object.freeze({
    displayName: "OpenAI",
    profile: "openai",
    secret: "openai_api_key",
    env: "OPENAI_API_KEY",
    package: "@opencode/ai/providers/openai",
    path: "/v1",
    whereToGet:
      "For an openai/ model: create an API key in the OpenAI platform, in a project with its own budget: https://platform.openai.com/api-keys.",
  }),
  google: Object.freeze({
    displayName: "Gemini",
    profile: "gemini-api",
    secret: "gemini_api_key",
    env: "GEMINI_API_KEY",
    package: "@opencode/ai/providers/google",
    path: "/v1beta",
    whereToGet:
      "For a google/ model: create an API key in Google AI Studio, in a project with its own budget: https://aistudio.google.com/apikey.",
  }),
});

/** The model a Stage gets when none is named. */
export const DEFAULT_MODEL = "anthropic/claude-opus-5-5";

/**
 * What a Consumer needs to know about opencode, which `cli/harnesses.json`
 * publishes per tag (ADR 0030): the kit secrets it accepts, one per provider,
 * with where to get each; no effort values, since opencode has no effort
 * setting (a model's variant, `provider/model#variant`, is part of the model);
 * and the model a Stage gets when none is named.
 */
export const FACTS = Object.freeze({
  displayName: "opencode",
  secrets: Object.freeze(
    Object.entries(PROVIDERS).map(([provider, { secret, whereToGet }]) => ({
      name: secret,
      provider,
      whereToGet,
    })),
  ),
  effortValues: Object.freeze([]),
  defaultModel: DEFAULT_MODEL,
});

/** The tools that reach outside the sandbox, or ask a model API to. */
export const WEB_TOOLS = Object.freeze([
  "webfetch",
  "websearch",
  "generate_image",
  "generate_video",
]);

/** The placeholder the sandbox holds in place of the provider's key. */
const PLACEHOLDER = "agent-kit-deep-scan-placeholder";

/** Every variable a provider's key could sit in, removed from the Launcher's commands. */
const SCRUB = Object.freeze([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENCODE_API_KEY",
]);

/** The settings every run holds, in the image's system config and the run's own. */
const PINS = {
  update: "disable",
  share: "disabled",
  websearch: false,
  automations: false,
  policies: WEB_TOOLS.map((tool) => ({
    action: "tool.use",
    resource: `${tool}:*`,
    effect: "deny",
  })),
};

const CHOOSE = `name the model provider/model, with a provider that has a model proxy profile: ${Object.keys(PROVIDERS).slice(0, -1).join(", ")} or ${Object.keys(PROVIDERS).at(-1)}`;

/**
 * The provider and the model's own id that a Stage's model names (none: the
 * default model's), or why it is refused. The refused value is never repeated.
 * @param {string} [model]  `provider/model`, with an optional `#variant`
 * @returns {{ provider: string, model: string } | { refused: string }}
 */
export function providerOf(model = DEFAULT_MODEL) {
  const named = /^([^/#]+)\/([^#]+)(?:#.*)?$/.exec(model);
  if (named === null) {
    return { refused: `This Stage's model names no provider, which opencode needs: ${CHOOSE}.` };
  }
  const [, provider, id] = named;
  if (!Object.hasOwn(PROVIDERS, provider)) {
    return {
      refused: `This Stage's model names a provider with no model proxy profile, so its key could not stay out of the sandbox: ${CHOOSE}.`,
    };
  }
  return { provider, model: id };
}

/** The run's config file. Without a proxy address, no base URL. */
function configJson({ model, provider, id, proxyUrl }) {
  const { env, package: pkg, path } = PROVIDERS[provider];
  return JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      model,
      providers: {
        [provider]: {
          package: pkg,
          settings: {
            ...(proxyUrl !== undefined ? { baseURL: `${proxyUrl}${path}` } : {}),
            apiKey: `{env:${env}}`,
            transport: "http",
          },
          // Declared, so a model the bundled catalogue does not know still runs.
          models: { [id]: {} },
        },
      },
      ...PINS,
      policies: [
        { action: "provider.use", resource: "*", effect: "deny" },
        { action: "provider.use", resource: provider, effect: "allow" },
        ...PINS.policies,
      ],
      permissions: [
        { action: "*", resource: "*", effect: "allow" },
        ...WEB_TOOLS.map((action) => ({ action, resource: "*", effect: "deny" })),
      ],
      agents: { title: { disabled: true } },
      snapshots: false,
      formatter: false,
      lsp: false,
    },
    null,
    2,
  );
}

/**
 * The launch plan for `request`.
 * @param {object} [request]  a Stage request, as the Claude Code adapter
 *   describes it. `model` is `provider/model` and picks the provider; a
 *   provider with no profile throws. `effort` and `maxTurns` are ignored:
 *   opencode has no effort setting, and a turn limit it would not report. The
 *   only `credentialKind` is `api-key`.
 * @returns the nine-part launch plan, in the same shape as Claude Code's.
 */
export function opencode({
  model = DEFAULT_MODEL,
  credentialKind = "api-key",
  proxyUrl,
  briefPath,
  kitDir = "/agent-kit",
  callerKey,
} = {}) {
  if (credentialKind !== "api-key") {
    throw new Error(`opencode has no credential kind ${JSON.stringify(credentialKind)}`);
  }
  const chosen = providerOf(model);
  if ("refused" in chosen) throw new Error(chosen.refused);
  const { provider, model: id } = chosen;
  const { profile, secret, env } = PROVIDERS[provider];
  const placeholder = callerKey ?? PLACEHOLDER;
  // The config's folder, which the Launcher empties before it writes the file,
  // and the folders opencode writes to while it runs.
  const home = `${kitDir}/opencode`;
  const state = `${kitDir}/opencode-run`;
  const file = `${home}/opencode.json`;
  return {
    identity: { name: "opencode", displayName: "opencode", version: VERSION, major: 2 },
    installLayer: {
      image: `${IMAGE}@${IMAGE_DIGEST}`,
      env: [],
      run: [
        "ln -sf /opt/agent-kit/bin/opencode /usr/local/bin/opencode \\",
        "  && mkdir -p /etc/opencode \\",
        `  && printf '%s\\n' '${JSON.stringify(PINS)}' > /etc/opencode/opencode.json`,
      ],
    },
    modelRoute: { profile },
    credentials: {
      accepted: { "api-key": { secret, env, placeholder } },
      scrub: [...SCRUB],
    },
    launch: {
      argv: [
        "opencode",
        "run",
        // A private server: never the shared one.
        "--standalone",
        // Approves whatever would ask; a denied permission still holds.
        "--auto",
        // Its events go to stdout, the transcript.
        "--format",
        "json",
      ],
      // With no message argument, the prompt is read from stdin.
      stdin: briefPath !== undefined ? { file: briefPath } : null,
      files: [{ path: file, text: configJson({ model, provider, id, proxyUrl }) }],
      env: [
        `${env}=${placeholder}`,
        `OPENCODE_CONFIG=${file}`,
        "OPENCODE_DISABLE_AUTOUPDATE=1",
        "OPENCODE_DISABLE_PROJECT_CONFIG=1",
        "OPENCODE_DISABLE_CLAUDE_CODE=1",
        "OPENCODE_DISABLE_MODELS_FETCH=1",
        `XDG_CONFIG_HOME=${home}/xdg-config`,
        `XDG_DATA_HOME=${state}/data`,
        `XDG_STATE_HOME=${state}/state`,
        `XDG_CACHE_HOME=${state}/cache`,
        // opencode takes its base URL from the config; the shell is told the
        // proxy's address too.
        ...(proxyUrl !== undefined ? [`AGENT_KIT_MODEL_PROXY_URL=${proxyUrl}`] : []),
      ],
      // The Launcher removes `checkoutConfig` from the copy before the launch.
      removeCheckoutConfig: true,
    },
    checkoutConfig: [".opencode", "opencode.json", "opencode.jsonc", ".agents/skills", ".env"],
    instructionFiles: ["AGENTS.md"],
    stops: { turnCap: null },
    transcript: { path: `${kitDir}/logs/agent.log` },
  };
}
