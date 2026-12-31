// Runs commands as argument arrays, never through a shell, so no string from a
// Consumer file or a GitHub response is parsed as shell syntax. Each subcommand's
// runner runs only its own allowlist, and nothing here runs a command around it.
// The `transfer` runner runs only the one file it is given, checked against age's
// pin right before each run, in two argument shapes and a fixed environment. Two
// functions start one module of this package each, one the host's package check.
// A runner's `start` runs a command without blocking, so an interrupt can stop a
// long sandbox step and the sandbox still be torn down.

import { spawn as spawnChild, spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

/** The sandbox runtimes' command-line tools, which only `deep-scan` and `factory-run` may run. */
export const RUNTIME_CLIS = Object.freeze([
  "sbx",
  "docker",
  "runsc",
  "kata-runtime",
  "firecracker",
]);

/** The secret managers' command-line tools, which only `deep-scan` and `factory-run` may run. */
export const SECRET_MANAGER_CLIS = Object.freeze(["op"]);

const ALLOWLISTS = Object.freeze({
  init: Object.freeze(["git", "gh"]),
  upgrade: Object.freeze(["git", "gh"]),
  doctor: Object.freeze(["git", "gh"]),
  // Used only by `doctor`, for its gVisor version check (ADR 0019, amended #435).
  // Not on `doctor`'s own list, which `factory`, `pr` and `commit` share.
  "doctor-host": Object.freeze(["runsc"]),
  "deep-scan": Object.freeze(["git", ...RUNTIME_CLIS, ...SECRET_MANAGER_CLIS]),
  "factory-run": Object.freeze([
    "git",
    "gh",
    ...SECRET_MANAGER_CLIS,
    ...RUNTIME_CLIS,
    "caffeinate",
    "systemd-inhibit",
    // The running Node binary, for the engine's trusted child scripts (the review
    // publish). Exactly this path: not `node` from PATH.
    process.execPath,
  ]),
});

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, code?: string }} RunResult
 * @typedef {{ status: number | null, stdout: Buffer, stderr: string, code?: string }} BufferResult
 * @typedef {{ status: number | null, signal: string | null, aborted: boolean, truncated?: boolean, stdout: Buffer, stderr: string }} StartResult
 *   `aborted` is true when `opts.signal` stopped the command; `truncated`
 *   when its output passed `opts.maxOutput`, and it was killed for it.
 * @typedef {(cmd: string, args: string[], opts?: { cwd?: string, env?: NodeJS.ProcessEnv, stdin?: Buffer | string, signal?: AbortSignal, killSignal?: "SIGKILL", maxOutput?: number }) => Promise<StartResult>} Start
 * @typedef {((cmd: string, args: string[], opts?: { cwd?: string, env?: NodeJS.ProcessEnv, encoding?: "utf8" | "buffer", maxBuffer?: number, timeout?: number }) => RunResult) & { start: Start }} Runner
 *   With `encoding: "buffer"`, stdout is the raw bytes (a Buffer): use it for
 *   file contents, which need not be UTF-8. stderr is always text. With a
 *   finite `timeout` (milliseconds) a call that outlives it is killed with
 *   SIGKILL and returns `status: null`; without one the call has no limit. `start`
 *   runs a command without blocking, feeds it `stdin`, and kills it when
 *   `signal` aborts: with SIGTERM, or with `killSignal`, which also stops
 *   reading, since a process the command left could hold its output open.
 */

/** The commands a subcommand's runner may run. */
export function allowedCommands(subcommand) {
  const list = Object.hasOwn(ALLOWLISTS, subcommand) ? ALLOWLISTS[subcommand] : null;
  if (!list) throw new Error(`no process allowlist for ${JSON.stringify(subcommand)}`);
  return list;
}

const MAX_OUTPUT = 64 * 1024 * 1024;

/**
 * How much of a child's error output is kept: its start and its end. Only
 * the first line or the last lines are ever shown, and the output can come
 * from untrusted code (a setup step), so it must not fill the heap.
 */
const MAX_ERR_HEAD = 64 * 1024;
const MAX_ERR_TAIL = 1024 * 1024;
const ERR_CUT = "\n[... error output cut ...]\n";

