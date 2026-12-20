import { spawnSync } from "node:child_process";

/**
 * One `gh` call of the Workflow engine's steps. A call may carry a time limit: a hung one is
 * killed and reads as a failed call, so a read of a log can never use up its job's minutes.
 * @param {string[]} args
 * @param {string} [input]
 * @param {{ timeout?: number }} [options]
 * @param {typeof spawnSync} [spawn]
 */
export function spawnGh(args, input, options = {}, spawn = spawnSync) {
  const result = spawn("gh", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    ...(Number.isFinite(options?.timeout)
      ? { timeout: options.timeout, killSignal: "SIGKILL" }
      : {}),
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
}
