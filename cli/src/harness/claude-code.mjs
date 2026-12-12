// The Claude Code Harness adapter (ADR 0027): one function that takes a
// Stage request and returns a launch plan, as plain data. The Launcher does
// everything with the plan; this module starts nothing and imports nothing.
//
// The CLI: one pinned version, in `/opt/agent-kit` of the kit's Harness image
// (ADR 0029, docker/harness-images/), which is pinned by digest, with the
// auto-updater off both by environment and by managed settings in
// /etc/claude-code, which the repository's own project settings cannot
// override. Nothing is installed at run time.
//
// The launch: print mode, the brief on stdin. `--bare` skips skill and
// CLAUDE.md discovery, so the Launcher hands the agent everything
// explicitly, in its brief. The agent holds only the run's caller key as its
// API key. Its model API base URL is pinned by the Launcher's own `--settings`, which
// outrank project settings, and project and local settings are not even
// loaded (`--setting-sources user`), so the scanned repository's
// `.claude/settings.json` cannot point it elsewhere. Web tools are not in
// its tool set, and are denied as well. Its turn limit is `--max-turns` on
// the command line (#371).
//
// It may start sub-agents (#785): at most three at once, one level deep, in
// the foreground, with the web tools refused to them as to itself. `--bare`
// leaves a session its shell, file read and file edit tools alone, whatever
// `--tools` names, so a run on an API key has no sub-agent; its brief says
// what to do without one.
//
// On the subscription path (#375) it holds the caller key as its
// CLAUDE_CODE_OAUTH_TOKEN instead, and runs without `--bare`, which never
// reads one. So it can discover the scanned repository's CLAUDE.md and
// skills: the brief says they are that repository's content, and that its
// own procedure decides. The settings stay pinned the same way, hooks are
// off in them, and `--strict-mcp-config` keeps any MCP server the
// repository names from starting.