/** A collector for a child's error output that keeps its head and a tail ring. */
function errorCollector() {
  const head = [];
  let headSize = 0;
  let tail = [];
  let tailSize = 0;
  let cut = false;
  return {
    push(b) {
      if (headSize < MAX_ERR_HEAD) {
        const take = b.subarray(0, MAX_ERR_HEAD - headSize);
        head.push(take);
        headSize += take.length;
        b = b.subarray(take.length);
      }
      if (!b.length) return;
      tail.push(b);
      tailSize += b.length;
      while (tail.length > 1 && tailSize - tail[0].length >= MAX_ERR_TAIL) {
        tailSize -= tail.shift().length;
        cut = true;
      }
    },
    text() {
      let rest = Buffer.concat(tail);
      if (rest.length > MAX_ERR_TAIL) {
        rest = rest.subarray(rest.length - MAX_ERR_TAIL);
        cut = true;
      }
      return `${Buffer.concat(head).toString("utf8")}${cut ? ERR_CUT : ""}${rest.toString("utf8")}`;
    },
  };
}

/**
 * The runner for one subcommand. `spawn` and `spawnAsync` are the process
 * boundary (blocking and not), replaceable only by tests; the allowlist check
 * always runs first.
 * @param {string} subcommand
 * @param {{ spawn?: typeof spawnSync, spawnAsync?: typeof spawnChild }} [opts]
 * @returns {Runner}
 */
export function runnerFor(subcommand, { spawn = spawnSync, spawnAsync = spawnChild } = {}) {
  return makeRunner(
    allowedCommands(subcommand),
    subcommand,
    spawn,
    spawnAsync,
    subcommand === "doctor-host" ? DOCTOR_HOST_ARGS : null,
  );
}

/** `doctor-host` may run `runsc --version` and nothing else. */
const DOCTOR_HOST_ARGS = Object.freeze(["--version"]);

function makeRunner(list, who, spawn, spawnAsync = spawnChild, onlyArgs = null) {
  const allowed = new Set(list);
  const names = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0];
  const check = (cmd, args) => {
    if (!allowed.has(cmd)) {
      throw new Error(`refusing to run ${cmd}: ${who} may run only ${names}`);
    }
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
      throw new TypeError("runner arguments must be an array of strings");
    }
    if (onlyArgs && (args.length !== onlyArgs.length || args.some((a, i) => a !== onlyArgs[i]))) {
      throw new Error(
        `refusing to run ${cmd} ${args.join(" ")}: ${who} may run only ${cmd} ${onlyArgs.join(" ")}`,
      );
    }
  };
  const envFor = (opts) => ({
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    ...opts.env,
  });
  /** @type {Start} */
  const start = (cmd, args, opts = {}) => {
    check(cmd, args);
    return new Promise((resolve) => {
      let done = false;
      let aborted = false;
      const out = [];
      const err = errorCollector();
      let size = 0;
      let truncated = false;
      const cap = opts.maxOutput ?? MAX_OUTPUT;
      const finish = (result) => {
        if (done) return;
        done = true;
        opts.signal?.removeEventListener("abort", onAbort);
        resolve({ aborted, ...(truncated ? { truncated } : {}), ...result });
      };
      let child;
      const onAbort = () => {
        aborted = true;
        child?.kill(opts.killSignal ?? "SIGTERM");
        if (opts.killSignal === undefined) return;
        child?.stdout.destroy();
        child?.stderr.destroy();
      };
      try {
        child = spawnAsync(cmd, args, {
          cwd: opts.cwd,
          env: envFor(opts),
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        finish({
          status: null,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: `${cmd}: ${e.message}`,
        });
        return;
      }
      child.stdout.on("data", (b) => {
        size += b.length;
        if (size <= cap) out.push(b);
        else if (opts.maxOutput !== undefined && !truncated) {
          // Past the caller's cap: read no more of it.
          truncated = true;
          child.kill("SIGKILL");
        }
      });
      child.stderr.on("data", (b) => err.push(b));
      child.on("error", (e) =>
        finish({
          status: null,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: `${cmd}: ${e.message}`,
        }),
      );
      child.on("close", (status, signal) =>
        finish({
          status,
          signal,
          stdout: Buffer.concat(out),
          stderr: err.text(),
        }),
      );
      if (opts.signal?.aborted) onAbort();
      else opts.signal?.addEventListener("abort", onAbort, { once: true });
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin ?? undefined);
    });
  };
  function run(cmd, args, opts = {}) {
    check(cmd, args);
    const result = spawn(cmd, args, {
      cwd: opts.cwd,
      env: envFor(opts),
      encoding: "buffer",
      shell: false,
      windowsHide: true,
      maxBuffer: opts.maxBuffer ?? MAX_OUTPUT,
      ...(Number.isFinite(opts.timeout) && opts.timeout > 0
        ? { timeout: opts.timeout, killSignal: "SIGKILL" }
        : {}),
    });
    const raw = opts.encoding === "buffer";
    if (result.error) {
      return {
        status: null,
        stdout: raw ? Buffer.alloc(0) : "",
        stderr: `${cmd}: ${result.error.message}`,
        ...(result.error.code ? { code: result.error.code } : {}),
      };
    }
    const stdout = result.stdout ?? Buffer.alloc(0);
    return {
      status: result.status,
      stdout: raw ? stdout : stdout.toString("utf8"),
      stderr: (result.stderr ?? Buffer.alloc(0)).toString("utf8"),
    };
  }
  run.start = start;
  return run;
}

