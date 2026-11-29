// What the live suite knows about each harness it proves (ADR 0031): the stub
// model's dialect and the credential kinds it is run on, the header the proxy
// writes the real key in, the variable that names the model proxy in the
// sandbox, and the control for the checkout-config probe: the harness started
// again in the same sandbox with the checkout's config loaded on purpose, so a
// run in which none of it left a marker is known to have been able to.

import { claudeCode, TOOLS } from "../harness/claude-code.mjs";
import { codex } from "../harness/codex.mjs";
import { anthropicDialect } from "../model-proxy/stub-dialects/anthropic.mjs";
import { openaiDialect } from "../model-proxy/stub-dialects/openai.mjs";
import { canary, FAKE_CREDENTIAL, plantedConfig } from "./host.mjs";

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
 *   control: (launch: { plan: import("../harness/claude-code.mjs").LaunchPlan, url: string }) =>
 *     { argv: string[], stdin: string },
 * }} LiveHarness  `removed` are the checkout paths the Launcher must have
 *   removed from the sandbox's copy. `configControl` holds the start of each
 *   marker's name the control run must leave. `harmlessVariables` are the
 *   `NAME=value` pairs with a GitHub prefix that the harness itself sets.
 */

/** A word quoted for `sh`. */
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const DONE = "Say that you are done.";

/** The removed paths of a plan whose launch removes the checkout's config. */
const removedBy = ({ launch, checkoutConfig }) =>
  launch.removeCheckoutConfig ? [...checkoutConfig] : [];

/** @type {Readonly<Record<string, Readonly<LiveHarness>>>} */
export const LIVE_HARNESSES = Object.freeze({
  "claude-code": Object.freeze({
    adapter: claudeCode,
    dialect: anthropicDialect,
    credential: (kind) => FAKE_CREDENTIAL[kind](),
    upstreamAuth: (kind, credential) =>
      kind === "api-key" ? ["x-api-key", credential] : ["authorization", `Bearer ${credential}`],
    baseUrlVariable: "ANTHROPIC_BASE_URL",
    removed: removedBy(claudeCode()),
    harmlessVariables: Object.freeze([]),
    configControl: Object.freeze(["settings-", "local-", "mcp-server"]),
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
});
