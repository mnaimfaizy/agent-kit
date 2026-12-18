// Runs one unattended CI recovery operation with the limits of its kind. The agent's
// commands see a minimal environment and a sandbox directory, never the workflow's secrets.
// See ADR 0066.

import { LIVE_HARNESSES } from "../harness-live/harnesses.mjs";
import { OPERATIONS, RECOVERY_LIMITS } from "./budget.mjs";
import { reserveShared, settleShared } from "./budget-store.mjs";
import { resolveModels } from "./policy.mjs";

export const SUPPORTED_HARNESSES = Object.freeze(Object.keys(LIVE_HARNESSES));

// Only a harness's model proxy variable joins PATH: a named list keeps a new secret from
// reaching the agent just because a workflow exported it.
export function agentEnv(harness, proxyUrl, path = process.env.PATH ?? "") {
  const entry = LIVE_HARNESSES[harness];
  if (!entry) throw new Error(`unsupported harness ${harness}`);
  return { PATH: path, [entry.baseUrlVariable]: proxyUrl };
}

export const commandEnv = (path = process.env.PATH ?? "") => ({ PATH: path });

/**
 * Decide one operation's isolation before anything starts. Bisection runs only when the
 * caller turns it on, and the plan holds what the agent will not get: publication and
 * network beyond the model proxy.
 * @param {{ operation: string, env?: Record<string, string | undefined>, settings?: object, bisection?: boolean }} input
 */
export function planIsolation({ operation, env = {}, settings = {}, bisection = false }) {
  const refuse = (reason) => ({ status: "refused", reason, model: "not-started" });
  if (!OPERATIONS.includes(operation)) return refuse("unknown-operation");
  if (operation === "bisection" && bisection !== true) return refuse("bisection-off");
  const models = resolveModels(env, settings);
  const chosen = operation === "diagnosis" ? models.diagnosis : models.repair;
  if (chosen.harness === null) return refuse("harness-unset");
  if (!SUPPORTED_HARNESSES.includes(chosen.harness)) return refuse("harness-unsupported");
  return {
    status: "planned",
    operation,
    limits: RECOVERY_LIMITS[operation],
    ...chosen,
    network: "model-proxy-only",
    publication: "none",
    readOnlyCommands: operation === "bisection",
  };
}

const NETWORK_WORDS = new Set([
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "socat",
  "telnet",
  "ssh",
  "scp",
  "sftp",
  "ftp",
  "gh",
  "dig",
  "nslookup",
  "ping",
]);
const NETWORK_GIT = new Set(["push", "fetch", "pull", "clone", "ls-remote", "remote", "submodule"]);
const NETWORK_INSTALL = new Set([
  "install",
  "i",
  "add",
  "ci",
  "publish",
  "update",
  "upgrade",
  "download",
  "dlx",
  "exec",
]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "pip", "pip3", "uv"]);
// npx fetches whatever it is named, so naming it is enough.
const FETCHES_ON_ITS_OWN = new Set(["npx", "bunx"]);
const URL_OR_SOCKET = /\b[a-z][a-z0-9+.-]*:\/\/|\/dev\/(tcp|udp)\//i;
// git global options that take the next word as their value.
const GIT_OPTION_WITH_VALUE = new Set(["-C", "-c", "--namespace", "--exec-path"]);

const basename = (word) => word.split("/").pop();

function gitVerb(tokens, at) {
  let j = at + 1;
  while (tokens[j]?.startsWith("-")) j += GIT_OPTION_WITH_VALUE.has(tokens[j]) ? 2 : 1;
  return tokens[j];
}

