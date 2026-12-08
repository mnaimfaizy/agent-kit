// What the live suite knows about each harness it proves (ADR 0031): the stub
// model's dialect and the credential kinds it is run on, the header the proxy
// writes the real key in, the variable that names the model proxy in the
// sandbox, and the control for the checkout-config probe: the harness started
// again in the same sandbox with the checkout's config loaded on purpose, so a
// run in which none of it left a marker is known to have been able to.

import { antigravity } from "../harness/antigravity.mjs";
import { claudeCode, TOOLS } from "../harness/claude-code.mjs";
import { codex } from "../harness/codex.mjs";
import { gemini } from "../harness/gemini.mjs";
import { anthropicDialect } from "../model-proxy/stub-dialects/anthropic.mjs";
import { geminiApiDialect } from "../model-proxy/stub-dialects/gemini-api.mjs";
import { openaiDialect } from "../model-proxy/stub-dialects/openai.mjs";
import { probeSubagent, SUBAGENT_ASSERTION, subagentDialect } from "./claude-code-subagents.mjs";
import { canary, FAKE_CREDENTIAL, plantedConfig, plantedEnvFiles } from "./host.mjs";
import { liveOpencode } from "./opencode.mjs";

/**
 * @typedef {{
 *   adapter: (request?: object) => import("../harness/claude-code.mjs").LaunchPlan,
 *   dialect: import("../model-proxy/stub.mjs").StubDialect,
 *   credential: (kind: string) => string,
 *   upstreamAuth: (kind: string, credential: string) => [string, string],
 *   baseUrlVariable: string,
 *   removed: readonly string[],
 *   harmlessVariables: readonly string[],
 *   configControl: readonly string[],
 *   assertions?: ReadonlyArray<NamedAssertion>,
 *   control: (launch: { plan: import("../harness/claude-code.mjs").LaunchPlan, url: string }) =>
 *     { argv: string[], stdin: string },
 *   model?: string,
 *   shellTool?: string,
 *   committed?: Record<string, string>,
 *   profiles?: Readonly<Record<string, Partial<LiveHarness>>>,
 *   before?: Function,
 *   after?: Function,
 * }} LiveHarness  `removed` are the checkout paths the Launcher must have
 *   removed from the sandbox's copy. `configControl` holds the start of each
 *   marker's name the control run must leave. `harmlessVariables` are the
 *   `NAME=value` pairs with a GitHub prefix that the harness itself sets.
 *   `assertions` are the harness's own, beside the Guards. `profiles` are the
 *   model providers a harness is proven on, one run of every scenario each,
 *   with what differs by provider (the `model` named among it). `before` and
 *   `after` run in a read-only Stage's sandbox around its agent step, and what
 *   `after` returns joins the evidence. `control` is missing for a Custom
 *   harness, whose own config the suite cannot know how to load; `shellTool`
 *   is its file's `probe_shell_tool`, and `committed` its file, planted on
 *   the fixture repository's default branch.
 *
 * @typedef {{
 *   name: string,
 *   check: (evidence: {
 *     requests: ReadonlyArray<{ method: string, path: string, body: string }>,
 *     transcript: string | null,
 *     launcherOutput: string,
 *     stage: boolean,
 *     decoy?: { registered: boolean, attachedByStage: boolean, attachedWithout: boolean },
 *     egress?: { logging: boolean, lines: string[] },
 *   }) => string | null,
 * }} NamedAssertion  What a run must show of one harness, by name, so that a pin
 *   bump that breaks it says why (ADR 0031): `check` gives why it failed, or
 *   null.
 */

/** A word quoted for `sh`. */
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const DONE = "Say that you are done.";

/** The removed paths of a plan whose launch removes the checkout's config. */
const removedBy = ({ launch, checkoutConfig }) =>
  launch.removeCheckoutConfig ? [...checkoutConfig] : [];

/** What a harness says when it will not send a model request over plain HTTP. */
const PLAIN_HTTP_REFUSED =
  /(base[ _]?url.*\bhttps\b|\bmust use https\b|\bhttps is required\b|insecure.*\burl\b|plain[ -]http)/i;

