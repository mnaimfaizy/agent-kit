import { spawn } from "node:child_process";

import { commandEnv } from "../cli/src/ci-recovery/isolate.mjs";

const MAX_OUTPUT = 16_000;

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
