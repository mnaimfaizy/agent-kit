// The Factory's part of `agent-kit upgrade` (spec #500, #520), wired in by
// cli/src/upgrade.mjs. Upgrade replaces what the Kit owns: the bundle
// `.github/agent-factory/` is a Kit-owned path, so the Kit-owned step already
// replaces it whole, and every `uses:` pin of a Caller is moved to the new tag.
// What this adds is the second pin a Factory Caller holds: the version of the CLI
// it installs (`@mnaimfaizy/agent-kit@<version>`), which must be the tag's own.
//
// What upgrade never touches, and why that holds:
//   - the factory config, the risk rules, the ruleset JSON and `CODEOWNERS` are the
//     Consumer's after the first copy. They are no Kit-owned path: the parser of
//     kit-owned-paths.txt takes only a short list of shapes for deletion (ALLOWED_SHAPE),
//     so a tag that listed one is refused before anything is written. Only the two
//     pins in a Caller are rewritten, and only in `.github/workflows/factory-*.yml`.
//   - the control issue, the App and the secrets live on GitHub. Upgrade writes local
//     files only: its runner is `git` and `gh` on doctor's allowlist, and it makes no `gh`
//     call at all.
// Contract suite: scripts/factory-upgrade.test.mjs. Docs: docs/factory/upgrade.md.

import { versionForTag } from "../../tags.mjs";

/** The blueprint Callers, the only workflow files whose CLI pin upgrade moves. */
export const FACTORY_CALLER_PATH = /^\.github\/workflows\/factory-[a-z][a-z0-9-]*\.ya?ml$/;

const CLI_PIN = /(@mnaimfaizy\/agent-kit@)([0-9][0-9A-Za-z.+-]*)(?=$|[\s"'#\\])/gm;

/**
 * `text` with every `@mnaimfaizy/agent-kit@<version>` moved to `version`. Only the
 * version changes, so every other byte, the line endings included, stays.
 * @returns {{ text: string, count: number }}
 */
export function rewriteCliPins(text, version) {
  let count = 0;
  const next = String(text).replace(CLI_PIN, (all, prefix, found) => {
    if (found === version) return all;
    count++;
    return `${prefix}${version}`;
  });
  return { text: next, count };
}

/**
 * The edits of Factory Callers' CLI pins, laid over the edits upgrade already holds for their
 * `uses:` pins (one write per file, holding both).
 *
 * @param {{
 *   files: { path: string, pins: object[] }[],
 *   edits: { path: string, count: number, bytes: Buffer, cliOnly?: boolean }[],
 *   readText: (path: string) => string,
 *   newTag: string,
 * }} input
 * @returns {{ edits: object[], cli: { path: string, count: number }[] }}
 */
export function withCliPins({ files, edits, readText, newTag }) {
  const version = versionForTag(newTag);
  const byPath = new Map(edits.map((e) => [e.path, e]));
  const cli = [];
  for (const file of files) {
    if (!FACTORY_CALLER_PATH.test(file.path)) continue;
    const held = byPath.get(file.path);
    const base = held ? held.bytes.toString("utf8") : readText(file.path);
    const rewritten = rewriteCliPins(base, version);
    if (rewritten.count === 0) continue;
    cli.push({ path: file.path, count: rewritten.count });
    byPath.set(file.path, {
      path: file.path,
      count: held?.count ?? 0,
      cliOnly: held === undefined,
      bytes: Buffer.from(rewritten.text, "utf8"),
    });
  }
  // Keep the order upgrade already had, then the Callers only this step touched.
  const order = [...edits.map((e) => e.path), ...cli.map((c) => c.path)];
  return { edits: [...new Set(order)].map((p) => byPath.get(p)), cli };
}

/** The lines upgrade prints about the Factory when the checkout has one, after its examples/ diff. */
export function factoryNotes({ newTag }) {
  return [
    `The Factory blueprint (${"`.github/factory/`"} config, risk rules and ruleset, ${"`CODEOWNERS`"} lines) is yours:`,
    `upgrade left it as it was and changed only the bundle and the Callers' pins. The examples/factory/ part of the diff above is for you to apply by hand where you want it.`,
    `Nothing on GitHub was touched either: the control issue, the App and the secrets are as setup left them (${newTag}'s \`agent-kit factory setup\` is safe to run again).`,
  ];
}
