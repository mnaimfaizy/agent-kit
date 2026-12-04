// The Cursor CLI Harness adapter (ADR 0027): one function that takes a Stage
// request and returns a launch plan, as plain data. The Launcher does
// everything with the plan; this module starts nothing and imports nothing.
//
// Cursor CLI is the one harness the model proxy cannot front: every model
// request goes through Cursor's own backend. Its key and network Guards take
// the fixed weaker form of ADR 0025, on plan, implement and review only:
//
//   - egress: the sandbox reaches Cursor's hosts (HOSTS, below) and nothing
//     else, through the Launcher's allowlist proxy (`modelRoute.egress`);
//   - key: `CURSOR_API_KEY` itself sits in the sandbox, the one secret passed
//     in; there is no placeholder;
//   - result: the Launcher refuses a Stage result, or an agent's commit
//     (binary files included), that holds the key (`refuseHeldKey`, in
//     cli/src/stage/egress-route.mjs). The commits are scanned on the host,
//     from the bundle that came out, never by the sandbox's git. The transcript and error output stay
//     private on the runner and are not checked. The key reaches the sandbox
//     through the runtime CLI's environment, never its command line.
//
// It is refused for Review response, the static security audit and the Deep
// scan (harness/resolve.mjs and the reusable workflows), and capped at `tried`
// (ADR 0028): Cursor's backend changes behind the pinned binary.
//
// The CLI: one pinned version, in `/opt/agent-kit` of the kit's Harness image
// (ADR 0029), pinned by digest. Cursor became Grok Build on 2026-11-30; this
// is the legacy Cursor CLI (`cursor-agent`, dated versions like
// `2026.12.02-8b70b6c`), not xAI's `grok` 2.x CLI (versions `2.…`), which
// takes other flags, another key and other hosts
// (docs/research/cursor-grok-build.md). `cursor-agent update --channel grok`
// would replace it with `grok`, recorded in `grok-switch.json` in
// `CURSOR_CONFIG_DIR`. None of that can happen here: the image is
// root-owned, no update host (`downloads.cursor.com`, `x.ai`,
// `storage.googleapis.com`) is allowed, `CURSOR_CONFIG_DIR` is the run's own
// fresh directory with no switch record, and the image build and the live
// workflow fail unless `--version` prints this dated pin (VERSION_FORM). The launch: headless
// (`-p`), every tool approved (`--force`) since the Launcher's sandbox reaches
// the Guards, the prompt as the one argument (the brief is a file it names).
// The checkout's Cursor config (`.cursor/`, `.cursorrules`, `.agents/skills`,
// `.env`) is removed from the copy; the run's own `cli-config.json`, under a
// `CURSOR_CONFIG_DIR` of the Launcher's, denies Cursor's web tools where its
// permission rules allow it.

/** The Cursor CLI version every sandbox runs, pinned (a `lab/<version>` package). */
const VERSION = "2026.12.02-8b70b6c";

/**
 * The legacy Cursor CLI's version form. The image build checks its pin with
 * the same pattern (a test holds docker/harness-images/cursor.Dockerfile to it).
 */
export const VERSION_FORM = /^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9a-f]{7,}$/;

/** What `grok` 2.x prints for `--version` (versions `2.…`), in the image build too. */
export const GROK_VERSION = /^(grok[^ ]* +)?v?2\.[0-9]/i;

/**
 * The Harness image that holds that version. The `harness-images` workflow
 * builds it in the pull request that changes the pin or its Dockerfile, and
 * fails until this holds the digest it pushed
 * (`node docker/harness-images/image.mjs record cursor`).
 */
const IMAGE = "ghcr.io/mnaimfaizy/agent-kit-sandbox-cursor";
const IMAGE_DIGEST = "sha256:557d45d4952ad836b3df9005a2f7768ca16861f2d9a104c54da17bcbab206aa8"; // inputs-e5fe4cda6fcdda6920a56a7acdb51e73

/**
 * What a Consumer needs to know about Cursor CLI, which `cli/harnesses.json`
 * publishes per tag (ADR 0030): the kit secret it accepts, with where to get
 * it; no effort values (the pinned version has no effort setting); and the
 * model a Stage gets when none is named, Cursor's own `auto`.
 */
export const FACTS = Object.freeze({
  displayName: "Cursor CLI",
  secrets: Object.freeze([
    {
      name: "cursor_api_key",
      whereToGet:
        'Create an API key with the permission "Sign in to the Cursor CLI and SDK" in the Grok Build dashboard (Cursor is now Grok Build): https://grok.com/dashboard/api-keys. An existing Cursor (legacy) key keeps working. It sits in the sandbox for the run, so use one from an account with its own spend limit.',
    },
  ]),
  effortValues: Object.freeze([]),
  defaultModel: "auto",
});

