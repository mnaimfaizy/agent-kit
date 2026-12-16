// What crosses from the setup container to the agent's (ADR 0047): the
// workspace without its `.git/`, and the paths the Caller declares in
// `setup_paths`. The archive comes out of the setup container, so it is
// setup's output: the host checks every entry before any of it goes in.

/** The most the carried archive may hold: the Launcher holds it in memory. */
export const MAX_CARRY_BYTES = 2 * 1024 ** 3;

/** One absolute path, of plain names. */
const PATH = /^(\/[A-Za-z0-9._@+-]+)+$/;

/**
 * Where a declared path may not be, nor lie under, nor hold: the workspace and
 * the Launcher's folder, the harness's install, the kernel's and the run's
 * file systems, the system config, and the folders the image's programs and
 * libraries are found in (git, the shell, the Node a harness runs on).
 */
export const REFUSED_PATHS = Object.freeze([
  "/workspace",
  "/agent-kit",
  "/opt/agent-kit",
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/var/run",
  "/tmp",
  "/var/tmp",
  "/boot",
  "/etc",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/libx32",
  "/usr/bin",
  "/usr/sbin",
  "/usr/lib",
  "/usr/lib32",
  "/usr/lib64",
  "/usr/libexec",
  "/usr/share",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/usr/local/lib",
  "/usr/local/libexec",
  "/usr/local/etc",
  "/usr/local/share",
]);

/**
 * In a home folder: the shell's startup files and every harness's and git's
 * config, which a declared path may not be, lie under or hold.
 */
export const REFUSED_IN_HOME = Object.freeze([
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".profile",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".config",
  ".local/bin",
  ".claude",
  ".claude.json",
  ".codex",
  ".gemini",
  ".cursor",
  ".opencode",
  ".agents",
  ".agent",
  ".gitconfig",
  ".git-credentials",
  ".ssh",
  ".gnupg",
]);

/** Whether `path` is `folder` or lies under it. */
const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);

/** The refused location `path` is, lies under or holds, or null. */
function refusedBy(path) {
  const system = REFUSED_PATHS.find((p) => within(path, p) || within(p, path));
  if (system !== undefined) return system;
  if (path === "/home") return "/home/<name>/.config";
  const home = /^\/(root|home\/[^/]+)(\/|$)/.exec(path);
  if (home === null) return null;
  const folder = `/${home[1]}`;
  if (path === folder) return `${folder}/.config`;
  const rest = path.slice(folder.length + 1);
  const entry = REFUSED_IN_HOME.find((e) => within(rest, e) || within(e, rest));
  return entry === undefined ? null : `${folder}/${entry}`;
}

/**
 * The paths `--setup-paths` declares, one per line, or why one is wrong. An
 * empty text declares none; a path under another one declared is dropped.
 * @param {string} [text]
 * @param {string} [name]  what the error calls the field
 * @returns {{ paths: string[] } | { error: string }}
 */
export function setupPathsOf(text = "", name = "--setup-paths") {
  const paths = [];
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    const path = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
    const parts = path.split("/").slice(1);
    if (!PATH.test(path) || parts.some((p) => p === "." || p === "..")) {
      return {
        error: `${name} takes absolute paths, one per line, of letters, digits and ._@+- with no . or .. part, such as /root/.cache/ms-playwright, got: ${JSON.stringify(raw)}`,
      };
    }
    const refused = refusedBy(path);
    if (refused !== null) {
      return {
        error: `${name} refuses ${path}: it is, lies under or holds ${refused}, which setup may not hand the agent (ADR 0047).`,
      };
    }
    paths.push(path);
  }
  const kept = [...new Set(paths)].sort();
  return { paths: kept.filter((p) => !kept.some((q) => q !== p && within(p, q))) };
}

/** A word quoted for `sh`. */
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * The script that writes the archive to its output, run as root in the setup
 * container: the workspace without `.git/`, and each declared path setup made.
 * @param {readonly string[]} paths
 */
export function carryScript(paths) {
  return [
    "cd / || exit 1",
    "set -- workspace",
    ...(paths.length
      ? [
          `for p in ${paths.map((p) => quote(p.slice(1))).join(" ")}; do`,
          '  if [ -e "$p" ] || [ -L "$p" ]; then set -- "$@" "$p"; fi',
          "done",
        ]
      : []),
    'exec tar -c -f - --exclude=workspace/.git "$@"',
  ].join("\n");
}

const text = (b, start, length) =>
  b
    .subarray(start, start + length)
    .toString("utf8")
    .replace(/\0.*$/s, "");
const octal = (b, start, length) => {
  const s = text(b, start, length).trim();
  return /^[0-7]*$/.test(s) ? parseInt(s || "0", 8) : NaN;
};

/** The header's checksum, its own field counted as spaces. */
function checksumOf(h) {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
  return sum;
}

/** The records of a PAX header, as { key: value }, or null when malformed. */
function paxOf(data) {
  const records = {};
  let o = 0;
  while (o < data.length) {
    const space = data.indexOf(0x20, o);
    if (space < 0) return null;
    const length = Number(data.subarray(o, space).toString("latin1"));
    if (!Number.isInteger(length) || length <= space - o + 1 || o + length > data.length) {
      return null;
    }
    const record = data.subarray(space + 1, o + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq < 0) return null;
    records[record.slice(0, eq)] = record.slice(eq + 1);
    o += length;
  }
  return records;
}