/** The Claude Code version every sandbox runs, pinned. */
const VERSION = "2.1.328";

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record claude-code`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-claude-code";
const IMAGE_DIGEST = "sha256:7ba4e6819a9e0e8c9cf821337b62e6083d05116383ed5c00cc3f50e90ed5e9de"; // inputs-4a0daa4bbd72d89ffa8081e8e59e0328

/** The environment that keeps the auto-updater off. */
const AUTO_UPDATER_OFF = "DISABLE_AUTOUPDATER=1";

const MANAGED_SETTINGS = JSON.stringify({ env: { DISABLE_AUTOUPDATER: "1" } });

/**
 * What a Consumer needs to know about Claude Code, which `cli/harnesses.json`
 * publishes per tag (ADR 0030): the kit secrets it accepts, the preferred one
 * first, each with where to get it; the effort levels `--effort` takes at the
 * pinned version (its --help); and the model a Stage gets when none is named.
 */
export const FACTS = Object.freeze({
  displayName: "Claude Code",
  secrets: Object.freeze([
    {
      name: "claude_code_oauth_token",
      whereToGet:
        "Run `claude setup-token` on your machine, signed in to your Claude subscription, and paste the token.",
    },
    {
      name: "anthropic_api_key",
      whereToGet:
        "Create an API key in the Anthropic Console: https://console.anthropic.com/settings/keys.",
    },
  ]),
  effortValues: Object.freeze(["low", "medium", "high", "xhigh", "max"]),
  defaultModel: "claude-opus-5-5",
});

/** The tools the agent asks for; the web tools are not among them. */
export const TOOLS = Object.freeze([
  "Bash",
  "Read",
  "Write",
  "Edit",
  "Glob",
  "Grep",
  "Agent",
  "TodoWrite",
]);
export const WEB_TOOLS = Object.freeze(["WebFetch", "WebSearch"]);

/**
 * How the agent's own tools behave in the sandbox. No task runs in the
 * background: a print run that ends its turn ends the run. Three sub-agents at
 * once leaves the model proxy's four requests in flight one for the agent
 * itself, and a depth of one stops a sub-agent starting its own. TodoWrite is
 * offered only with the Task tools off.
 */
const TOOL_ENV = Object.freeze([
  "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1",
  "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS=3",
  "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1",
  "CLAUDE_CODE_ENABLE_TASKS=0",
]);

/**
 * The credentials Claude Code accepts, by kind: the kit secret, the
 * variable it reads in the sandbox, and the placeholder it holds there,
 * which the model proxy swaps. A run with a caller key holds that instead,
 * made by the Launcher to start with this placeholder. The subscription one
 * is shaped like a token, in case Claude Code checks the prefix.
 */
const CREDENTIALS = {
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
};

/**
 * @typedef {{
 *   stage?: string,
 *   model?: string,
 *   effort?: string,
 *   credentialKind?: "api-key" | "subscription",
 *   proxyUrl?: string,
 *   briefPath?: string,
 *   kitDir?: string,
 *   maxTurns?: number,
 *   callerKey?: string,
 * }} StageRequest  `model` and `effort` pass through verbatim, already
 *   checked by the Launcher; without either, Claude Code runs on its own
 *   default. `proxyUrl` is the model proxy as the sandbox reaches it,
 *   `kitDir` the Launcher's folder there, outside the workspace, and
 *   `maxTurns` the turn limit. `callerKey` is the run's caller key, which the
 *   model proxy requires: it is the chosen kind's placeholder in the plan, and
 *   so what the sandbox holds. A request without them (before the sandbox
 *   exists) gets a plan whose launch leaves them out.
 *
 * @typedef {{
 *   identity: { name: string, displayName: string, version: string, major: number },
 *   installLayer: { image: string, env: string[], run: string[] },
 *   modelRoute: { profile: string },
 *   credentials: {
 *     accepted: Record<string, { secret: string, env: string, placeholder: string }>,
 *     scrub: string[],
 *   },
 *   launch: {
 *     argv: string[],
 *     stdin: { file: string | undefined } | null,
 *     files: Array<{ path: string, text: string }>,
 *     env: string[],
 *   },
 *   checkoutConfig: string[],
 *   instructionFiles: string[],
 *   stops: { turnCap: { stderrPattern: string } | null },
 *   transcript: { path: string },
 * }} LaunchPlan  The nine parts of ADR 0027. `installLayer.image` is the
 *   Harness image, by digest: the sandbox runs from it, or its
 *   `/opt/agent-kit` is copied onto another glibc image, where `env` is set
 *   and `run`, the lines of one shell command, puts the CLI on the path.
 *   `credentials.scrub` names every variable a model credential of this
 *   harness can sit in, removed from the Launcher's own commands.
 */

/**
 * The launch plan for `request`.
 * @param {StageRequest} [request]
 * @returns {LaunchPlan}
 */
export function claudeCode({
  model,
  effort,
  credentialKind = "api-key",
  proxyUrl,
  briefPath,
  kitDir,
  maxTurns,
  callerKey,
} = {}) {
  const subscription = credentialKind === "subscription";
  const accepted = structuredClone(CREDENTIALS);
  const credential = accepted[credentialKind];
  if (callerKey !== undefined) credential.placeholder = callerKey;
  // The Launcher's own settings. Hooks are off where no `--bare` skips
  // them, so no hook in user settings runs; setup cannot write them here (ADR 0047).
  const settings = {
    env: {
      ANTHROPIC_BASE_URL: proxyUrl,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    },
    permissions: { allow: [...TOOLS], deny: [...WEB_TOOLS] },
    ...(subscription ? { disableAllHooks: true } : {}),
  };
  return {
    identity: { name: "claude-code", displayName: "Claude Code", version: VERSION, major: 2 },
    installLayer: {
      image: `${IMAGE}@${IMAGE_DIGEST}`,
      env: [AUTO_UPDATER_OFF],
      run: [
        "ln -sf /opt/agent-kit/bin/claude /usr/local/bin/claude \\",
        "  && mkdir -p /etc/claude-code \\",
        `  && printf '%s\\n' '${MANAGED_SETTINGS}' > /etc/claude-code/managed-settings.json`,
      ],
    },
    modelRoute: { profile: "anthropic" },
    credentials: {
      accepted,
      scrub: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
    },
    launch: {
      argv: [
        "claude",
        ...(subscription ? [] : ["--bare"]),
        "--print",
        "--settings",
        JSON.stringify(settings),
        "--setting-sources",
        "user",
        ...(subscription ? ["--strict-mcp-config"] : []),
        "--tools",
        TOOLS.join(","),
        "--allowedTools",
        TOOLS.join(","),
        "--disallowedTools",
        WEB_TOOLS.join(","),
        "--permission-mode",
        "dontAsk",
        ...(kitDir !== undefined ? ["--add-dir", kitDir] : []),
        "--no-session-persistence",
        ...(maxTurns !== undefined ? ["--max-turns", String(maxTurns)] : []),
        ...(model !== undefined ? ["--model", model] : []),
        ...(effort !== undefined ? ["--effort", effort] : []),
      ],
      stdin: briefPath !== undefined ? { file: briefPath } : null,
      files: [],
      // The credential's variable alone: on the subscription path an API key
      // would outrank the token in Claude Code's auth order.
      env: [
        `${credential.env}=${credential.placeholder}`,
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
        ...TOOL_ENV,
      ],
    },
    // Stage workspaces exclude executable harness config and branch skills;
    // Claude Code can reach the latter through its .claude/skills links.
    // Deep scan uses a separate copy and removes none of these paths.
    checkoutConfig: [
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".mcp.json",
      ".agents/skills",
    ],
    instructionFiles: [
      "CLAUDE.md",
      "CLAUDE.local.md",
      ".claude/rules",
      ".claude/skills",
      ".claude/agents",
      ".claude/commands",
    ],
    // Print mode says "Error: Reached max turns" on its error output.
    stops: { turnCap: { stderrPattern: "^Error: Reached max turns" } },
    // Where the Launcher keeps Claude Code's own output.
    transcript: { path: `${kitDir ?? "/agent-kit"}/logs/agent.log` },
  };
}
