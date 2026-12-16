// The live link of a factory-mode Stage (stage/build.mjs): the Snapshot copied in
// read-only, and the Outbox copied out to the engine's folder while the agent runs.
//
// No host path is mounted into the sandbox (the drivers are mountless: a daemon with its
// own private /tmp could not see one), so both are copies through the driver:
//
//   Snapshot  every pump the host folder is read; when it changed, a new generation is
//             copied in as root (files 0644, folders 0755, then `chmod -R a-w`) and the
//             /agent-kit/snapshot link is swapped to it, so a reader never sees half of one.
//   Outbox    every pump the sandbox's folder is read as a tar and checked on the host
//             (regular files with a plain name, within the caps). A file reaches the engine's
//             folder once it has been the same for two pumps (or the run is over), the
//             bundles before the `.json` entry that names them, by rename, so the engine
//             never reads a half-written entry. A file is written once and never replaced.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StepFailed } from "../deep-scan/steps.mjs";
import { tarOf } from "../deep-scan/tar.mjs";
import {
  MAX_OUTBOX_BYTES,
  MAX_OUTBOX_FILE_BYTES,
  MAX_SNAPSHOT_BUNDLES_BYTES,
  MAX_SNAPSHOT_BYTES,
  OUTBOX_PATH,
  PUMP_MS,
  SNAPSHOT_PATH,
  SNAPSHOTS_DIR,
} from "./build.mjs";

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The regular files under `dir`, as `{ path, data }` with `/` paths; null when over `max` bytes. */
export function readTree(dir, max = MAX_SNAPSHOT_BYTES, maxBundles = MAX_SNAPSHOT_BUNDLES_BYTES) {
  const files = [];
  let total = 0;
  let bundles = 0;
  const walk = (rel) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const data = readFileSync(join(dir, path));
        // A Delegation's bundle has a cap of its own.
        if (/^delegations\/[^/]+\.bundle$/.test(path)) bundles += data.length;
        else total += data.length;
        if (total > max || bundles > maxBundles) throw new RangeError("snapshot too large");
        files.push({ path, data });
      }
    }
  };
  try {
    walk("");
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const digestOf = (files) => {
  const h = createHash("sha256");
  for (const { path, data } of files) h.update(`${path}\0${data.length}\0`).update(data);
  return h.digest("hex");
};

/** The tar of one Snapshot generation under SNAPSHOTS_DIR, as root writes it. */
export function snapshotTar(files, generation) {
  const base = `${SNAPSHOTS_DIR.slice(1)}/${generation}`;
  const dirs = new Set();
  for (const { path } of files) {
    const parts = path.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return tarOf([
    { path: "agent-kit", dir: true },
    { path: SNAPSHOTS_DIR.slice(1), dir: true },
    { path: base, dir: true },
    ...[...dirs].sort().map((d) => ({ path: `${base}/${d}`, dir: true })),
    ...files.map(({ path, data }) => ({ path: `${base}/${path}`, data })),
  ]);
}

/**
 * The flat regular files of a tar the sandbox wrote: `{ files, refused }`, each refused as
 * `{ name, why }`. A link, a folder below the top, a name that is not plain, or a file over the cap is refused, never read.
 * A header whose size is not a whole number within the archive refuses the whole read (`malformed`).
 */
export function outboxFiles(archive, delivered = new Set()) {
  const files = [];
  const refused = [];
  let total = 0;
  const field = (h, s, l) =>
    h
      .subarray(s, s + l)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  for (let o = 0; o + 512 <= archive.length;) {
    const h = archive.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const size = Number.parseInt(field(h, 124, 12).trim() || "0", 8);
    const type = field(h, 156, 1) || "0";
    const prefix = field(h, 345, 155);
    const raw = prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100);
    const name = raw.replace(/^\.\//, "");
    o += 512;
    // A size no tar writes would move the reader back onto the same header, or past the end:
    // the whole read is refused, so the loop always moves forward.
    if (!Number.isSafeInteger(size) || size < 0 || o + size > archive.length) {
      return { files: [], refused: [{ name: name || "the archive", why: "malformed" }] };
    }
    const data = archive.subarray(o, o + size);
    o += Math.ceil(size / 512) * 512;
    if (type === "x" || type === "g" || name === "" || name === "." || name === "./") continue;
    if (type === "5" && !name.includes("/")) continue;
    if (type !== "0" || !PLAIN_NAME.test(name)) {
      refused.push({ name, why: "not a plain file" });
      continue;
    }
    // Already on the host: it counts toward no cap.
    if (delivered.has(name)) continue;
    // Over the per-file cap: refused for good (`forever`), and it counts toward nothing, so it
    // cannot push later files over the total. Over the total: refused for now only.
    if (size > MAX_OUTBOX_FILE_BYTES) {
      refused.push({ name, why: "cap", forever: true });
      continue;
    }
    if (total + size > MAX_OUTBOX_BYTES) {
      refused.push({ name, why: "cap" });
      continue;
    }
    total += size;
    files.push({ name, data: Buffer.from(data) });
  }
  return { files, refused };
}

/**
 * The live link for one run.
 * @param {{
 *   driver: import("../deep-scan/lifecycle.mjs").Driver,
 *   snapshotDir: string,
 *   outboxDir: string,
 *   timers: { setTimeout: Function, clearTimeout: Function },
 *   pumpMs?: number,
 *   out: (line: string) => void,
 * }} deps
 */
export function createLiveLink({ driver, snapshotDir, outboxDir, timers, pumpMs = PUMP_MS, out }) {
  let generation = 0;
  let lastDigest = null;
  const written = new Set();
  // Refused for size for good: left out of every later read, as delivered files are.
  const tooBig = new Set();
  const lastSeen = new Map();
  let timer = null;
  let running = Promise.resolve();
  let stopped = false;
  // Once per distinct reason, so a later, different problem is never silent.
  const warned = new Set();
  const refusedWhy = new Set();
  const warn = (what) => {
    if (warned.has(what)) return;
    warned.add(what);
    out(`Live link: ${what}; the engine reads what has come out.`);
  };

  /**
   * Copy the host's Snapshot in as a new read-only generation, when it changed. Returns whether
   * a generation is in place (this one, or the last one when nothing changed or this one failed).
   */
  async function syncSnapshot() {
    const files = readTree(snapshotDir);
    if (files === null) {
      warn(
        "the Snapshot is over the size cap, so the Chief of Staff keeps reading the last one it has",
      );
      return lastDigest !== null;
    }
    const digest = digestOf(files);
    if (digest === lastDigest) return true;
    generation += 1;
    const dir = `${SNAPSHOTS_DIR}/${generation}`;
    await driver.copyIn(snapshotTar(files, generation), "copying the Snapshot in", {
      loosen: false,
    });
    // As root: the generation is root's, and a driver's own copy step may have loosened modes.
    const made = await driver.exec(
      `chown -R root:root ${SNAPSHOTS_DIR} && chmod 0755 ${SNAPSHOTS_DIR} && chmod 1777 /agent-kit && chmod -R a-w,a+rX ${dir}` +
        ` && chmod 1777 ${OUTBOX_PATH} && ln -sfn ${dir} ${SNAPSHOT_PATH}` +
        ` && for old in ${SNAPSHOTS_DIR}/*; do [ "$old" = ${dir} ] || { chmod -R u+w "$old"; rm -rf "$old"; }; done`,
      { workdir: null, user: "root" },
    );
    if (made.status !== 0) {
      warn("the Snapshot could not be put in place");
      return lastDigest !== null;
    }
    lastDigest = digest;
    return true;
  }

  /** Copy new Outbox files out; `final` writes every file, stable or not. */
  async function syncOutbox(final) {
    // Delivered files are left out of the read, so the caps count what is still to come.
    const skip = [...written, ...tooBig].map((name) => ` --exclude=${name}`).join("");
    const taken = await driver.carryOut(`tar -c -f - -C ${OUTBOX_PATH}${skip} .`, {
      maxBytes: MAX_OUTBOX_BYTES + 1024 * 1024,
    });
    if ("error" in taken) return warn(`the Outbox could not be read (${taken.error})`);
    const { files, refused } = outboxFiles(taken.data, written);
    for (const r of refused) if (r.forever) tooBig.add(r.name);
    const reasons = {
      cap: `over the Outbox cap (${MAX_OUTBOX_FILE_BYTES} bytes a file, ${MAX_OUTBOX_BYTES} in all)`,
      "not a plain file": "not a plain file",
      malformed: "the read is not a well-formed tar archive, so none of it is taken",
    };
    for (const why of Object.keys(reasons)) {
      const names = refused.filter((r) => r.why === why).map((r) => r.name);
      // Keyed by the reason alone, so a changing list of names does not repeat the line.
      if (names.length && !refusedWhy.has(why)) {
        refusedWhy.add(why);
        warn(`Outbox entries refused, ${reasons[why]}: ${names.join(", ")}`);
      }
    }
    const ready = files.filter(({ name, data }) => {
      if (written.has(name)) return false;
      const digest = createHash("sha256").update(data).digest("hex");
      const same = lastSeen.get(name) === digest;
      lastSeen.set(name, digest);
      return final || same;
    });
    // A bundle (anything that is not an entry) before the entry that names it.
    ready.sort((a, b) => Number(a.name.endsWith(".json")) - Number(b.name.endsWith(".json")));
    for (const { name, data } of ready) {
      const temp = join(outboxDir, `.${name}.tmp`);
      writeFileSync(temp, data, { mode: 0o600 });
      renameSync(temp, join(outboxDir, name));
      written.add(name);
    }
  }

  const pump = async () => {
    try {
      await syncSnapshot();
      await syncOutbox(false);
    } catch (e) {
      warn(`a pump failed (${e?.message ?? e})`);
    }
  };
  const schedule = () => {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      running = pump().then(schedule);
    }, pumpMs);
  };

  return {
    /** The Outbox folder and the first Snapshot, before the agent starts. */
    async prepare() {
      mkdirSync(outboxDir, { recursive: true });
      const made = await driver.exec(
        `mkdir -p ${OUTBOX_PATH} ${SNAPSHOTS_DIR} && chmod 1777 ${OUTBOX_PATH}`,
        { workdir: null, user: "root" },
      );
      if (made.status !== 0) {
        const why = String(made.stderr ?? "")
          .split(String.fromCharCode(10))[0]
          .trim();
        throw new StepFailed([
          `FAILED  the sandbox's Outbox folder could not be made${why ? `: ${why}` : ""}.`,
        ]);
      }
      if (!(await syncSnapshot())) {
        throw new StepFailed([
          "FAILED  the first Snapshot could not be put in place (over the size cap, or the sandbox refused it), so the Chief of Staff is not started.",
        ]);
      }
    },
    start: schedule,
    /** Stop pumping, and read the Outbox once more: whatever the agent left, whole or not. */
    async finish() {
      stopped = true;
      timers.clearTimeout(timer);
      await running;
      try {
        await syncOutbox(true);
      } catch (e) {
        warn(`the last read failed (${e?.message ?? e})`);
      }
    },
    /** Pumps once now, for a test. */
    pump,
  };
}
