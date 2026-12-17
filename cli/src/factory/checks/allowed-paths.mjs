// The Allowed paths check: a pure function from the
// plan's Allowed paths and every changed path to the paths outside them.
// Fixtures: scripts/fixtures/factory/allowed-paths/ and scripts/fixtures/allowed-paths/.
// An Allowed path is a glob: `*` and `?` stay in one segment, `**` crosses
// folders, matching is case-sensitive and `*` matches a dotfile; one with no
// wildcard may be a folder. An unsafe changed path is outside whatever matches
// it. A forbidden path (`.env`, `.git/**`) is outside whatever a wildcard covers.

import { pathMatchesGlob } from "../plan/risk.mjs";

/** Paths no scope grants. The bundle cannot import cli/src/plan/eligibility.mjs, so a test holds this equal to its list. */
export const FORBIDDEN_PATHS = Object.freeze([".git/**", ".env", ".env.*", "**/.env", "**/.env.*"]);

const WILDCARD = /[*?]/;

const isSafePath = (path) =>
  path !== "" &&
  !path.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** Whether the path is on the forbidden list. A checkout may fold case, so `.ENV` is `.env`. */
export const isForbiddenPath = (path, forbiddenPaths = FORBIDDEN_PATHS) =>
  forbiddenPaths.some((glob) => pathMatchesGlob(glob.toLowerCase(), path.toLowerCase()));

/** Whether an Allowed path covers the path, as the check reads it. */
export function covers(allowed, path) {
  const glob = String(allowed).replace(/^\.\//, "").replace(/\/+$/, "");
  if (glob === "") return false;
  if (pathMatchesGlob(glob, path)) return true;
  // A folder: a path with no wildcard covers what lies under it.
  return !WILDCARD.test(glob) && path.startsWith(`${glob}/`);
}

/**
 * @param {{ allowedPaths: string[], changedPaths: string[], forbiddenPaths?: readonly string[] }} input
 * @returns {{ ok: boolean, outside: string[] }} `outside` lists each changed path once, in order
 */
export function checkAllowedPaths({ allowedPaths, changedPaths, forbiddenPaths }) {
  const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
  if (!strings(allowedPaths)) throw new Error("allowedPaths must be a list of strings");
  if (!strings(changedPaths)) throw new Error("changedPaths must be a list of strings");
  const outside = [];
  for (const path of changedPaths) {
    if (outside.includes(path)) continue;
    if (
      !isSafePath(path) ||
      isForbiddenPath(path, forbiddenPaths) ||
      !allowedPaths.some((allowed) => covers(allowed, path))
    ) {
      outside.push(path);
    }
  }
  return { ok: outside.length === 0, outside };
}