// age's whole environment: post-quantum recipients only, and an empty PATH, so
// it can look up no plugin or other program.
const TRANSFER_ENV = Object.freeze({ AGE_PQC_REQUIRED: "YES", PATH: "" });
/** The most a transfer run may write: a transfer's size and the 4,096 bytes of age's header margin. */
export const TRANSFER_OUTPUT_CAP = 1_048_576 + 4096;
const TRANSFER_TIMEOUT_MS = 60_000;
const TRANSFER_REFUSAL =
  "refusing to run age: transfer may run only age -e -r <recipient> or age -d -i - <ciphertext path>";
const RECIPIENT = /^age1pq1[02-9ac-hj-np-z]+$/;

function transferArgsFit(args) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) return false;
  if (args.length === 3) return args[0] === "-e" && args[1] === "-r" && RECIPIENT.test(args[2]);
  return (
    args.length === 4 &&
    args[0] === "-d" &&
    args[1] === "-i" &&
    args[2] === "-" &&
    isAbsolute(args[3])
  );
}

const FAILED = Object.freeze({ ok: false });

/**
 * @typedef {{ ok: true, stdout: Buffer } | { ok: false }} TransferResult
 *   A run that exits non-zero, is killed or passes `TRANSFER_OUTPUT_CAP` is
 *   `{ ok: false }`: what it wrote is dropped unread. Its stderr is never read.
 * @typedef {((args: string[], opts?: { stdin?: Buffer | string }) => TransferResult) & { start: (args: string[], opts?: { stdin?: Buffer | string }) => Promise<TransferResult> }} TransferRunner
 */

/**
 * The `transfer` runner: it runs only the age binary at `path`, which the
 * caller has just checked against its pin, with `-e -r <recipient>` or
 * `-d -i - <ciphertext path>`. Encrypt reads the plaintext on stdin and decrypt
 * the identity; both write to stdout. Its refusal names no argument.
 * @param {string} path an absolute path
 * @param {{ spawn?: typeof spawnSync, spawnAsync?: typeof spawnChild }} [opts]
 * @returns {TransferRunner}
 */
