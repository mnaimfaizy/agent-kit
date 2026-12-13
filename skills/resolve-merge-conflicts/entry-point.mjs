// Is this module the script Node was asked to run?
//
// Node gives `import.meta.url` the real path, but `process.argv[1]` keeps the
// path as typed, so a run through a symlinked skill folder (`.agents/skills`,
// `.claude/skills`) never matched. Both sides are compared as native real paths,
// which also settles drive-letter case on Windows. A copy of the helper in
// `instruction-drift-audit`: the skill imports only Node built-ins.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const real = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

/**
 * @param {string} moduleUrl the caller's `import.meta.url`
 * @param {string | undefined} [scriptPath] defaults to `process.argv[1]`
 * @returns {boolean}
 */
export const isEntryPoint = (moduleUrl, scriptPath = process.argv[1]) =>
  Boolean(scriptPath) && real(fileURLToPath(moduleUrl)) === real(scriptPath);
