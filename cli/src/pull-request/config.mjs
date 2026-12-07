// The per-repository pull request config (ADR 0050),
// `.github/agent-kit/pull-request.yml`: the labels a pull request may carry and
// the changes a revert does not undo. With no file, no label is allowed.

import { isMapping, parseYamlSubset } from "../yaml-subset.mjs";

export const PR_CONFIG_PATH = ".github/agent-kit/pull-request.yml";
const PR_CONFIG_KEYS = ["labels", "irreversible"];

/**
 * @param {string | null} text the file's text, or null when there is none
 * @returns {{ labels: string[], irreversible: string[] }}
 */
export function parsePullRequestConfig(text) {
  const config = { labels: [], irreversible: [] };
  if (text === null) return config;
  const problems = [];
  const data = parseYamlSubset(text, { problems });
  if (problems.length) throw new Error(`${PR_CONFIG_PATH}: ${problems[0]}`);
  if (!isMapping(data)) return config;
  for (const [key, value] of Object.entries(data)) {
    if (!PR_CONFIG_KEYS.includes(key)) {
      throw new Error(
        `${PR_CONFIG_PATH}: unknown key ${JSON.stringify(key)}; the keys are labels and irreversible`,
      );
    }
    if (value === null || value === "[]") continue;
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v !== "")) {
      throw new Error(
        `${PR_CONFIG_PATH}: ${key} is a list of strings, one "- " item a line (quote one holding ": ")`,
      );
    }
    config[key] = value;
  }
  return config;
}
