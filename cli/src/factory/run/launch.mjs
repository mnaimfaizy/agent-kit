// The Launcher as the engine starts it: `agent-kit stage <stage>` in this process
// (`runStage`), on the engine's runner, with only the model keys and the harness settings
// in its environment (never the GitHub token). A cancelled run's abort signal arrives
// where the Launcher listens for an interrupt, so it stops its step and destroys its
// sandbox as it does for a Ctrl-C. A confidential audit runs in a process of its own.

import { selectRuntime } from "../../deep-scan/runtime.mjs";
import { runStage } from "../../stage.mjs";
import { confidentialAudit } from "./confidential-audit.mjs";

/** An object with `on` and `off` that fires its SIGINT/SIGTERM listeners when `signal` aborts. */
export function signalsOf(signal) {
  const listeners = new Map();
  const fire = () => {
    for (const handler of listeners.values()) handler("SIGTERM");
  };
  signal.addEventListener("abort", fire, { once: true });
  return {
    on(name, handler) {
      listeners.set(`${name}`, handler);
    },
    off(name) {
      listeners.delete(`${name}`);
    },
  };
}

/**
 * True when the runtime this host would pick runs the harness as a user that is not root: sbx
 * (a template whose user is `agent`) and the Docker drivers (gVisor, Kata, Firecracker), which
 * run the build Stage's steps as uid 1000 (`runtime.agentUser`, set in stage.mjs for the factory-mode
 * Stage alone). False when no runtime is accepted.
 */
function canRunNonRootHarness({ runner, platform }) {
  try {
    const choice = selectRuntime({ runner, platform });
    return "runtime" in choice;
  } catch {
    return false;
  }
}

/**
 * @param {{ runner: Function, env: Record<string, string>, cwd: string, stateDir?: string, hostEnv?: Record<string, string | undefined>, platform?: string, log: (line: string) => void }} deps
 *   `stateDir` and `hostEnv`, the engine's own environment, are for a confidential audit alone.
 * @returns {(opts: object) => Promise<number | Awaited<ReturnType<typeof confidentialAudit>>>} runs
 *   one Stage; resolves to the Launcher's exit code, or to what `confidentialAudit` answers
 */
export function createLauncher({
  runner,
  env,
  cwd,
  stateDir,
  hostEnv,
  platform = process.platform,
  log,
}) {
  // `opts.cwd` is the checkout for this one call (a detached worktree at the pull request's head);
  // without it the Launcher runs on the host's checkout.
  const launch = ({ signal, cwd: checkout, confidential, ...opts }) => {
    if (confidential !== undefined) {
      return confidentialAudit({
        options: { ...opts, ...confidential.options, cwd: checkout ?? cwd },
        head: confidential.head,
        check: confidential.check,
        stateDir,
        stageEnv: env,
        env: hostEnv,
        signal,
        log: (line) => log(`launcher: ${line}`),
      });
    }
    return runStage({
      ...opts,
      cwd: checkout ?? cwd,
      runner,
      env,
      platform,
      signals: signalsOf(signal),
      out: (line) => log(`launcher: ${line}`),
      err: (line) => log(`launcher: ${line}`),
    });
  };
  // `agent-kit stage build` runs a factory-mode Chief of Staff (stage/build.mjs: a Snapshot
  // copied in read-only, an Outbox copied out live) and refuses a harness that runs as root.
  // Both drivers run the build Stage's harness as a user that is not root, so the engine offers
  // build on either.
  launch.factory = canRunNonRootHarness({ runner, platform });
  return launch;
}
