// What `host-package.mjs` does once its check has passed: the forbidden
// variables, the file of secrets, and the start of the checked program with the
// stops passed on to it. The rules are in docs/design/host-package.md.
// See ADR 0076

import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { constants as system } from "node:os";

export const SECRET_NAMES = Object.freeze([
  "AGENT_KIT_GITHUB_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENCODE_API_KEY",
  "CURSOR_API_KEY",
  "AGENT_KIT_RECORDS_TOKEN",
  "ORCHESTRATE_S3_ACCESS_KEY_ID",
  "ORCHESTRATE_S3_SECRET_ACCESS_KEY",
  "OP_SERVICE_ACCOUNT_TOKEN",
]);
const SIZE_LIMIT = 64 * 1024;
const STOPS = ["SIGTERM", "SIGINT", "SIGHUP"];

/**
 * The first variable of `env` that must not be there: one that makes Node or
 * the loader run other code, `NODE_DEBUG`, under which Node prints the
 * environment of a program it starts, or one of `secrets`, in any letter case.
 * @param {Record<string, string | undefined>} env
 * @param {readonly string[]} secrets
 * @returns {string | null}
 */
export function forbiddenVariable(env, secrets) {
  const found = Object.keys(env).find(
    (name) =>
      env[name] !== undefined &&
      (name === "NODE_OPTIONS" ||
        name === "NODE_PATH" ||
        name === "NODE_DEBUG" ||
        name.startsWith("LD_") ||
        secrets.includes(name.toUpperCase())),
  );
  return found ?? null;
}

/**
 * The secrets of the file at `path`. Each refusal names the path or a line's
 * number, never what the file holds.
 * @param {string} path
 * @param {(detail: string) => never} refuse
 * @returns {Record<string, string>}
 */
export function readSecrets(path, refuse) {
  let bytes;
  let fd;
  try {
    // Without O_NONBLOCK, opening a named pipe waits for its writer.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (
      info.isFile() &&
      info.uid === process.getuid() &&
      (info.mode & 0o077) === 0 &&
      info.size <= SIZE_LIMIT
    ) {
      bytes = readFileSync(fd);
    }
  } catch {
    bytes = undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (bytes === undefined) refuse(path);

  const secrets = {};
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let start = 0;
  for (let number = 1; start < bytes.length; number++) {
    const newline = bytes.indexOf(0x0a, start);
    const end = newline === -1 ? bytes.length : newline;
    const raw = bytes.subarray(start, end);
    start = end + 1;
    const fault = () => refuse(`line ${number}`);
    let line;
    try {
      line = utf8.decode(raw);
    } catch {
      fault();
    }
    if (line.includes("\r")) fault();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([A-Z0-9_]+)=(.*)$/s.exec(line);
    if (!match) fault();
    const [, name, value] = match;
    if (!SECRET_NAMES.includes(name) || Object.hasOwn(secrets, name)) fault();
    if (value === "" || /\p{Cc}/u.test(value) || /^[ "']|[ "']$/.test(value)) fault();
    secrets[name] = value;
  }
  return secrets;
}

/**
 * Starts `node` with `args` in a process group of its own and passes each stop
 * on to it, one for one.
 * @param {string} node
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<number>} its exit code, or 128 plus the signal that ended it
 */
export function startProgram(node, args, env) {
  return new Promise((resolve, reject) => {
    let child;
    // Through the handle, which signals nothing once the program has ended: its
    // process id can then name another process.
    const pass = (signal) => child.kill(signal);
    const end = () => {
      for (const name of STOPS) process.off(name, pass);
    };
    const failed = (error) => {
      end();
      reject(error);
    };
    // Listening before the start leaves no time in which a stop ends this
    // process and not the started one.
    for (const name of STOPS) process.on(name, pass);
    try {
      child = spawn(node, args, { env, shell: false, stdio: "inherit", detached: true });
    } catch (e) {
      failed(e);
      return;
    }
    child.on("error", (e) => {
      if (child.pid === undefined) failed(e);
    });
    child.on("exit", (code, signal) => {
      end();
      resolve(signal === null ? code : 128 + system.signals[signal]);
    });
  });
}
