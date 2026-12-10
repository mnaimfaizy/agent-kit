// The trusted verdict of a pull-request audit on the Orchestrate engine (ADR 0055): the same
// script the reusable workflow runs, with implement's protected-path list it imports, read
// from the default branch and loaded in the engine's process. A repository whose default
// branch does not hold all three audits as before: no Fix pass, and any finding holds.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The verdict's files, the script first. All are under Kit-owned paths. */
export const FIX_VERDICT_FILES = Object.freeze([
  ".github/agent-runtime/security-fix.mjs",
  ".github/agent-runtime/implement-publish.mjs",
  ".github/agent-review-response/review-response.mjs",
]);

/**
 * @param {(path: string) => string} readTrusted  a file of the default branch; throws when absent
 * @param {string} dir  the run's private folder
 * @returns {Promise<Function | null>} the script's `auditResult`, or null without it
 */
export async function loadFixVerdict(readTrusted, dir) {
  try {
    const root = mkdtempSync(join(dir, "fix-verdict-"));
    for (const path of FIX_VERDICT_FILES) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, readTrusted(path));
    }
    const script = await import(pathToFileURL(join(root, FIX_VERDICT_FILES[0])).href);
    return typeof script.auditResult === "function" ? script.auditResult : null;
  } catch {
    return null;
  }
}
