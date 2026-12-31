// Notices that the process that started this command is gone. A command that a
// host's administrator tool starts has a process group of its own, so nothing
// else would tell it. The variable is in docs/design/host-package.md.
// See ADR 0076

export const STARTER_VAR = "AGENT_KIT_HOST_PACKAGE";
const EVERY_MS = 2000;

/**
 * Whether the tool started this process: the variable names its parent, in the
 * form that the tool writes it.
 * @param {Record<string, string | undefined>} env
 */
export const startedByTool = (env) => env[STARTER_VAR] === String(process.ppid);

/**
 * Calls `gone` once, when the parent is not the process that `env` names.
 * Without the variable it does nothing.
 * @param {Record<string, string | undefined>} env
 * @param {() => void} gone
 * @returns {() => void} ends the watch
 */
export function watchStarter(env, gone) {
  if (env[STARTER_VAR] === undefined) return () => {};
  let timer;
  const end = () => clearInterval(timer);
  const look = () => {
    if (startedByTool(env)) return;
    end();
    gone();
  };
  timer = setInterval(look, EVERY_MS);
  timer.unref();
  look();
  return end;
}
