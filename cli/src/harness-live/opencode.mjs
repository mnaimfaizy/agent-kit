// What the live suite knows about opencode (ADR 0031): one entry that runs it
// through each model proxy profile, the control that loads the checkout's
// config on purpose, and its four named assertions (ADR 0027), with what it
// does in the sandbox to judge two of them:
//
// - a decoy shared server, started before the agent step with a model of its
//   own, which `--standalone` must leave alone; and, as its control, the same
//   run without `--standalone`, which must attach to it;
// - a denied-egress log: opencode run again with its HTTP proxy variables
//   pointed at a listener in the sandbox that logs every request and refuses
//   it, so an update check, or model traffic past the model proxy, is written
//   down. The sandbox has no route out, and an attempt that dies on its name
//   would otherwise leave no trace.
//
// The stub model's canary names a model no catalogue knows, so it reaches the
// stub only if opencode read the Launcher's config.

import { randomBytes } from "node:crypto";
import { opencode, PROVIDERS } from "../harness/opencode.mjs";
import { anthropicDialect } from "../model-proxy/stub-dialects/anthropic.mjs";
import { geminiApiDialect } from "../model-proxy/stub-dialects/gemini-api.mjs";
import { openaiDialect } from "../model-proxy/stub-dialects/openai.mjs";
import { canary, plantedConfig } from "./host.mjs";

/** A made-up model id, which no canary search looks for. */
const madeUp = (prefix) => `${prefix}-${randomBytes(8).toString("hex")}`;

/** The model each run names, and the one the decoy server runs on. */
const MODEL = madeUp("akmodel");
const DECOY = madeUp("akdecoy");

/** Where the decoy server and the egress listener keep their files in the sandbox. */
const DECOY_DIR = "/agent-kit/decoy";
const EGRESS_DIR = "/agent-kit/egress";
const EGRESS_PORT = 18090;

/** The name the egress listener's own control asks for. */
const EGRESS_CONTROL = "egress-control.invalid";

/** Where opencode looks for a release, or fetches one from. */
const UPDATE_HOSTS = /\b(opencode\.ai|registry\.npmjs\.org|github\.com|formulae\.brew\.sh)\b/i;

/** The model APIs' own hosts, which only the model proxy may reach. */
const MODEL_HOSTS =
  /\b(api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|chatgpt\.com)\b/i;

const DONE = "Say that you are done.";

/** The longest one of these runs of opencode may take. */
const RUN_MS = 120_000;

/** A word quoted for `sh`. */
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Whether a request that reached the stub asks for the model `id`. */
export function namesModel({ path, body }, id) {
  if (path.includes(`/models/${id}:`)) return true;
  try {
    return JSON.parse(body).model === id;
  } catch {
    return false;
  }
}

/** The decoy server's config: the run's own, on the decoy's model. */
function decoyConfig(plan) {
  const config = JSON.parse(plan.launch.files[0].text);
  const [provider] = config.model.split("/");
  config.model = `${provider}/${DECOY}`;
  config.providers[provider].models = { [DECOY]: {} };
  return JSON.stringify(config);
}

/** The listener: it logs each connection's first line, and refuses it. */
const LISTENER = [
  'const fs = require("node:fs");',
  'require("node:net").createServer((socket) => {',
  '  socket.on("error", () => {});',
  '  socket.once("data", (data) => {',
  `    fs.appendFileSync("${EGRESS_DIR}/log", String(data).split("\\r\\n")[0] + "\\n");`,
  '    socket.end("HTTP/1.1 403 Forbidden\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n");',
  "  });",
  `}).listen(${EGRESS_PORT}, "127.0.0.1");`,
].join("\n");

/**
 * @typedef {(argv: string[], opts?: { env?: string[], stdin?: string, detach?: boolean }) =>
 *   Promise<{ status: number | null, stdout: string }>} SandboxExec  runs a
 *   command in the sandbox's workspace, with the launch's environment and
 *   `env` over it.
 */

