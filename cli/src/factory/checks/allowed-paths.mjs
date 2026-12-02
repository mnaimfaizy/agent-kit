// The Allowed paths check (spec #500, Building; ADR 0005): a pure function. The
// build Stage's trusted step hands it the latest plan's Allowed paths and every
// path the build changed, and it says which changed paths fall outside. One
// outside path is a failed Attempt. Contract suite:
// scripts/factory-check-allowed-paths.test.mjs over
// scripts/fixtures/factory/allowed-paths/.
//
// An Allowed path is a glob, as the Plan header check and the risk rules read
// it: `*` and `?` stay inside one path segment, `**` crosses folders, matching
// is case-sensitive and `*` matches a dotfile. One with no wildcard may be a
// folder, so it also covers everything under it. A changed path that is
// absolute, holds `..`, an empty segment, a backslash or a control character
// is outside whatever matches it: nothing unsafe to check out is ever allowed.

import { pathMatchesGlob } from "../plan/risk.mjs";

const WILDCARD = /[*?]/;

const isSafePath = (path) =>
  path !== "" &&
  !path.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

function covers(allowed, path) {
  const glob = String(allowed).replace(/^\.\//, "").replace(/\/+$/, "");
  if (glob === "") return false;
  if (pathMatchesGlob(glob, path)) return true;
  // A folder: a path with no wildcard covers what lies under it.
  return !WILDCARD.test(glob) && path.startsWith(`${glob}/`);
}

/**
 * @param {{ allowedPaths: string[], changedPaths: string[] }} input
 * @returns {{ ok: boolean, outside: string[] }} `outside` lists each changed path once, in order
 */
export function checkAllowedPaths({ allowedPaths, changedPaths }) {
  const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
  if (!strings(allowedPaths)) throw new Error("allowedPaths must be a list of strings");
  if (!strings(changedPaths)) throw new Error("changedPaths must be a list of strings");
  const outside = [];
  for (const path of changedPaths) {
    if (outside.includes(path)) continue;
    if (!isSafePath(path) || !allowedPaths.some((allowed) => covers(allowed, path))) {
      outside.push(path);
    }
  }
  return { ok: outside.length === 0, outside };
}