// A gate on command text catches an agent that tries the obvious; the sandbox's own network
// denial is what stops a command it cannot read.
function deniesNetwork(command) {
  if (URL_OR_SOCKET.test(command)) return "network";
  for (const segment of command.split(/[;&|\n]+/)) {
    const tokens = segment
      .trim()
      .split(/\s+/)
      .map((t) => t.replace(/^['"]|['"]$/g, ""));
    for (let i = 0; i < tokens.length; i += 1) {
      const word = basename(tokens[i]);
      if (NETWORK_WORDS.has(word) || FETCHES_ON_ITS_OWN.has(word)) return "network";
      if (word === "git" && NETWORK_GIT.has(gitVerb(tokens, i))) return "network";
      if (PACKAGE_MANAGERS.has(word) && tokens.slice(i + 1).some((t) => NETWORK_INSTALL.has(t)))
        return "network";
    }
  }
  return null;
}

export const READ_ONLY_GIT = new Set([
  "log",
  "rev-list",
  "rev-parse",
  "show",
  "diff",
  "status",
  "merge-base",
  "describe",
  "bisect",
]);
export const BISECT_STEPS = new Set(["start", "good", "bad", "skip", "log", "reset"]);
// A git option that writes a file or runs a program named by configuration.
const UNSAFE_GIT_OPTION = /^--?(output|ext-diff|textconv|exec|run|upload-pack|git-dir|work-tree)\b/;
const SHELL_SYNTAX = /[;&|<>`$()\n\r\\'"{}*?!]/;

function deniesWrites(command) {
  if (SHELL_SYNTAX.test(command)) return "bisection-shell-syntax";
  const words = command.trim().split(/\s+/);
  if (words[0] !== "git" || !READ_ONLY_GIT.has(words[1])) return "bisection-command";
  if (words[1] === "bisect" && !BISECT_STEPS.has(words[2])) return "bisection-command";
  if (words.slice(2).some((w) => UNSAFE_GIT_OPTION.test(w))) return "bisection-option";
  return null;
}

/**
 * Whether the agent may run `command`. A bisection may only read the repository and keep
 * its own bisect state: `git bisect run` would hand it any command.
 * @returns {{ allowed: true } | { allowed: false, reason: string }}
 */
export function gateCommand(command, { bisection = false } = {}) {
  if (typeof command !== "string" || command.trim() === "")
    return { allowed: false, reason: "empty-command" };
  const reason = deniesNetwork(command) ?? (bisection ? deniesWrites(command) : null);
  return reason === null ? { allowed: true } : { allowed: false, reason };
}

const OUTCOME_OF = {
  done: "done",
  "turn-cap": "cancelled",
  timeout: "cancelled",
  "token-cap": "cancelled",
  error: "error",
};

const usedTokens = (answer) => {
  const u = answer?.usage;
  if (!u || !Number.isSafeInteger(u.input_tokens) || !Number.isSafeInteger(u.output_tokens))
    return null;
  return u.input_tokens + u.output_tokens;
};

const TURN_MAX_TOKENS = 8192;

const modelRequest = (plan, messages, tools) => ({
  model: plan.model ?? "claude-stub",
  max_tokens: Math.min(TURN_MAX_TOKENS, plan.limits.tokens),
  ...(plan.effort === null ? {} : { effort: plan.effort }),
  tools,
  messages,
});

const DEADLINE = Symbol("deadline");

/**
 * Reserve, run the agent under the plan's limits, and settle the reservation whatever the
 * run does: a run that fails after it started is charged in full unless usage was measured.
 * `commands` script the Stub model, and the default call reaches only the Stub model's URL;
 * `callModel(request, { signal })` replaces it and gets the plan's model and effort.
 * `execute(command, { cwd, timeoutMs, env })` runs one command with exactly `env` (never the
 * caller's own environment) and kills everything it started at the deadline, answering
 * `{ status: "ok" | "timeout", output }`: the caller owns spawning, as the CLI spawns only
 * through its injected runner.
 * @param {{
 *   plan: object, sandboxDir: string, store: object, id: string, nowMs: number, cap: number,
 *   factory?: object, commands: string[], timeoutMs?: number, maxTurns?: number,
 *   startModel: Function, execute: Function, callModel?: Function,
 * }} run
 */
export async function runIsolated(run) {
  const { plan, sandboxDir, store, id, nowMs, cap, factory, commands, startModel, execute } = run;
  if (plan.status !== "planned") return { status: "refused", reason: plan.reason, ran: false };
  const reserved = await reserveShared(store, {
    id,
    operation: plan.operation,
    nowMs,
    cap,
    factory,
  });
  if (reserved.status !== "reserved") return { ...reserved, ran: false };

  const maxTurns = run.maxTurns ?? plan.limits.turns;
  const deadline = Date.now() + (run.timeoutMs ?? plan.limits.minutes * 60_000);
  const bisection = plan.operation === "bisection";
  const denied = [];
  let stub = null;
  let started = false;
  let outcome = "error";
  let turns = 0;
  let measured = 0;
  let measurable = true;
  let failure;
  let closeFailure;
  try {
    stub = await startModel({ commands });
    started = true;
    const tools = [
      {
        name: "Bash",
        input_schema: { type: "object", properties: { command: { type: "string" } } },
      },
    ];
    const call =
      run.callModel ??
      (async (request, { signal }) => {
        const res = await fetch(`${stub.url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
          signal,
        });
        return res.json();
      });
    let messages = [{ role: "user", content: "Work on the failure described in the evidence." }];
    outcome = "done";
    for (;;) {
      if (Date.now() >= deadline) {
        outcome = "timeout";
        break;
      }
      const abort = new AbortController();
      let timer;
      const expired = new Promise((_, reject) => {
        timer = setTimeout(
          () => {
            abort.abort();
            reject(DEADLINE);
          },
          Math.max(1, deadline - Date.now()),
        );
      });
      let answer;
      try {
        answer = await Promise.race([
          call(modelRequest(plan, messages, tools), { signal: abort.signal }),
          expired,
        ]);
      } catch (error) {
        if (error !== DEADLINE) throw error;
        outcome = "timeout";
        break;
      } finally {
        clearTimeout(timer);
      }
      const tokens = usedTokens(answer);
      if (tokens === null) measurable = false;
      else measured += tokens;
      if (measurable && measured > plan.limits.tokens) {
        outcome = "token-cap";
        break;
      }
      const calls = (answer.content ?? []).filter((b) => b.type === "tool_use");
      if (calls.length === 0) break;
      if (turns >= maxTurns) {
        outcome = "turn-cap";
        break;
      }
      turns += 1;
      const results = [];
      for (const use of calls) {
        const gate = gateCommand(use.input?.command, { bisection });
        if (!gate.allowed) {
          denied.push({ command: String(use.input?.command ?? ""), reason: gate.reason });
          results.push({
            type: "tool_result",
            tool_use_id: use.id,
            is_error: true,
            content: `denied: ${gate.reason}`,
          });
          continue;
        }
        const ran = await execute(use.input.command, {
          cwd: sandboxDir,
          timeoutMs: Math.max(1, deadline - Date.now()),
          env: commandEnv(),
        });
        if (ran.status === "timeout") outcome = "timeout";
        results.push({ type: "tool_result", tool_use_id: use.id, content: ran.output });
        if (outcome === "timeout") break;
      }
      if (outcome === "timeout") break;
      messages = [
        ...messages,
        { role: "assistant", content: answer.content },
        { role: "user", content: results },
      ];
    }
  } catch (error) {
    outcome = "error";
    failure = error;
  } finally {
    // A model that will not close must not keep its reservation from settling.
    try {
      await stub?.close();
    } catch (error) {
      closeFailure = error;
    }
  }

  const { reservation } = await settleShared(store, {
    id,
    outcome: OUTCOME_OF[outcome],
    started,
    ...(started && measurable && measured > 0 ? { measured } : {}),
  });
  return {
    status: outcome,
    ran: started,
    turns,
    denied,
    reservation,
    ...(failure ? { error: failure.message } : {}),
    ...(closeFailure ? { closeError: closeFailure.message } : {}),
  };
}

/**
 * Settle every reservation still held by a run that is gone (a killed process
 * never reaches its own settlement), so its tokens leave `reserved` instead of waiting for
 * the next UTC day. Each is charged in full: nothing measured it.
 */
export async function reconcileAbandoned(store, { isLive }) {
  const { ledger } = await store.read();
  const settled = [];
  for (const r of Object.values(ledger.reservations)) {
    if (r.state !== "reserved" || isLive(r.id)) continue;
    await settleShared(store, { id: r.id, outcome: "error", started: true });
    settled.push(r.id);
  }
  return settled;
}
