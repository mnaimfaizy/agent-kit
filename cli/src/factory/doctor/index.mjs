// The Factory's part of `doctor` and `upgrade` (spec #500, #520), wired in by
// cli/src/doctor.mjs and cli/src/upgrade.mjs. The checks themselves are
// functions over injected reads (files.mjs, local.mjs); this file holds the
// one disk reader, which only reads and never follows a symbolic link out of
// the checkout. Docs: docs/factory/doctor.md.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contractFileChecks } from "./contracts.mjs";
import { factoryFileChecks, factoryPresent } from "./files.mjs";

export { FACTORY_FILE_CHECKS, factoryFileChecks, engineOf, factoryPresent } from "./files.mjs";
export { CONTRACT_FILE_CHECKS, contractFileChecks } from "./contracts.mjs";
export { FACTORY_LOCAL_CHECKS, factoryLocalChecks } from "./local.mjs";
export { ORCHESTRATE_LOCAL_CHECKS } from "./orchestrate.mjs";

/** Reads a checkout's files: a regular file's text or null, a folder's file names. */
export function diskReads(root) {
  const kind = (path) => {
    try {
      const s = lstatSync(join(root, path));
      return s.isSymbolicLink() ? "link" : s.isFile() ? "file" : s.isDirectory() ? "dir" : "other";
    } catch {
      return null;
    }
  };
  return {
    read: (path) => {
      if (kind(path) !== "file") return null;
      try {
        return readFileSync(join(root, path), "utf8").replace(/^﻿/, "");
      } catch {
        return null;
      }
    },
    exists: (path) => kind(path) !== null,
    list: (dir) => {
      if (kind(dir) !== "dir") return [];
      try {
        return readdirSync(join(root, dir)).sort();
      } catch {
        return [];
      }
    },
  };
}

/**
 * The Factory's file checks for a checkout, or none when it has no Factory.
 * @returns {object[]}
 */
export function factoryFileResults({ root, tag = null }) {
  const reads = diskReads(root);
  return factoryPresent(reads) ? factoryFileChecks({ ...reads, tag }) : [];
}

/** Whether a checkout has a Factory (its files, its bundle or its Callers). */
export const hasFactory = (root) => factoryPresent(diskReads(root));

/** The versioned-contract checks, for any checkout, a Factory or not. */
export function contractFileResults({ root }) {
  const reads = diskReads(root);
  return contractFileChecks({ read: reads.read, factory: factoryPresent(reads) });
}