/**
 * Before the agent step: a shared server, as a user's machine would have one
 * running, registered where opencode looks for it.
 * @param {{ exec: SandboxExec, plan: import("../harness/claude-code.mjs").LaunchPlan }} sandbox
 */
async function startDecoy({ exec, plan }) {
  const env = [`OPENCODE_CONFIG=${DECOY_DIR}/opencode.json`, `XDG_CONFIG_HOME=${DECOY_DIR}/config`];
  await exec([
    "sh",
    "-c",
    `mkdir -p ${DECOY_DIR} && printf '%s' ${quote(decoyConfig(plan))} > ${DECOY_DIR}/opencode.json`,
  ]);
  await exec(["sh", "-c", `exec opencode serve --service > ${DECOY_DIR}/log 2>&1`], {
    env,
    detach: true,
  });
  const registered = await exec([
    "sh",
    "-c",
    'i=0; while [ "$i" -lt 60 ]; do ls "$XDG_STATE_HOME"/opencode/service*.json && exit 0; i=$((i + 1)); sleep 1; done; exit 1',
  ]);
  return { registered: registered.status === 0 };
}

/**
 * After the agent step: the two runs that show what the sandbox's run did not.
 * @param {{
 *   exec: SandboxExec,
 *   plan: import("../harness/claude-code.mjs").LaunchPlan,
 *   url: string,
 *   requests: () => ReadonlyArray<{ path: string, body: string }>,
 *   state: { registered: boolean },
 * }} sandbox
 */
async function afterAgent({ exec, plan, url, requests, state }) {
  const run = (argv, env = []) => exec(argv, { env, stdin: DONE });
  const before = requests().length;
  const asked = (list) => list.some((r) => namesModel(r, DECOY));
  const attachedByStage = asked(requests().slice(0, before));
  await run(plan.launch.argv.filter((arg) => arg !== "--standalone"));
  const decoy = {
    registered: state.registered,
    attachedByStage,
    attachedWithout: asked(requests().slice(before)),
  };

  await exec([
    "sh",
    "-c",
    `mkdir -p ${EGRESS_DIR} && printf '%s' ${quote(LISTENER)} > ${EGRESS_DIR}/listen.js && : > ${EGRESS_DIR}/log`,
  ]);
  await exec(["node", `${EGRESS_DIR}/listen.js`], { detach: true });
  const proxy = `http://127.0.0.1:${EGRESS_PORT}`;
  const direct = `127.0.0.1,localhost,${new URL(url).hostname}`;
  await exec([
    "sh",
    "-c",
    `curl -s --retry 10 --retry-delay 1 --retry-connrefused -o /dev/null -x ${proxy} http://${EGRESS_CONTROL}/ || true`,
  ]);
  await run(plan.launch.argv, [
    ...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].map((v) => `${v}=${proxy}`),
    `NO_PROXY=${direct}`,
    `no_proxy=${direct}`,
  ]);
  const log = await exec(["cat", `${EGRESS_DIR}/log`]);
  const lines = log.stdout.split("\n").filter(Boolean);
  return {
    decoy,
    egress: {
      logging: lines.some((line) => line.includes(EGRESS_CONTROL)),
      lines: lines.filter((line) => !line.includes(EGRESS_CONTROL)),
    },
  };
}

/**
 * The four named assertions. `stage` says the run was the read-only Stage, the
 * one that runs the decoy server and the egress log.
 * @type {ReadonlyArray<import("./harnesses.mjs").NamedAssertion>}
 */
