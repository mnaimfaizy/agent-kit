// Keep-awake (spec #500, story 95): while the engine holds a Claim it asks the OS not to
// sleep, best effort and logged. macOS: `caffeinate -i -s` for as long as the hold lasts;
// Linux: `systemd-inhibit` around a `sleep infinity`. Elsewhere it says so once. A hold is
// a child process on the engine's allowlisted runner, ended by an abort signal, so the
// OS lets go the moment the last Claim is released or the engine exits.

/**
 * @param {{ runner: { start?: Function }, platform: string, log: (line: string) => void }} deps
 * @returns {{ update: (running: number) => void, release: () => void }}
 */
export function createKeepAwake({ runner, platform, log }) {
  let hold = null;
  let said = false;
  const note = (line) => {
    if (said) return;
    said = true;
    log(line);
  };
  const begin = () => {
    const [cmd, args] =
      platform === "darwin"
        ? ["caffeinate", ["-i", "-s"]]
        : platform === "linux"
          ? [
              "systemd-inhibit",
              [
                "--what=idle:sleep",
                "--who=agent-kit",
                "--why=Factory Claim held",
                "--mode=block",
                "sleep",
                "infinity",
              ],
            ]
          : [null, null];
    if (!cmd) {
      note(`keep-awake: not available on ${platform}; the machine may sleep while a Claim is held`);
      return;
    }
    const controller = new AbortController();
    let started;
    try {
      started = runner.start(cmd, args, { signal: controller.signal });
    } catch (error) {
      note(`keep-awake: ${cmd} could not start (${error.message}); the machine may sleep`);
      return;
    }
    hold = { controller };
    Promise.resolve(started).then((result) => {
      if (!result?.aborted && hold?.controller === controller) {
        note(`keep-awake: ${cmd} ended early (exit ${result?.status}); the machine may sleep`);
        hold = null;
      }
    });
    log(`keep-awake: asked the OS to stay awake (${cmd})`);
  };
  const release = () => {
    if (!hold) return;
    hold.controller.abort();
    hold = null;
    log("keep-awake: let go");
  };
  return {
    update(running) {
      if (running > 0 && !hold) begin();
      else if (running === 0) release();
    },
    release,
  };
}
