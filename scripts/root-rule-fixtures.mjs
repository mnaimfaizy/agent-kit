// Owners, modes and accounts made up for the suites of the root rule, so no
// test needs root or a second account. The files themselves are real.

import { accessSync, constants, lstatSync } from "node:fs";

/** The text of `/proc/self/status` for an ordinary account, with `lines` changed. */
export function statusText({ uid = 1000, gid = 1000, lines = {} } = {}) {
  const held = {
    Name: "node",
    Uid: `${uid}\t${uid}\t${uid}\t${uid}`,
    Gid: `${gid}\t${gid}\t${gid}\t${gid}`,
    CapInh: "0000000000000000",
    CapPrm: "0000000000000000",
    CapEff: "0000000000000000",
    CapBnd: "000001ffffffffff",
    CapAmb: "0000000000000000",
    ...lines,
  };
  return Object.entries(held)
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}:\t${value}\n`)
    .join("");
}

const failure = (code) => Object.assign(new Error(code), { code });

/**
 * `lstat`, `access` and the status under which every path belongs to root and
 * this account can read it and cannot write it. Each table is keyed by path and
 * makes one point wrong: `change` sets `uid` or `mode`, `writable` says yes to
 * W_OK (`true`) or fails it with a code, `denied` fails the named `access`
 * mode, and `missing` fails `lstat`. `seen` gets every path asked of `lstat`.
 */
export function madeUp({
  change = {},
  writable = {},
  denied = {},
  missing = [],
  status = statusText(),
  seen,
} = {}) {
  return {
    status,
    lstat(path) {
      seen?.push(path);
      if (missing.includes(path)) throw failure("EACCES");
      const info = lstatSync(path);
      info.uid = 0;
      if (!info.isSymbolicLink()) info.mode &= ~0o022;
      Object.assign(info, change[path]?.uid === undefined ? {} : { uid: change[path].uid });
      if (change[path]?.mode !== undefined) info.mode |= change[path].mode;
      return info;
    },
    access(path, mode) {
      if (mode === constants.W_OK) {
        if (writable[path] === true) return;
        throw failure(writable[path] ?? "EACCES");
      }
      if (denied[path] !== undefined && (mode & denied[path]) !== 0) throw failure("EACCES");
      accessSync(path, constants.F_OK);
    },
  };
}
