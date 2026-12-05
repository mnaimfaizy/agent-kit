// The Launcher as the engine starts it: `agent-kit stage <stage>` in this process
// (`runStage`), on the engine's runner, with only the model keys and the harness settings
// in its environment (never the GitHub token). A cancelled run's abort signal arrives
// where the Launcher listens for an interrupt, so it stops its step and destroys its
// sandbox as it does for a Ctrl-C.

import { selectRuntime } from "../../deep-scan/runtime.mjs";
import { runStage } from "../../stage.mjs";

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

/** True when the runtime this host would pick is sbx, the one that runs a non-root harness. */
function canRunNonRootHarness({ runner, platform }) {
  try {
    const choice = selectRuntime({ runner, platform });
    return "runtime" in choice && choice.runtime.id === "sbx";
  } catch {
    return false;
  }
}

/**
 * @param {{ runner: Function, env: Record<string, string>, cwd: string, platform?: string, log: (line: string) => void }} deps
 * @returns {(opts: object) => Promise<number>} runs one Stage; resolves to the Launcher's exit code
 */
export function createLauncher({ runner, env, cwd, platform = process.platform, log }) {
  // `opts.cwd` is the checkout for this one call (a detached worktree at the pull request's head);
  // without it the Launcher runs on the host's checkout.
  const launch = ({ signal, cwd: checkout, ...opts }) =>
    runStage({
      ...opts,
      cwd: checkout ?? cwd,
      runner,
      env,
      platform,
      signals: signalsOf(signal),
      out: (line) => log(`launcher: ${line}`),
      err: (line) => log(`launcher: ${line}`),
    });
  // `agent-kit stage build` runs a factory-mode Chief of Staff (stage/build.mjs: a Snapshot
  // copied in read-only, an Outbox copied out live) and refuses a harness that runs as root.
  // Only the sbx driver runs a non-root harness: the Docker Harness images have no USER, so
  // they run as root. The engine offers build on sbx only, for now.
  launch.factory = canRunNonRootHarness({ runner, platform });
  return launch;
}
