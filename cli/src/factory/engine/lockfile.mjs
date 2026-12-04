// The local lockfile beside the Engine lease (ADR 0039): a second `factory run` on
// the same machine for the same repository refuses at once, without a tracker read.
// `<state dir>/engine.lock` holds `{ pid, host, startedAt }`, created with the
// exclusive flag. A lock whose process is gone on this host is stale and is taken over.

import { join } from "node:path";

/** Where an engine's state lives for one repository: `<home>/.agent-kit/factory/<owner>/<repo>`. */
export const stateDirOf = (home, slug) => join(home, ".agent-kit", "factory", ...slug.split("/"));

/**
 * @param {{
 *   dir: string,
 *   fs: { mkdirSync: Function, writeFileSync: Function, readFileSync: Function, rmSync: Function },
 *   pid: number,
 *   host: string,
 *   alive: (pid: number) => boolean,
 *   now: () => number,
 * }} deps
 * @returns {{ held: true, release: () => void, path: string } | { refused: { pid: number, host: string } }}
 */
export function acquireLock({ dir, fs, pid, host, alive, now }) {
  const path = join(dir, "engine.lock");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = JSON.stringify({ pid, host, startedAt: new Date(now()).toISOString() });
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      fs.writeFileSync(path, body, { flag: "wx", mode: 0o600 });
      return {
        held: true,
        path,
        release() {
          try {
            fs.rmSync(path, { force: true });
          } catch {
            // Nothing to let go.
          }
        },
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    let other;
    try {
      other = JSON.parse(fs.readFileSync(path, "utf8"));
    } catch {
      other = null;
    }
    const stale = !other || (other.host === host && !alive(Number(other.pid)));
    if (!stale) return { refused: { pid: Number(other.pid), host: String(other.host) } };
    fs.rmSync(path, { force: true });
  }
  return { refused: { pid: 0, host: "another process" } };
}

/** The holder of a lockfile, for `factory stop`: `{ pid, host }` or null. */
export function readLock({ dir, fs }) {
  try {
    const other = JSON.parse(fs.readFileSync(join(dir, "engine.lock"), "utf8"));
    return { pid: Number(other.pid), host: String(other.host) };
  } catch {
    return null;
  }
}
