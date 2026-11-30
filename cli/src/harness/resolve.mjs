// Which harness a Stage runs on (ADR 0022): `--harness`, else the Stage's
// `AGENT_KIT_<STAGE>_HARNESS`, else `AGENT_KIT_HARNESS`, else Claude Code. An
// unknown name is refused before anything runs, with the names there are; so
// is a harness this version has no adapter for, and, on a security Stage, one
// the model proxy cannot front (ADR 0023).

import { ADAPTERS, DEFAULT_HARNESS } from "./adapters.mjs";
import { SECURITY_STAGES } from "./support-levels.mjs";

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
  if (!Object.hasOwn(ADAPTERS, harness)) {
    return {
      refused: `${from} names a harness with no adapter in this version: the Stage runs on ${Object.keys(ADAPTERS).join(" and ")}.`,
    };
  }
  return found;
}
