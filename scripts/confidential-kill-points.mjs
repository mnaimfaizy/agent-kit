// Numbers every point at which a process of the confidential audit writes,
// renames, removes or sends, in the order it reaches them, and can end the
// process with SIGKILL right before one. Only the suites use it: it replaces
// functions of node:fs for the whole process.

import fs, { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/**
 * @param {{ under: string[], names: Record<string, string>, trace: string, killAt?: number }} opts
 *   Only paths below `under` count. `names` replaces what each run makes up.
 *   Each point goes as one line into the file `trace`.
 * @returns {(label: string) => void} counts a point that is no call of node:fs
 */
export function watchPoints({ under, names, trace, killAt }) {
  let last = 0;
  const paths = new Map();
  const plain = (text) => {
    let shown = text;
    for (const [from, to] of Object.entries(names)) shown = shown.replaceAll(from, to);
    return shown;
  };
  const point = (label) => {
    last += 1;
    // The first caller outside this file, which a static test compares with the source.
    const at = /\/(cli\/src\/[\w/-]+\.mjs):(\d+)/.exec(new Error().stack)?.slice(1).join(":");
    appendFileSync(trace, `${JSON.stringify([plain(label), at ?? null])}\n`);
    if (last === killAt) process.kill(process.pid, "SIGKILL");
  };
  const isWatched = (path) => typeof path === "string" && under.some((at) => path.startsWith(at));
  const wrap = (name, watched, label) => {
    const real = fs[name];
    fs[name] = (...args) => {
      if (watched(args)) point(label(args));
      return real(...args);
    };
  };
  const { openSync } = fs;
  fs.openSync = (path, flags, ...rest) => {
    if (flags === "wx" && isWatched(path)) point(`open ${path}`);
    const fd = openSync(path, flags, ...rest);
    if (isWatched(path)) paths.set(fd, path);
    else paths.delete(fd);
    return fd;
  };
  const ofFd = ([fd]) => paths.has(fd);
  for (const [name, verb] of [
    ["fchmodSync", "chmod"],
    ["writeFileSync", "write"],
    ["fsyncSync", "flush"],
  ]) {
    wrap(name, ofFd, ([fd]) => `${verb} ${paths.get(fd)}`);
  }
  for (const [name, verb] of [
    ["mkdirSync", "mkdir"],
    ["chmodSync", "chmod"],
    ["rmSync", "rm"],
  ]) {
    wrap(
      name,
      ([path]) => isWatched(path),
      ([path]) => `${verb} ${path}`,
    );
  }
  wrap(
    "renameSync",
    ([path]) => isWatched(path),
    ([from, to]) => `rename ${from} ${to}`,
  );
  syncBuiltinESMExports();
  return point;
}