export function transferRunner(path, { spawn = spawnSync, spawnAsync = spawnChild } = {}) {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new TypeError("the transfer runner needs an absolute path");
  }
  const check = (args) => {
    if (!transferArgsFit(args)) throw new Error(TRANSFER_REFUSAL);
  };
  function run(args, opts = {}) {
    check(args);
    const result = spawn(path, args, {
      env: TRANSFER_ENV,
      input: opts.stdin ?? "",
      encoding: "buffer",
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      maxBuffer: TRANSFER_OUTPUT_CAP,
      timeout: TRANSFER_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    if (result.error || result.status !== 0 || result.signal) return FAILED;
    const stdout = result.stdout ?? Buffer.alloc(0);
    return stdout.length > TRANSFER_OUTPUT_CAP ? FAILED : { ok: true, stdout };
  }
  run.start = (args, opts = {}) => {
    check(args);
    return new Promise((resolve) => {
      let done = false;
      let failed = false;
      let size = 0;
      const out = [];
      let child;
      let timer;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const fail = () => {
        failed = true;
        child?.kill("SIGKILL");
      };
      try {
        child = spawnAsync(path, args, {
          env: TRANSFER_ENV,
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        });
      } catch {
        finish(FAILED);
        return;
      }
      timer = setTimeout(fail, TRANSFER_TIMEOUT_MS);
      child.stdout.on("data", (b) => {
        if (failed) return;
        size += b.length;
        if (size > TRANSFER_OUTPUT_CAP) fail();
        else out.push(b);
      });
      child.on("error", () => {
        failed = true;
        finish(FAILED);
      });
      child.on("close", (status, signal) =>
        finish(
          failed || status !== 0 || signal ? FAILED : { ok: true, stdout: Buffer.concat(out) },
        ),
      );
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin ?? "");
    });
  };
  return run;
}

const CONFIDENTIAL_CHILD = fileURLToPath(
  new URL("./factory/run/confidential-child.mjs", import.meta.url),
);

/**
 * Starts the process that runs a confidential audit of the Orchestrate engine,
 * and nothing else. Its streams go nowhere, so that no text of Node or a library
 * reaches the engine's log; it talks over its channel alone. It has a process
 * group of its own, so a Ctrl-C in the terminal does not reach it.
 * @param {Record<string, string>} env its whole environment: unlike a runner,
 *   this adds nothing of the engine's
 * @param {string} [childModule] only tests pass another module
 * @returns {import("node:child_process").ChildProcess}
 */
export function startConfidentialChild(env, childModule = CONFIDENTIAL_CHILD) {
  return spawnChild(process.execPath, [childModule], {
    env,
    shell: false,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
}

const PACKAGE_BIN = fileURLToPath(new URL("../bin/agent-kit.mjs", import.meta.url));

/**
 * Starts the Confidential delivery publisher of this package, and nothing else.
 * Its one line comes on stdout. It has a process group of its own, so that a
 * Ctrl-C does not cut a delivery short, and its caller can end all of it.
 * @param {{ args: string[], env: Record<string, string>, cwd: string }} call `args`
 *   are its options, and `env` its whole environment
 * @param {string} [publisherModule] only tests pass another module
 * @returns {import("node:child_process").ChildProcess}
 */
export function startLocalPublisher({ args, env, cwd }, publisherModule = PACKAGE_BIN) {
  return spawnChild(process.execPath, [publisherModule, "security", "publish", ...args], {
    cwd,
    env,
    shell: false,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/**
 * Starts the `check` of a host's package tool, and nothing else. It gets `PATH`
 * alone, no secret and no input. It has a process group of its own, so that a
 * Ctrl-C does not make a good check fail, and its caller can end all of it.
 * @param {string} hostTool the tool's file
 * @param {string[]} options the options of `check`
 * @returns {import("node:child_process").ChildProcess}
 */
export function startHostCheck(hostTool, options) {
  return spawnChild(process.execPath, [hostTool, "check", ...options], {
    // Node adds the caller's NODE_V8_COVERAGE to an environment that does not name it.
    env: { PATH: process.env.PATH, NODE_V8_COVERAGE: undefined },
    shell: false,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * A `git` and `gh` runner, the allowlist `init`, `upgrade` and `doctor` share.
 * @type {Runner}
 */
export const systemRunner = makeRunner(["git", "gh"], "agent-kit", spawnSync);

/**
 * The line of a command's stderr that says what went wrong, for short
 * messages: the first `fatal:` or `error:` line, else the first line that is
 * not a `warning:` or `hint:` (git prints those before the real error, for
 * example about line endings), else the first non-empty line.
 */
export function firstLine(text) {
  const lines = String(text ?? "")
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return (
    lines.find((l) => /^(fatal|error):/i.test(l)) ??
    lines.find((l) => !/^(warning|hint):/i.test(l)) ??
    lines[0] ??
    ""
  );
}
