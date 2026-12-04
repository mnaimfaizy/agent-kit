// The Launcher as the engine starts it: `agent-kit stage <stage>` in this process
// (`runStage`), on the engine's runner, with only the model keys and the harness settings
// in its environment (never the GitHub token). A cancelled run's abort signal arrives
// where the Launcher listens for an interrupt, so it stops its step and destroys its
// sandbox as it does for a Ctrl-C.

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

/**
 * @param {{ runner: Function, env: Record<string, string>, cwd: string, platform?: string, log: (line: string) => void }} deps
 * @returns {(opts: object) => Promise<number>} runs one Stage; resolves to the Launcher's exit code
 */
export function createLauncher({ runner, env, cwd, platform = process.platform, log }) {
  const launch = ({ signal, ...opts }) =>
    runStage({
      ...opts,
      cwd,
      runner,
      env,
      platform,
      signals: signalsOf(signal),
      out: (line) => log(`launcher: ${line}`),
      err: (line) => log(`launcher: ${line}`),
    });
  // The Launcher has no Stage for a factory-mode Chief of Staff yet (a Snapshot mounted
  // read-only, an Outbox written live): the engine does not offer the build Stage until a
  // launcher sets this (docs/factory/orchestrate.md, "What is not here yet").
  launch.factory = false;
  return launch;
}
