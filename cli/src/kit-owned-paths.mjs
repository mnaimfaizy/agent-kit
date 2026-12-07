// Parses kit-owned-paths.txt.
//
// Each entry names a Consumer destination: the folder `init` and `upgrade`
// replace whole. Most entries are copied from the same path in the tag; a
// mapped entry (`skills/<name>/ -> .claude/skills/<name>/`, format 2, ADR
// 0049) is copied from its source path instead.
//
// Format: a tag whose manifest uses mappings starts with a `format-2:` line.
// A CLI older than format 2 rejects that line as "not a permitted Kit-owned
// path" and quotes it, so the line itself tells the user to update the CLI.
// This parser refuses a format newer than it knows the same way.
//
// Two levels of trust:
// - forDeletion (the default): `upgrade` deletes every destination before
//   copying it fresh, so only the permitted shapes pass, the same rule
//   scripts/kit-owned-paths-contract.test.py enforces on the kit side. A tag
//   that broke that rule must not delete Consumer files. Tests in
//   scripts/cli-upgrade-contract.test.mjs hold ALLOWED_SHAPE equal to the
//   Python pattern and parse this repository's own kit-owned-paths.txt with it.
// - read-only (`forDeletion: false`, used by doctor): any plain relative
//   folder path is accepted as a destination, so an older CLI can still check
//   a newer tag that adds a new kind of Kit-owned path. Nothing is deleted on
//   this path. A mapped entry is held to its one shape at both levels.

export const ALLOWED_SHAPE =
  /^(?:\.claude\/skills\/[A-Za-z0-9._-]+\/|\.github\/(?:agent-runtime|agent-pipeline|security-audit|agent-review-response|agent-factory)\/)$/;
/** The one permitted mapping: a Portable skill's source to its Consumer folder, same name. */
export const MAPPED_SHAPE =
  /^skills\/([A-Za-z0-9._-]+)\/ -> \.claude\/skills\/([A-Za-z0-9._-]+)\/$/;
/** The newest manifest format this CLI reads. */
export const MANIFEST_FORMAT = 2;
const FORMAT_LINE = /^format-(\d+):/;
const SAFE_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/$/;

export class ManifestError extends Error {}

function safe(line) {
  const parts = line.slice(0, -1).split("/");
  return (
    SAFE_PATH.test(line) &&
    !parts.includes("..") &&
    !parts.includes(".") &&
    !parts.some((p) => p.toLowerCase() === ".git")
  );
}

const rejected = (line) =>
  new ManifestError(
    `kit-owned-paths.txt: ${JSON.stringify(line)} is not a permitted Kit-owned path`,
  );

/**
 * Every entry as `{ source, destination }`: the path to read in the tag and
 * the Consumer path it replaces. Unmapped entries have both the same.
 *
 * @param {string} text
 * @param {{ forDeletion?: boolean }} [opts]
 * @returns {{ source: string, destination: string }[]}
 */
export function parseKitOwnedManifest(text, { forDeletion = true } = {}) {
  const entries = [];
  let format = 1;
  let seenEntry = false;
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line || line.startsWith("#")) continue;
    const fmt = FORMAT_LINE.exec(line);
    if (fmt) {
      if (seenEntry || format !== 1) {
        throw new ManifestError("kit-owned-paths.txt: the format line must come before every path");
      }
      format = Number(fmt[1]);
      if (format > MANIFEST_FORMAT) {
        throw new ManifestError(
          `kit-owned-paths.txt is format ${format}, newer than this CLI reads (${MANIFEST_FORMAT}): ` +
            "update the CLI first (npx @mnaimfaizy/agent-kit@latest).",
        );
      }
      continue;
    }
    seenEntry = true;
    let entry;
    const mapped = MAPPED_SHAPE.exec(line);
    if (mapped) {
      entry = { source: `skills/${mapped[1]}/`, destination: `.claude/skills/${mapped[2]}/` };
      if (
        format < 2 ||
        mapped[1] !== mapped[2] ||
        !safe(entry.source) ||
        !safe(entry.destination)
      ) {
        throw rejected(line);
      }
    } else {
      if (!safe(line) || (forDeletion && !ALLOWED_SHAPE.test(line))) throw rejected(line);
      entry = { source: line, destination: line };
    }
    if (entries.some((e) => e.destination === entry.destination)) {
      throw new ManifestError(`kit-owned-paths.txt lists ${entry.destination} twice`);
    }
    entries.push(entry);
  }
  if (entries.length === 0) throw new ManifestError("kit-owned-paths.txt lists no paths");
  return entries;
}

/**
 * The Consumer destinations alone, in manifest order.
 *
 * @param {string} text
 * @param {{ forDeletion?: boolean }} [opts]
 */
export function parseKitOwnedPaths(text, opts) {
  return parseKitOwnedManifest(text, opts).map((e) => e.destination);
}
