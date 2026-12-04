// The build Stage's pull request (spec #500, Building), opened by the publish
// job's trusted step with the Consumer's App token: that is what starts CI
// without approval. The text is the kit's: `Closes #<issue>` leads, so the
// merge closes the task's issue, and the builder's own title and body follow as
// untrusted text, capped, with mentions, references and closing keywords of
// the builder's made inert. Pure text here; the opener below is the one call
// with the token. Contract suite: scripts/factory-build-pull-request.test.mjs.

import { renderRulingsBlock } from "../outbox/rulings.mjs";

export const PR_TITLE_CAP = 200;
export const PR_BODY_CAP = 20_000;

/**
 * The agent's text made inert on GitHub: no mention notifies, no issue
 * reference or closing keyword links or closes anything, and no HTML comment
 * can pass for one of the kit's markers.
 */
export function neutralisePullRequestText(text) {
  const gap = "​";
  return (
    String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      // An entity would spell any of the characters below.
      .replace(/&(?=#|commat;|num;)/gi, "&amp;")
      .replace(/@(?=[A-Za-z0-9])/g, `@${gap}`)
      .replace(/#(?=[0-9])/g, `#${gap}`)
      .replace(/\b(GH-)(?=[0-9])/gi, `$1${gap}`)
      .replace(/\/(issues|pull|discussions)\/(?=[0-9])/gi, `/$1/${gap}`)
      .replace(/<!--/g, "&lt;!--")
  );
}

const cappedText = (text, max) =>
  text.length > max ? `${text.slice(0, max)}\n\n_(truncated by agent-kit)_` : text;

/**
 * With the Orchestrate engine's factory mode, `rulings` are the Chief of Staff's
 * checked Rulings: the engine renders them into a trusted block right after
 * `Closes #<issue>`, and the builder's own text can never carry one (a `<!--`
 * of its own is defused). The review Stage holds each Ruling against its evidence.
 * @param {{ issue: number, result: { title: string, body: string }, rulings?: Array<object> }} input
 * @returns {{ title: string, body: string }}
 */
export function factoryPullRequestText({ issue, result, rulings = [] }) {
  const block = renderRulingsBlock(rulings);
  const line = neutralisePullRequestText(result.title)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PR_TITLE_CAP);
  return {
    title: line || `Build the verified plan for #${issue}`,
    body: [
      `Closes #${issue}`,
      "",
      ...(block ? [block, ""] : []),
      "## Contract notes",
      "",
      "Written by agent-kit:",
      "",
      "- Opened by the Factory's build Stage, in a trusted job. The builder held no GitHub credential and pushed nothing.",
      "- Its commits were validated before the push: no workflow file, local action or protected path, no merge, symbolic link or submodule, and every path inside the plan's Allowed paths.",
      "- This pull request's CI is the build Stage's check. Review, QA and security come next, each as its own Stage.",
      "",
      "## The builder's description",
      "",
      "_Everything below is the builder's own text, not checked by agent-kit._",
      "",
      cappedText(neutralisePullRequestText(result.body), PR_BODY_CAP),
      "",
    ].join("\n"),
  };
}
