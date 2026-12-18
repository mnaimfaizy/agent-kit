// Runs one unattended CI recovery operation with the limits of its kind. The agent's
// commands see a minimal environment and a sandbox directory, never the workflow's secrets.
// See ADR 0066.

import { spawn } from "node:child_process";

import { LIVE_HARNESSES } from "../harness-live/harnesses.mjs";
import { OPERATIONS, RECOVERY_LIMITS } from "./budget.mjs";
import { reserveShared, settleShared } from "./budget-store.mjs";
import { resolveModels } from "./policy.mjs";

export const SUPPORTED_HARNESSES = Object.freeze(Object.keys(LIVE_HARNESSES));

const MAX_OUTPUT = 16_000;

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
const NETWORK_GIT = new Set(["push", "fetch", "pull", "clone", "ls-remote", "remote"]);
const NETWORK_INSTALL = new Set(["install", "i", "add", "ci", "publish", "update", "upgrade"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "pip", "pip3", "uv", "npx"]);
const URL_OR_SOCKET = /\b[a-z][a-z0-9+.-]*:\/\/|\/dev\/(tcp|udp)\//i;

// A gate on command text catches an agent that tries the obvious; the sandbox's own network
// denial is what stops a command it cannot read.
function deniesNetwork(command) {
  if (URL_OR_SOCKET.test(command)) return "network";
  const words = command.split(/[^A-Za-z0-9_./-]+/).filter(Boolean);
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i].split("/").pop();
    if (NETWORK_WORDS.has(word)) return "network";
    if (word === "git" && NETWORK_GIT.has(words[i + 1])) return "network";
    if (PACKAGE_MANAGERS.has(word) && NETWORK_INSTALL.has(words[i + 1])) return "network";
  }
  return null;
}

const READ_ONLY_GIT = new Set([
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
const BISECT_STEPS = new Set(["start", "good", "bad", "skip", "log", "reset"]);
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

/**
 * Run one command to its end or the deadline, killing its whole process group so nothing it
 * started outlives it.
 * @returns {Promise<{ status: "ok" | "timeout", code: number | null, output: string }>}
 */
export function runCommand(command, { cwd, timeoutMs, env = commandEnv() }) {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const take = (chunk) => {
      if (output.length < MAX_OUTPUT) output += chunk.toString("utf8");
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The group is already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup("SIGKILL");
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      killGroup("SIGKILL");
      resolve({ status: timedOut ? "timeout" : "ok", code, output: output.slice(0, MAX_OUTPUT) });
    });
  });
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

const modelRequest = (messages, tools) => ({
  model: "claude-stub",
  max_tokens: 100,
  tools,
  messages,
});

/**
 * Reserve, run the agent under the plan's limits, and settle the reservation whatever the
 * run does: a run that fails after it started is charged in full unless usage was measured.
 * `commands` script the Stub model; `callModel` replaces how a turn reaches it.
 * @param {{
 *   plan: object, sandboxDir: string, store: object, id: string, nowMs: number, cap: number,
 *   factory?: object, commands: string[], timeoutMs?: number, maxTurns?: number,
 *   startModel: Function, callModel?: Function,
 * }} run
 */
export async function runIsolated(run) {
  const { plan, sandboxDir, store, id, nowMs, cap, factory, commands, startModel } = run;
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
      (async (request) => {
        const res = await fetch(`${stub.url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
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
      const answer = await call(modelRequest(messages, tools));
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
        const ran = await runCommand(use.input.command, {
          cwd: sandboxDir,
          timeoutMs: Math.max(1, deadline - Date.now()),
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
    await stub?.close();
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
