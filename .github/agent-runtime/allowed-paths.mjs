// The Allowed paths check of the Review response publish step: a copy of
// cli/src/factory/checks/allowed-paths.mjs, because this file imports nothing
// from the CLI. Tests hold the two equal over the fixtures of
// scripts/fixtures/factory/allowed-paths/ and scripts/fixtures/allowed-paths/.

const WILDCARD = /[*?]/;

/** Paths no scope grants: the repository's history and secrets. */
const FORBIDDEN_PATHS = [".git/**", ".env", ".env.*", "**/.env", "**/.env.*"];

const segments = (glob) =>
  String(glob)
    .replace(/^\.\//, "")
    .split("/")
    .filter((s) => s !== "");

/** One path segment's glob (`*` and `?` never cross a `/`). */
function segmentPattern(segment) {
  const source = segment
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*+/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${source}$`);
}

/** Whether the glob segments `g` match the path segments `p`, `**` crossing folders. */
function matches(g, p) {
  if (g.length === 0) return p.length === 0;
  if (g[0] === "**") return matches(g.slice(1), p) || (p.length > 0 && matches(g, p.slice(1)));
  return p.length > 0 && segmentPattern(g[0]).test(p[0]) && matches(g.slice(1), p.slice(1));
}

const pathMatchesGlob = (glob, path) => matches(segments(glob), segments(path));

const isSafePath = (path) =>
  path !== "" &&
  !path.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** Whether the path is on the forbidden list, in any letter case. */
const isForbiddenPath = (path) =>
  FORBIDDEN_PATHS.some((glob) => pathMatchesGlob(glob, path.toLowerCase()));

/** Whether an Allowed path covers the path, as the check reads it. */
export function covers(allowed, path) {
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
    if (
      !isSafePath(path) ||
      isForbiddenPath(path) ||
      !allowedPaths.some((allowed) => covers(allowed, path))
    ) {
      outside.push(path);
    }
  }
  return { ok: outside.length === 0, outside };
}
