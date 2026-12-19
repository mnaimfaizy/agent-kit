// Which harness a Stage runs on (ADR 0022): `--harness`, else the Stage's
// `AGENT_KIT_<STAGE>_HARNESS`, else `AGENT_KIT_HARNESS`, else Claude Code. An
// unknown name is refused before anything runs, with the names there are; so
// is a harness this version has no adapter for, and, on a security Stage, one
// the model proxy cannot front (ADR 0023). A Custom harness, `custom:<name>`,
// is then loaded from the trusted commit (ADR 0027).

import { firstLine } from "../exec.mjs";
import { detectDefaultBranch } from "../init.mjs";
import { CLI_VERSION } from "../tags.mjs";
import { ADAPTERS, DEFAULT_HARNESS } from "./adapters.mjs";
import { isCustom } from "./custom/registry.mjs";
import { loadCustomFile } from "./custom.mjs";
import { providerOf } from "./opencode.mjs";
import { SECURITY_STAGES, STAGES } from "./support-levels.mjs";

/** Every harness the kit names; `custom:<name>` names a Custom harness beside them. */
export const HARNESS_NAMES = Object.freeze([
  "claude-code",
  "codex",
  "gemini",
  "antigravity",
  "opencode",
  "cursor",
]);

const CUSTOM = /^custom:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** opencode 1.x by its package, `opencode-ai`, or by its version. */
const OPENCODE_1 = /^opencode(-ai(@.*)?|[@-]v?1(\.[0-9x.]*)?)$/;
const OPENCODE_1_DOCS_URL = `https://github.com/mnaimfaizy/agent-kit/blob/v${CLI_VERSION}/docs/harnesses.md#opencode-1x`;

/**
 * @param {{ stage: string, flag?: string, env?: Record<string, string | undefined> }} opts
 *   `stage` is the Stage's name, such as `deep-scan`. `flag` is `--harness`'s
 *   value, undefined when it was not given. An empty variable is an unset one.
 * @returns {{ harness: string, from: string } | { refused: string, unknown?: true }}
 *   `from` is where the name came from; `unknown` marks a name that is no
 *   harness at all. The refused value is never repeated.
 */
export function resolveHarness({ stage, flag, env = {} }) {
  const own = `AGENT_KIT_${stage.toUpperCase().replace(/-/g, "_")}_HARNESS`;
  const found =
    flag !== undefined
      ? { harness: flag, from: "--harness" }
      : [own, "AGENT_KIT_HARNESS"]
          .filter((name) => env[name])
          .map((name) => ({ harness: env[name], from: name }))[0];
  if (found === undefined) return { harness: DEFAULT_HARNESS, from: "the default" };
  const { harness, from } = found;
  if (OPENCODE_1.test(harness)) {
    return {
      refused: `${from} names opencode 1.x (opencode-ai), which the kit does not run: its opencode harness is 2.x (@opencode/cli), named opencode. Keep 1.x by describing it as a Custom harness: ${OPENCODE_1_DOCS_URL}`,
      unknown: true,
    };
  }
  if (!HARNESS_NAMES.includes(harness) && !CUSTOM.test(harness)) {
    return {
      refused: `${from} names no known harness: it is one of ${HARNESS_NAMES.join(", ")} or custom:<name>.`,
      unknown: true,
    };
  }
  if (harness === "cursor" && SECURITY_STAGES.includes(stage)) {
    const runs = stage === "deep-scan" ? "Deep scan" : "static security audit";
    return {
      refused: `${from} names Cursor CLI, which the model proxy cannot front, so it runs no ${runs}: its key would have to sit in the sandbox, and its spend could not be capped.`,
    };
  }
  if (harness === "cursor" && stage === "review-response") {
    return {
      refused: `${from} names Cursor CLI, which runs no Review response: that Stage runs pull request code beside the key, and Cursor CLI's key sits in the sandbox (ADR 0025).`,
    };
  }
  if (harness === "cursor" && stage === "resolve") {
    return {
      refused: `${from} names Cursor CLI, which runs no Conflict resolution: that Stage runs the branch's code beside the key, and Cursor CLI's key sits in the sandbox (ADR 0025).`,
    };
  }
  if (harness === "cursor" && stage === "ci-repair") {
    return {
      refused: `${from} names Cursor CLI, which runs no CI repair: that Stage runs the branch's code beside the key, and Cursor CLI's key sits in the sandbox (ADR 0025).`,
    };
  }
  if (harness === "opencode" && stage !== "deep-scan") {
    return {
      refused: `${from} names opencode, which this version runs on the Deep scan alone.`,
    };
  }
  if (!isCustom(harness) && !Object.hasOwn(ADAPTERS, harness)) {
    return {
      refused: `${from} names a harness with no adapter in this version: the Stage runs on ${Object.keys(ADAPTERS).join(" and ")}.`,
    };
  }
  return found;
}

/**
 * Why `harness` cannot run a Stage on `model`, or null. On opencode the model
 * picks the provider, which needs a model proxy profile (ADR 0023). The
 * refused value is never repeated.
 * @param {string} harness
 * @param {string} [model]
 * @returns {string | null}
 */
export function modelRefusal(harness, model) {
  if (harness !== "opencode") return null;
  const chosen = providerOf(model);
  return "refused" in chosen ? chosen.refused : null;
}

/**
 * Make `harness` ready to run: a Custom harness's file is read from the
 * trusted commit, the one `trustedRef` names, else the default branch's tip as
 * this checkout has it, and never from the checkout under review. A built-in
 * harness needs nothing.
 * @param {{
 *   harness: string,
 *   runner: import("../exec.mjs").Runner,
 *   cwd: string,
 *   trustedRef?: string,
 *   defaultBranch?: string,
 *   flags?: string[],
 * }} opts `flags` are the caller's own options that name where to read from,
 *   for a refusal to advise.
 * @returns {{ refused?: string[] } | { text: string, commit: string, at: string }}
 *   For a Custom harness that loaded, the file's text and the commit it is
 *   from; for a built-in one, nothing.
 */
export function loadHarness({ harness, runner, cwd, trustedRef, defaultBranch, flags = [] }) {
  if (!isCustom(harness)) return {};
  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status !== 0) {
    return {
      refused: [
        top.status === null
          ? `Could not run git: ${firstLine(top.stderr)}`
          : `${cwd} is not a git repository; ${harness} is read from its trusted commit.`,
      ],
    };
  }
  const root = top.stdout.trim();
  const branch = trustedRef ?? defaultBranch ?? detectDefaultBranch(runner, root);
  const ref = trustedRef === undefined ? `refs/heads/${branch}` : trustedRef;
  const found = runner("git", [
    "-C",
    root,
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  if (found.status !== 0) {
    return {
      refused: [
        trustedRef === undefined
          ? `No local branch ${branch} (the default branch) to read ${harness} from: create or fetch it${flags.length ? `, or pass ${flags.join(" or ")}` : ""}.`
          : `The trusted ref ${trustedRef} is not a commit this checkout has: fetch it, or leave it out.`,
      ],
    };
  }
  const commit = found.stdout.trim();
  const at = `${branch} (${commit.slice(0, 12)})`;
  const loaded = loadCustomFile({ harness, runner, root, commit, at, stages: STAGES });
  return "refused" in loaded ? { refused: loaded.refused } : { text: loaded.text, commit, at };
}