/**
 * The names in an archive the Launcher built with `tarOf`, without a trailing
 * `/`, and every folder above each: the paths a restore writes, or writes
 * through.
 * @param {Buffer} archive
 * @returns {Set<string>}
 */
export function pathsIn(archive) {
  const paths = new Set();
  let long = null;
  for (let o = 0; o + 512 <= archive.length;) {
    const h = archive.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const size = octal(h, 124, 12);
    const start = o + 512;
    o = start + Math.ceil(size / 512) * 512;
    const type = h[156] === 0 ? "0" : String.fromCharCode(h[156]);
    if (type === "x") {
      long = paxOf(archive.subarray(start, start + size))?.path ?? null;
      continue;
    }
    const parts = (long ?? text(h, 0, 100)).replace(/\/+$/, "").split("/");
    long = null;
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join("/"));
  }
  return paths;
}

/**
 * Check the archive that came out of the setup container, and clear the
 * setuid, setgid and sticky bits in it, in place. Every entry must lie under
 * `workspace/` or one declared path, none under `workspace/.git`, none under
 * a symbolic link the archive made; a hard link must name an earlier file;
 * and only files, folders and links are taken.
 * @param {Buffer} archive
 * @param {readonly string[]} paths  the declared paths
 * @returns {{ tar: Buffer, entries: number, missing: string[] } | { error: string }}
 */
export function checkCarry(archive, paths) {
  const roots = ["workspace", ...paths.map((p) => p.slice(1))];
  const reached = new Set();
  const links = new Set();
  const files = new Set();
  const fail = (why) => ({ error: why });
  let entries = 0;
  /** What a PAX or GNU long-name header says of the next entry. */
  let next = {};
  let o = 0;
  for (;;) {
    if (o + 512 > archive.length) return fail("the archive ends without its end blocks");
    const h = archive.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    if (octal(h, 148, 8) !== checksumOf(h)) return fail("a header's checksum is wrong");
    if (h[124] & 0x80) return fail("an entry is too large");
    const size = octal(h, 124, 12);
    if (Number.isNaN(size)) return fail("a header's size is not a number");
    const type = h[156] === 0 ? "0" : String.fromCharCode(h[156]);
    const start = o + 512;
    const end = start + size;
    if (end > archive.length) return fail("an entry runs past the end of the archive");
    o = start + Math.ceil(size / 512) * 512;
    const data = archive.subarray(start, end);
    if (type === "x") {
      const pax = paxOf(data);
      if (pax === null) return fail("a PAX header is malformed");
      if ("size" in pax || Object.keys(pax).some((k) => k.startsWith("GNU.sparse"))) {
        return fail("a PAX header changes an entry's size");
      }
      // GNU tar ranks a PAX name over a GNU long name in either order, so an
      // entry named twice is refused rather than read one way here and
      // another way by the extractor.
      for (const [key, field] of [
        ["path", "path"],
        ["linkpath", "link"],
      ]) {
        if (!(key in pax)) continue;
        if (field in next) return fail("an entry's name or link target is given twice");
        next[field] = pax[key];
      }
      continue;
    }
    if (type === "L" || type === "K") {
      const field = type === "L" ? "path" : "link";
      if (field in next) return fail("an entry's name or link target is given twice");
      next[field] = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    // GNU tar joins the prefix whenever the magic is POSIX ustar's, whatever
    // the version, so a prefix under any version but 00 is refused.
    const posix = h.subarray(257, 263).toString("latin1") === "ustar\0";
    const prefix = posix ? text(h, 345, 155) : "";
    if (prefix && h.subarray(263, 265).toString("latin1") !== "00") {
      return fail("a header's name prefix comes with an unknown ustar version");
    }
    const raw = next.path ?? (prefix ? `${prefix}/${text(h, 0, 100)}` : text(h, 0, 100));
    const target = next.link ?? text(h, 157, 100);
    next = {};
    const name = raw.replace(/\/+$/, "");
    const parts = name.split("/");
    if (!name || name.startsWith("/") || parts.some((p) => p === "" || p === "." || p === "..")) {
      return fail(`an entry's name is not a plain relative path: ${JSON.stringify(raw)}`);
    }
    const root = roots.find((r) => within(name, r));
    if (root === undefined) {
      return fail(`an entry lies outside the workspace and setup_paths: /${name}`);
    }
    if (within(name, "workspace/.git")) return fail("an entry lies in the workspace's .git/");
    for (let i = 1; i <= parts.length; i++) {
      const above = parts.slice(0, i).join("/");
      if (links.has(above)) return fail(`an entry lies under a symbolic link: /${name}`);
    }
    if (type === "1") {
      if (!files.has(target)) return fail(`a hard link names no earlier file: /${name}`);
    } else if (type === "2") {
      links.add(name);
    } else if (type === "0" || type === "7") {
      files.add(name);
    } else if (type !== "5") {
      return fail(`an entry is neither a file, a folder nor a link: /${name}`);
    }
    const mode = octal(h, 100, 8);
    if (Number.isNaN(mode)) return fail("a header's mode is not a number");
    if (mode & 0o7000) {
      h.write(`${(mode & 0o777).toString(8).padStart(7, "0")}\0`, 100, "latin1");
      h.write(`${checksumOf(h).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    }
    reached.add(root);
    entries++;
  }
  if (!reached.has("workspace")) return fail("the archive holds no workspace");
  return {
    tar: archive,
    entries,
    missing: paths.filter((p) => !reached.has(p.slice(1))),
  };
}
