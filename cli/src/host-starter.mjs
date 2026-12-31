// Notices that the process that started this command is gone. A command that a
// host's administrator tool starts has a process group of its own, so nothing
// else would tell it. The variable is in docs/design/host-package.md.
// See ADR 0076

export const STARTER_VAR = "AGENT_KIT_HOST_PACKAGE";
const EVERY_MS = 2000;

/**
 * Calls `gone` once, when the process that `env` names is no longer the parent.
 * Without the variable it does nothing.
 * @param {Record<string, string | undefined>} env
 * @param {() => void} gone
 * @returns {() => void} ends the watch
 */
export function watchStarter(env, gone) {
  const starter = env[STARTER_VAR];
  if (starter === undefined) return () => {};
  let timer;
  const end = () => clearInterval(timer);
  const look = () => {
    if (starter === String(process.ppid)) return;
    end();
    gone();
  };
  timer = setInterval(look, EVERY_MS);
  timer.unref();
  look();
  return end;
}
