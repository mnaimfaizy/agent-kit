// Numbers every point at which a process of the confidential audit or its local
// publication writes, links, renames, removes or sends, in the order it reaches
// them, and can end the process with SIGKILL right before one. Only the suites
// use it: it replaces functions of node:fs for the whole process.

import fs, { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/**
 * @param {{ under: string[], names: Record<string, string>, trace: string, killAt?: number }} opts
 *   Only paths below `under` count. `names` replaces what each run makes up.
 *   Each point goes as one line into the file `trace`: its label, its line in the
 *   source, and every line of the source that led to it.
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
    // The callers outside this file, which a static test compares with the source.
    const { stackTraceLimit } = Error;
    Error.stackTraceLimit = 50;
    const { stack } = new Error();
    Error.stackTraceLimit = stackTraceLimit;
    const led = [...stack.matchAll(/\/(cli\/src\/[\w/-]+\.mjs:\d+)/g)].map(([, at]) => at);
    appendFileSync(trace, `${JSON.stringify([plain(label), led[0] ?? null, led])}\n`);
    if (last === killAt) process.kill(process.pid, "SIGKILL");
  };
  const isWatched = (path) => typeof path === "string" && under.some((at) => path.startsWith(at));
  // Node's own `rmSync` calls `unlinkSync`: one call of the code is one point.
  let isInside = false;
  const wrap = (name, watched, label) => {
    const real = fs[name];
    fs[name] = (...args) => {
      if (isInside) return real(...args);
      if (watched(args)) point(label(args));
      isInside = true;
      try {
        return real(...args);
      } finally {
        isInside = false;
      }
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
    ["unlinkSync", "unlink"],
  ]) {
    wrap(
      name,
      ([path]) => isWatched(path),
      ([path]) => `${verb} ${path}`,
    );
  }
  for (const [name, verb] of [
    ["renameSync", "rename"],
    ["linkSync", "link"],
  ]) {
    wrap(
      name,
      ([path]) => isWatched(path),
      ([from, to]) => `${verb} ${from} ${to}`,
    );
  }
  syncBuiltinESMExports();
  return point;
}
