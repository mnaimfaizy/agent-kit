// `gh` as the engine runs it: one function over the allowlisted runner, with the PAT in
// `GH_TOKEN` of each call's environment and nowhere else (never in an argument, a file or
// a log). The sync runner has no stdin, so a body given as `input` goes through a
// user-only temporary file named by `--input`, which is removed at once.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * @param {{ runner: Function, token: string, tmp?: string }} deps
 * @returns {(args: string[], input?: string, options?: { timeout?: number }) => { status: number | null, stdout: string, stderr: string }}
 */
export function createGh({ runner, token, tmp = tmpdir() }) {
  return (args, input, options) => {
    const env = { GH_TOKEN: token, GH_PROMPT_DISABLED: "1" };
    const call = {
      env,
      ...(Number.isFinite(options?.timeout) ? { timeout: options.timeout } : {}),
    };
    if (input === undefined) return runner("gh", args, call);
    const at = args.indexOf("--input");
    if (at === -1 || args[at + 1] !== "-") return runner("gh", args, call);
    const dir = mkdtempSync(join(tmp, "agent-kit-gh-"));
    const file = join(dir, "body.json");
    try {
      writeFileSync(file, input, { mode: 0o600 });
      const withFile = [...args];
      withFile[at + 1] = file;
      return runner("gh", withFile, call);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/**
 * The environment of the engine's one `git push`: git reads its settings from
 * `GIT_CONFIG_*`, so the token travels in the child's environment and never in an
 * argument (a process list shows arguments), a file or a log.
 */
export function gitPushEnv(token) {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}