/**
 * The hosts the sandbox may reach, each on port 443: the ones Cursor's
 * network configuration page lists for agent requests (`api2` for most API
 * requests, `api5` for agent requests, `api3`, `api4` and `repo42` for tab
 * and codebase search). Exact names, no wildcard: the allowlist proxy takes
 * none, and `downloads.cursor.com` (updates) is left out on purpose.
 * Of the page's `agent*.api5.cursor.sh` subdomains, which it gives only for
 * "network access layer (NAL) requests" and ties to no client, one is on the
 * list: a live probe on 2026-12-04 (Cursor CLI 2026.12.02-8b70b6c) was refused
 * on `agentn.global.api5.cursor.sh` with an HTTPS proxy CONNECT 403. The other
 * `agent*.api5.cursor.sh` names stay out until a run shows the CLI needs one.
 * Left out too: its sign-in hosts (an API key opens no sign-in page); and
 * every `x.ai`, `grok.com` or `spacexsi.com` host, which serve `grok` 2.x or
 * browser sign-in, not this CLI.
 * Source: https://docs.grok.com/build/agents-window/enterprise/network-configuration
 */
export const HOSTS = Object.freeze([
  "api2.cursor.sh",
  "api3.cursor.sh",
  "api4.cursor.sh",
  "api5.cursor.sh",
  "repo42.cursor.sh",
  "agentn.global.api5.cursor.sh",
]);

/** The credential Cursor CLI accepts: the key itself, held in the sandbox. */
const CREDENTIALS = {
  "api-key": { secret: "cursor_api_key", env: "CURSOR_API_KEY", placeholder: "" },
};

/** The run's own CLI config: no web tools, and the permissions a headless run needs. */
const CONFIG = {
  version: 1,
  permissions: {
    allow: ["Read(**)", "Write(**)", "Shell(*)"],
    deny: ["WebFetch(*)", "WebSearch(*)"],
  },
};

/**
 * The launch plan for `request`.
 * @param {object} [request]  a Stage request, as the Claude Code adapter
 *   describes it, with these differences. `proxyUrl` is the Launcher's
 *   allowlist proxy, not a model proxy. `callerKey` is the Cursor API key
 *   itself, which the sandbox holds; without it the plan holds none. `effort`
 *   and `maxTurns` are ignored: Cursor CLI has neither.
 * @returns the nine-part launch plan, in the same shape as Claude Code's.
 */
export function cursor({
  model,
  credentialKind = "api-key",
  proxyUrl,
  briefPath,
  kitDir,
  callerKey,
} = {}) {
  if (!Object.hasOwn(CREDENTIALS, credentialKind)) {
    throw new Error(`Cursor CLI has no credential kind ${JSON.stringify(credentialKind)}`);
  }
  const accepted = structuredClone(CREDENTIALS);
  const credential = accepted[credentialKind];
  if (callerKey !== undefined) credential.placeholder = callerKey;
  const home = kitDir ?? "/agent-kit";
  const config = `${home}/cursor`;
  return {
    identity: { name: "cursor", displayName: "Cursor CLI", version: VERSION, major: 2026 },
    installLayer: {
      image: `${IMAGE}@${IMAGE_DIGEST}`,
      env: [],
      run: ["ln -sf /opt/agent-kit/bin/cursor-agent /usr/local/bin/cursor-agent"],
    },
    // No model proxy: the egress allowlist, to the hosts above, is the route.
    modelRoute: { profile: null, egress: { hosts: [...HOSTS] } },
    credentials: { accepted, scrub: ["CURSOR_API_KEY"] },
    launch: {
      argv: [
        "sh",
        "-c",
        // The prompt is the one argument, read from the file the Launcher wrote.
        `exec cursor-agent -p --force --trust --output-format text${model !== undefined ? ` --model '${model.replace(/'/g, "")}'` : ""} "$(cat ${briefPath ?? `${home}/in/prompt.md`})"`,
      ],
      stdin: null,
      files: [{ path: `${config}/cli-config.json`, text: JSON.stringify(CONFIG, null, 2) }],
      env: [
        ...(credential.placeholder !== "" ? [`${credential.env}=${credential.placeholder}`] : []),
        `CURSOR_CONFIG_DIR=${config}`,
        "NO_COLOR=1",
        ...(proxyUrl !== undefined
          ? [
              `HTTPS_PROXY=${proxyUrl}`,
              `HTTP_PROXY=${proxyUrl}`,
              `ALL_PROXY=${proxyUrl}`,
              "NODE_USE_ENV_PROXY=1",
            ]
          : []),
      ],
      // The Launcher removes `checkoutConfig` from the copy before the launch.
      // The runtime CLI is given the name alone; the value goes in its environment.
      secretEnv: ["CURSOR_API_KEY"],
      removeCheckoutConfig: true,
    },
    checkoutConfig: [".cursor", ".cursorrules", ".agents/skills", ".env"],
    instructionFiles: ["AGENTS.md", "CLAUDE.md"],
    stops: { turnCap: null },
    transcript: { path: `${home}/logs/agent.log` },
  };
}

/** What a Stage says that differs by harness (cli/src/deep-scan/harness-text.mjs). */
export const TEXT = Object.freeze({
  webOff: "Cursor CLI's web fetch and web search are denied in its run config",
  agentStep: () =>
    "the API key in the sandbox, egress to Cursor's hosts alone, web tools denied, the checkout's Cursor config removed",
  turnLimit: false,
  needsKey: "Cursor CLI needs a Cursor API key",
  keyRefused: "Check that the key is current and its Cursor account is active",
});
