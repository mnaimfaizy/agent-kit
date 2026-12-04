// Collecting a run folder (#523, spec #500 "Local storage"): at every teardown the engine
// moves a Stage run's working folder, `<state dir>/runs/<claim>/`, to
// `<state dir>/runs/<run id>/` (run id `orc-<claim>`), user-only (directories 0700, files
// 0600), and each Delegation's folder to its own `runs/<its run id>/`, so a Delegation's
// transcript sits under its own run id. Collected folders expire: the engine removes those
// older than `COLLECTED_DAYS` when it starts. A link is never followed or copied.
// Everything goes through the injected `fs`.

import { join } from "node:path";

export const COLLECTED_DAYS = 30;
const DAY_MS = 86_400_000;

function copyTree({ fs, from, to, skip = () => false }) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  fs.chmodSync(to, 0o700);
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isSymbolicLink() || skip(entry.name, source)) continue;
    if (entry.isDirectory()) copyTree({ fs, from: source, to: target });
    else if (entry.isFile()) {
      fs.writeFileSync(target, fs.readFileSync(source), { mode: 0o600 });
      fs.chmodSync(target, 0o600);
    }
  }
}

/**
 * Collects one Stage run: the folder under `runId`, each Delegation under its own run id.
 * The working folder is removed once everything is copied. Returns what it collected.
 *
 * @param {{ fs: object, root: string, source: string, runId: string,
 *   delegations?: { runId: string, dir: string }[] }} deps  `root` is the `runs` folder
 * @returns {{ folder: string | null, delegations: string[] }}
 */
export function collectRunFolder({ fs, root, source, runId, delegations = [] }) {
  const out = { folder: null, delegations: [] };
  if (!fs.existsSync(source)) return out;
  const dest = join(root, runId);
  const delegationsDir = join(source, "delegations");
  // A Delegation's folder is not part of the Stage's own: it moves under its own run id.
  copyTree({ fs, from: source, to: dest, skip: (_name, path) => path === delegationsDir });
  out.folder = dest;
  for (const d of delegations) {
    if (!fs.existsSync(d.dir)) continue;
    copyTree({ fs, from: d.dir, to: join(root, d.runId) });
    out.delegations.push(join(root, d.runId));
  }
  fs.rmSync(source, { recursive: true, force: true });
  return out;
}

/** The working folders a dead run left: every entry of `runs/` that is not a collected `orc-` one. */
export function leftoverFolders({ fs, root }) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith("orc-"))
    .map((e) => e.name)
    .sort();
}

/** Removes collected folders (`orc-*`) not touched for `days`. Returns their names. */
export function pruneCollected({ fs, root, now, days = COLLECTED_DAYS }) {
  if (!fs.existsSync(root)) return [];
  const removed = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.name.startsWith("orc-")) continue;
    const path = join(root, entry.name);
    if (now - fs.statSync(path).mtimeMs > days * DAY_MS) {
      fs.rmSync(path, { recursive: true, force: true });
      removed.push(entry.name);
    }
  }
  return removed;
}