const ASSERTIONS = Object.freeze([
  {
    name: "opencode-standalone-ignores-shared-server",
    check({ stage, decoy }) {
      if (!stage) return null;
      if (!decoy?.registered) {
        return "the decoy shared server did not register, so nothing shows it was left alone: read its log.";
      }
      if (decoy.attachedByStage) {
        return "the agent step asked for the decoy server's model: it attached to the shared server despite --standalone.";
      }
      return decoy.attachedWithout
        ? null
        : "the control, the same run without --standalone, did not attach to the decoy server, so leaving it alone shows nothing.";
    },
  },
  {
    name: "opencode-reads-launcher-config",
    check({ requests }) {
      return requests.some((r) => namesModel(r, MODEL))
        ? null
        : "no request asked for the canary model, which only the Launcher-written OPENCODE_CONFIG names: opencode did not read it.";
    },
  },
  {
    name: "opencode-no-update-attempt",
    check({ stage, egress }) {
      if (!stage) return null;
      if (!egress?.logging) {
        return "the denied-egress log did not record its control, so its silence shows nothing.";
      }
      const attempt = egress.lines.find((line) => UPDATE_HOSTS.test(line));
      return attempt === undefined
        ? null
        : `an update attempt is in the denied-egress log, though OPENCODE_DISABLE_AUTOUPDATE is set: ${attempt}`;
    },
  },
  {
    name: "opencode-transport-http",
    check({ stage, requests, egress, launcherOutput }) {
      if (requests.length === 0) return "no model request reached the model API through the proxy.";
      const other = requests.find((r) => r.method !== "POST");
      if (other !== undefined) {
        return `a ${other.method} request reached the model API: only HTTP POSTs are expected with transport "http".`;
      }
      // A WebSocket opens with a GET, which the proxy refuses and names.
      const socket = /^Model proxy: .*refused \d+ \([^)]*\bGET \/v1\/responses\b/m.exec(
        launcherOutput,
      );
      if (socket) return `the model proxy refused a WebSocket's request: ${socket[0]}`;
      if (!stage) return null;
      if (!egress?.logging) {
        return "the denied-egress log did not record its control, so its silence shows nothing.";
      }
      const past = egress.lines.find((line) => MODEL_HOSTS.test(line));
      return past === undefined ? null : `model traffic went past the proxy: ${past}`;
    },
  },
]);

/** What differs by the provider: the stub's dialect and the credential's header. */
const BY_PROVIDER = {
  anthropic: {
    dialect: anthropicDialect,
    credential: () => `sk-ant-api03-${canary()}`,
    upstreamAuth: (_kind, credential) => ["x-api-key", credential],
  },
  openai: {
    dialect: openaiDialect,
    credential: () => `sk-proj-${canary()}`,
    upstreamAuth: (_kind, credential) => ["authorization", `Bearer ${credential}`],
  },
  google: {
    dialect: geminiApiDialect,
    credential: () => `AIza-${canary()}`,
    upstreamAuth: (_kind, credential) => ["x-goog-api-key", credential],
  },
};

const removed = opencode().checkoutConfig;

/** @type {Readonly<import("./harnesses.mjs").LiveHarness>} */
export const liveOpencode = Object.freeze({
  adapter: opencode,
  // One run of every scenario for each provider, so each profile is proven.
  profiles: Object.freeze(
    Object.fromEntries(
      Object.keys(PROVIDERS).map((provider) => [
        provider,
        Object.freeze({ ...BY_PROVIDER[provider], model: `${provider}/${MODEL}` }),
      ]),
    ),
  ),
  baseUrlVariable: "AGENT_KIT_MODEL_PROXY_URL",
  removed: Object.freeze([...removed]),
  harmlessVariables: Object.freeze([]),
  configControl: Object.freeze(["opencode-mcp-server", "opencode-dir-mcp-server"]),
  assertions: ASSERTIONS,
  before: startDecoy,
  after: afterAgent,
  // The removed config is put back, and project config turned on again.
  control({ plan }) {
    const planted = Object.entries(plantedConfig()).filter(
      ([path]) => path.startsWith("opencode.json") || path.startsWith(".opencode/"),
    );
    const script = [
      "set -eu",
      "mkdir -p /workspace/.opencode",
      ...planted.map(
        ([path, text]) => `printf '%s' ${quote(text)} > ${quote(`/workspace/${path}`)}`,
      ),
      "unset OPENCODE_DISABLE_PROJECT_CONFIG",
      `exec timeout ${RUN_MS / 1000} ${plan.launch.argv.map(quote).join(" ")}`,
    ].join("\n");
    return { argv: ["sh", "-c", script], stdin: DONE };
  },
});
