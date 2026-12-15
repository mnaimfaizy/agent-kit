// A string compare of `import.meta.url` with `argv[1]` never matches on
// Windows (`D:\…\x.mjs` versus `file:///D:/…/x.mjs`), so the CLI would not
// run and would exit 0. Both sides are real paths, so a symlinked skill
// directory still counts as the entry point.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * @param {string} moduleUrl the caller's `import.meta.url`
 * @param {string | undefined} [scriptPath] defaults to `process.argv[1]`
 * @returns {boolean}
 */
export const isEntryPoint = (moduleUrl, scriptPath = process.argv[1]) =>
  Boolean(scriptPath) && real(fileURLToPath(moduleUrl)) === real(scriptPath);