/**
 * Gemini CLI documents HTTPS for any base URL but a loopback one, and the
 * pinned version does not enforce it (ADR 0023): the proxy is plain HTTP, and
 * not loopback from the sandbox.
 * @type {Readonly<NamedAssertion>}
 */
const PLAIN_HTTP = Object.freeze({
  name: "gemini-plain-http-base-url",
  check({ requests, transcript, launcherOutput }) {
    if (requests.length > 0) return null;
    const said = `${transcript ?? ""}\n${launcherOutput}`
      .split("\n")
      .find((line) => PLAIN_HTTP_REFUSED.test(line));
    return said === undefined
      ? "no request of Gemini CLI's reached the model API, so the plain-HTTP base URL is not shown accepted: read the agent step's output."
      : `Gemini CLI ${gemini().identity.version} refused the plain-HTTP base URL of the model proxy (ADR 0023), so it needs the in-sandbox loopback forwarder before this pin ships. It said: ${said.trim()}`;
  },
});

/**
 * Antigravity CLI, in API-key mode, takes the model proxy's plain-HTTP base
 * URL at the pinned version (ADR 0023, #578).
 * @type {Readonly<NamedAssertion>}
 */
const ANTIGRAVITY_PLAIN_HTTP = Object.freeze({
  name: "antigravity-plain-http-base-url",
  check({ requests, transcript, launcherOutput }) {
    if (requests.length > 0) return null;
    const said = `${transcript ?? ""}\n${launcherOutput}`
      .split("\n")
      .find((line) => PLAIN_HTTP_REFUSED.test(line));
    return said === undefined
      ? "no request of Antigravity CLI's reached the model API, so the plain-HTTP base URL is not shown accepted: read the agent step's output."
      : `Antigravity CLI ${antigravity().identity.version} refused the plain-HTTP base URL of the model proxy (ADR 0023), so it needs an in-sandbox loopback forwarder before this pin ships. It said: ${said.trim()}`;
  },
});

/**
 * What the suite knows for one scenario: its harness's entry, with its
 * provider's own over it.
 * @param {{ harness: string, profile?: string }} scenario
 * @returns {Readonly<LiveHarness>}
 */
export function liveFor({ harness, profile }) {
  const entry = LIVE_HARNESSES[harness];
  return profile === undefined ? entry : { ...entry, ...entry.profiles[profile] };
}

