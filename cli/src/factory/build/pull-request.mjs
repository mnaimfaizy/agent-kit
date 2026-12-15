// The build Stage's pull request (spec #500, Building). The text is the kit's,
// in the one body shape every pull request has (ADR 0050): `Closes #<issue>`
// under Issues, so the merge closes the task's issue, and the builder's own
// title and body as untrusted text, capped, with mentions, references and
// closing keywords made inert, quoted under Changes so none of it can add a
// section or swallow one. Pure text here; the runner (cli/src/pull-request/)
// is what opens it. Contract suite: scripts/factory-build-pull-request.test.mjs.

import { renderRulingsBlock } from "../outbox/rulings.mjs";
import { PR_REVERSIBLE_NOT_ASSESSED, renderPullRequestBody } from "../../pull-request/body.mjs";

export const PR_TITLE_CAP = 200;
export const PR_BODY_CAP = 20_000;

/**
 * The agent's text made inert on GitHub: no mention notifies, no issue
 * reference or closing keyword links or closes anything, no HTML comment can
 * pass for one of the kit's markers, and no image or HTML tag renders.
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
      // GitHub fetches an image's URL for whoever views the page.
      .replace(/!(?=\[)/g, `!${gap}`)
      // A tag would close the quote the body sits in, or fold away what follows.
      .replace(/<(?=[A-Za-z/!?])/g, `<${gap}`)
  );
}

const cappedText = (text, max) =>
  text.length > max ? `${text.slice(0, max)}\n\n_(truncated by agent-kit)_` : text;

const quoted = (text) =>
  text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

/**
 * With the Orchestrate engine's factory mode, `rulings` are the Chief of Staff's
 * checked Rulings: the engine renders them into a trusted block under Decisions,
 * and the builder's own text can never carry one (a `<!--` of its own is
 * defused). The review Stage holds each Ruling against its evidence.
 * @param {{ issue: number, result: { title: string, body: string }, rulings?: Array<object> }} input
 * @returns {{ title: string, body: string }}
 */
export function factoryPullRequestText({ issue, result, rulings = [] }) {
  // The block's own heading would read as a section of the body.
  const decisions = renderRulingsBlock(rulings).replace("\n## Rulings\n", "\n");
  const line = neutralisePullRequestText(result.title)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PR_TITLE_CAP);
  return {
    title: line || `Build the verified plan for #${issue}`,
    body: renderPullRequestBody({
      why: `Issue #${issue} has a verified plan, and this pull request builds it.`,
      summary:
        "The Factory's build Stage built the plan. What changed is the builder's own account, quoted under Changes.",
      changes: [
        "Written by agent-kit:",
        "",
        "- Opened by the Factory's build Stage, in a trusted job. The builder held no GitHub credential and pushed nothing.",
        "- Its commits were validated before the push: no workflow file, local action or protected path, no merge, symbolic link or submodule, and every path inside the plan's Allowed paths.",
        "",
        "### The builder's description",
        "",
        "_The quote below is the builder's own text, not checked by agent-kit._",
        "",
        quoted(cappedText(neutralisePullRequestText(result.body), PR_BODY_CAP)),
      ].join("\n"),
      issues: `Closes #${issue}`,
      decisions,
      testPlan: [
        "- This pull request's CI is the build Stage's check. Review, QA and security come next, each as its own Stage.",
        "- Anything the builder's description says it ran is not checked by agent-kit.",
      ].join("\n"),
      mergeRisk: PR_REVERSIBLE_NOT_ASSESSED,
    }),
  };
}
