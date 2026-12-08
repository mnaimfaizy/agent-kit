// The QA Stage's decision, with no agent (ADR 0048): a pure function from what
// the trusted step read to a verdict, the one thing the report is written from.
//
//   { kind: "none-needed" }       no manual QA is needed;
//   { kind: "held", text }        a person must review: `text` is the plan's `qa`
//                                 sentence, with the reason when the path rule held it.
//
// "No manual QA needed" takes two things to agree: the latest valid plan says
// `qa: none`, and the maintainer's path rule (`qa.app_paths` in the factory
// config on the default branch, a Guarded path) finds no app path in the pull
// request's final diff. Anything else is held, and a rule that is missing or
// unreadable means an app path was touched. The decision never fails QA and
// never passes QA it did not run: a held report is how QA asks for a person.
//
// This is the seam a later headless `qa-plan` or `manual-qa` on a QA Stack
// replaces: it hands the renderer (report.mjs) and the post (command.mjs) a
// verdict, and nothing after the verdict changes. Fixtures:
// scripts/fixtures/factory/qa/decide/; suite: scripts/factory-qa-declare.test.mjs.

import { pathMatchesGlob } from "../plan/risk.mjs";

/** The Place a held item is tagged with: a default Place that holds a merge (`DEFAULT_HOLDS`, held to it by a test). */
export const QA_PLACE = "local";

/** The path-rule key of the factory config: a list of globs, the app paths. */
export const QA_RULE_KEY = "qa.app_paths";

const qaOneLine = (text) => String(text).replace(/\s+/g, " ").trim();

/** Whether a plan's `qa` sentence says no QA: `none` alone, or `none` then a non-word character. */
export const planSaysNoQa = (text) =>
  typeof text === "string" && /^none(?![A-Za-z0-9])/i.test(text.trim());

const qaIsObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The app-path rule of the factory config's text. `value` is the list of globs,
 * or null when the rule is missing or wrong, which the decision reads as "an
 * app path was touched" (fail closed). An empty list is the maintainer's word
 * that no path is an app path.
 * @param {string | null | undefined | symbol} text the config file's text; null when it is missing
 * @returns {{ value: string[] | null, problem: string | null }}
 */
export function qaAppPathsFromConfig(text) {
  const missing = (why) => ({ value: null, problem: `${QA_RULE_KEY} ${why}` });
  if (typeof text !== "string") return missing("cannot be read: the factory config is missing");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return missing("cannot be read: the factory config is not JSON");
  }
  if (!qaIsObject(data) || !qaIsObject(data.qa) || !("app_paths" in data.qa)) {
    return missing("is not set in the factory config");
  }
  const paths = data.qa.app_paths;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && p.trim() !== "")) {
    return missing("is not a list of path globs");
  }
  return { value: paths, problem: null };
}

/**
 * @param {{ planQa: string | null, changedPaths: string[], appPaths: string[] | null }} input
 *   `planQa`: the `qa` sentence of the latest valid engine-authored plan, null when there is none.
 *   `changedPaths`: every path of the pull request's final diff (a rename lists both names).
 *   `appPaths`: the maintainer's rule, null when the factory config has none.
 * @returns {{ kind: "none-needed" } | { kind: "held", text: string }}
 */
export function decideQa({ planQa, changedPaths, appPaths }) {
  const sentence = typeof planQa === "string" ? qaOneLine(planQa) : "";
  if (!sentence)
    return { kind: "held", text: "no valid plan comment to read, so QA needs a person" };
  if (!planSaysNoQa(sentence)) return { kind: "held", text: sentence };
  if (appPaths === null) {
    return {
      kind: "held",
      text: `${sentence} (held: the factory config has no QA path rule, so every path counts as an app path)`,
    };
  }
  const touched = changedPaths.find((path) => appPaths.some((glob) => pathMatchesGlob(glob, path)));
  if (touched !== undefined) {
    return { kind: "held", text: `${sentence} (held: the diff touches an app path, ${touched})` };
  }
  return { kind: "none-needed" };
}