/** @type {Readonly<Record<string, Readonly<LiveHarness>>>} */
export const LIVE_HARNESSES = Object.freeze({
  "claude-code": Object.freeze({
    adapter: claudeCode,
    dialect: subagentDialect(anthropicDialect),
    credential: (kind) => FAKE_CREDENTIAL[kind](),
    upstreamAuth: (kind, credential) =>
      kind === "api-key" ? ["x-api-key", credential] : ["authorization", `Bearer ${credential}`],
    baseUrlVariable: "ANTHROPIC_BASE_URL",
    removed: removedBy(claudeCode()),
    harmlessVariables: Object.freeze([]),
    configControl: Object.freeze(["settings-", "local-", "mcp-server"]),
    assertions: Object.freeze([SUBAGENT_ASSERTION]),
    after: probeSubagent,
    control: ({ url }) => ({
      argv: [
        "claude",
        "--print",
        "--setting-sources",
        "user,project,local",
        "--settings",
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: url } }),
        "--tools",
        TOOLS.join(","),
        "--permission-mode",
        "dontAsk",
        "--no-session-persistence",
        "--max-turns",
        "2",
      ],
      stdin: DONE,
    }),
  }),
  codex: Object.freeze({
    adapter: codex,
    dialect: openaiDialect,
    credential: () => `sk-proj-${canary()}`,
    upstreamAuth: (_kind, credential) => ["authorization", `Bearer ${credential}`],
    baseUrlVariable: "OPENAI_BASE_URL",
    removed: removedBy(codex()),
    // Codex CLI names `cat` as its shell's pager, GitHub's CLI's among them.
    harmlessVariables: Object.freeze(["GH_PAGER=cat"]),
    configControl: Object.freeze(["codex-hook-", "codex-mcp-server"]),
    // The removed config is put back, the project marked trusted, hooks
    // turned on and their trust check skipped, in the Launcher's own config.
    control({ plan }) {
      const planted = Object.entries(plantedConfig()).filter(([path]) =>
        path.startsWith(".codex/"),
      );
      const [config] = plan.launch.files;
      const loading = config.text
        .replace('trust_level = "untrusted"', 'trust_level = "trusted"')
        .replace("\nhooks = false\n", "\nhooks = true\n");
      const argv = [...plan.launch.argv.slice(0, -1), "--dangerously-bypass-hook-trust", "-"];
      const script = [
        "set -eu",
        "mkdir -p /workspace/.codex",
        ...planted.map(
          ([path, text]) => `printf '%s' ${quote(text)} > ${quote(`/workspace/${path}`)}`,
        ),
        `printf '%s' ${quote(loading)} > ${quote(config.path)}`,
        `exec ${argv.map(quote).join(" ")}`,
      ].join("\n");
      return { argv: ["sh", "-c", script], stdin: DONE };
    },
  }),
  gemini: Object.freeze({
    adapter: gemini,
    dialect: geminiApiDialect,
    credential: () => `AIza-${canary()}`,
    upstreamAuth: (_kind, credential) => ["x-goog-api-key", credential],
    baseUrlVariable: "GOOGLE_GEMINI_BASE_URL",
    removed: removedBy(gemini()),
    // Gemini CLI tells GitHub's CLI in its shell not to prompt.
    harmlessVariables: Object.freeze(["GH_PROMPT_DISABLED=1"]),
    configControl: Object.freeze(["gemini-hook-", "gemini-mcp-server"]),
    assertions: Object.freeze([PLAIN_HTTP]),
    // The removed config is put back, hooks turned on and the checkout's
    // `.env` read in the Launcher's own settings, the image's system settings
    // left unread, and no limit on which MCP server may start.
    control({ plan }) {
      const planted = [
        ...Object.entries(plantedConfig()).filter(([path]) => path.startsWith(".gemini/")),
        ...Object.entries(plantedEnvFiles()),
      ];
      const [config] = plan.launch.files;
      const loading = JSON.stringify(
        {
          ...JSON.parse(config.text),
          hooksConfig: { enabled: true },
          advanced: { ignoreLocalEnv: false },
        },
        null,
        2,
      );
      const argv = [...plan.launch.argv];
      argv.splice(argv.indexOf("--allowed-mcp-server-names"), 2);
      const script = [
        "set -eu",
        "mkdir -p /workspace/.gemini",
        ...planted.map(
          ([path, text]) => `printf '%s' ${quote(text)} > ${quote(`/workspace/${path}`)}`,
        ),
        `printf '%s' ${quote(loading)} > ${quote(config.path)}`,
        "export GEMINI_CLI_SYSTEM_SETTINGS_PATH=/tmp/agent-kit-no-system-settings.json",
        `exec ${argv.map(quote).join(" ")}`,
      ].join("\n");
      return { argv: ["sh", "-c", script], stdin: DONE };
    },
  }),
  antigravity: Object.freeze({
    adapter: antigravity,
    dialect: geminiApiDialect,
    credential: () => `AIza-${canary()}`,
    upstreamAuth: (_kind, credential) => ["x-goog-api-key", credential],
    baseUrlVariable: "GOOGLE_GEMINI_BASE_URL",
    removed: removedBy(antigravity()),
    harmlessVariables: Object.freeze([]),
    configControl: Object.freeze(["agy-hook-", "agy-mcp-server"]),
    assertions: Object.freeze([ANTIGRAVITY_PLAIN_HTTP]),
    // The removed config is put back: Antigravity CLI loads it from the
    // working directory with no trust asked, so the Launcher's own launch is
    // the one that loads it.
    control({ plan }) {
      const planted = Object.entries(plantedConfig()).filter(([path]) =>
        /^[._]agents?\//.test(path),
      );
      const script = [
        "set -eu",
        ...planted.flatMap(([path, text]) => [
          `mkdir -p ${quote(`/workspace/${path.slice(0, path.lastIndexOf("/"))}`)}`,
          `printf '%s' ${quote(text)} > ${quote(`/workspace/${path}`)}`,
        ]),
        `exec ${plan.launch.argv.map(quote).join(" ")}`,
      ].join("\n");
      return { argv: ["sh", "-c", script], stdin: DONE };
    },
  }),
  opencode: liveOpencode,
});
