// A plan's split, as text: the child's marker, the parent's list and the one-level
// request. Pure: no IO. A parent marked `factory:spec` closes by its native
// sub-issues, not by the list (spec.mjs). See docs/factory/split.md.

import { untrustedText } from "../checks/plan-header.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";
import { SPEC_LABEL } from "./states.mjs";

const SPLIT_CHILD_RE = new RegExp(
  `<!-- factory:note${VERSION_PATTERN} reason=split-child parent=([1-9][0-9]*) plan=([1-9][0-9]*) index=([0-9]+) -->`,
);
const SPLIT_PARENT_RE = new RegExp(
  `^<!-- factory:note${VERSION_PATTERN} reason=split plan=([1-9][0-9]*) children=([0-9]+(?:,[0-9]+)*) -->`,
);

/** The labels every child is created with. */
export const CHILD_LABELS = Object.freeze(["ready-for-agent", "factory:queued"]);

/** The start of the title of the Decision Request a sub-issue gets when its plan splits again. */
export const SPLIT_TOO_DEEP_TITLE = "splits again, and a split goes one level only";

/** The title of the same request when the sub-issue is marked `factory:spec` itself. */
export const NESTED_SPEC_TITLE = "this sub-issue is a spec, and a split goes one level only";

/** The marker of one child. */
export const renderChildMarker = ({ parent, plan, index }) =>
  `<!-- factory:note${VERSION_TOKEN} reason=split-child parent=${parent} plan=${plan} index=${index} -->`;

/** The child a body marks, or null: `{ parent, plan, index }`. Only a version this reader knows counts. */
export function parseChildMarker(body) {
  const match = SPLIT_CHILD_RE.exec(String(body ?? ""));
  if (!match) return null;
  return { parent: Number(match[1]), plan: Number(match[2]), index: Number(match[3]) };
}

/**
 * The body of a child: the split entry's summary, the entry's `allowed_paths` as a hint the
 * child's own plan may ignore, and the marker. Each child is planned on its own.
 */
export function renderChildBody({ summary, allowed_paths: paths = [], parent, plan, index }) {
  const hint = paths.length
    ? `\n\nHint from the plan of #${parent} (not a limit: this issue is planned on its own): ${paths
        .map((p) => `\`${untrustedText(p, 200).replaceAll("`", "'")}\``)
        .join(", ")}`
    : "";
  return `${untrustedText(summary, 1000)}${hint}\n\nSplit from #${parent}.\n${renderChildMarker({ parent, plan, index })}`;
}

/** The comment the engine leaves on the parent, listing its children. */
export function renderSplitComment({ plan, children }) {
  return [
    `<!-- factory:note${VERSION_TOKEN} reason=split plan=${plan} children=${children.map((c) => c.number).join(",")} -->`,
    `Plan ${plan} splits this issue into ${children.length} queued sub-issues:`,
    "",
    ...children.map((c) => `- #${c.number} ${untrustedText(c.title, 200).replace(/\s+/g, " ")}`),
    "",
    "The Factory state of this issue is removed. The Factory closes it once every one of them is merged.",
  ].join("\n");
}

/** What a split comment lists, or null when the body is none: `{ plan, children: number[] }`. */
export function parseSplitComment(body) {
  const match = SPLIT_PARENT_RE.exec(String(body ?? ""));
  if (!match) return null;
  return { plan: Number(match[1]), children: match[2].split(",").map(Number) };
}

/** The comment the engine leaves when it closes a parent. */
export const renderCloseComment = (children) =>
  `<!-- factory:note${VERSION_TOKEN} reason=split-done -->\nEvery sub-issue of this issue is merged (${children.map((n) => `#${n}`).join(", ")}), so the Factory closes it.`;

/**
 * The Decision Request that holds a sub-issue to one level: its plan splits (`count` entries),
 * or, with `spec`, it is marked as a spec itself. `marked` says the Factory made it from the
 * parent's plan; else the native link made it a sub-issue.
 */
export function splitTooDeepRequest({ issue, plan, count, attempt, parent, marked, spec }) {
  const origin = `${marked ? "came from the plan of" : "is a sub-issue of"} #${parent}`;
  const asked = spec
    ? {
        title: NESTED_SPEC_TITLE,
        intro: `#${issue} is a sub-issue of #${parent} and carries \`${SPEC_LABEL}\`. The Factory splits one level deep only, so it is not entered as a spec and is held here. Plan it as one task, or take it apart yourself.`,
        options: [
          `Plan it again as one task: remove \`${SPEC_LABEL}\`, move any sub-issues of its own elsewhere, and say what to keep out of scope. It is planned with your answer as the feedback.`,
          `Split it yourself: create the pieces as sub-issues of #${parent}, then withdraw this one.`,
        ],
        recommendation: "1, if one change can still be reviewed whole; otherwise 2.",
        evidence: `#${issue} carries \`${SPEC_LABEL}\`, and it ${origin}.`,
      }
    : {
        title: `plan ${plan} ${SPLIT_TOO_DEEP_TITLE}`,
        intro: `#${issue} is itself a sub-issue of #${parent}, and plan ${plan} splits it into ${count} more. The Factory splits one level deep only, so it is not split again and is held here. Plan it again as one task, or take it apart yourself.`,
        options: [
          "Plan it again as one task: say what to keep out of scope, and it is planned with your answer as the feedback.",
          "Split it yourself: create the pieces as issues, then withdraw this one.",
        ],
        recommendation:
          "1, if one change can still be reviewed whole; otherwise 2, with the pieces as sub-issues.",
        evidence: `Plan ${plan} lists ${count} split entries, and #${issue} ${origin}.`,
      };
  const { title, intro, ...question } = asked;
  return {
    attempt,
    plan,
    kinds: ["questions"],
    title,
    intro,
    questions: [{ question: "How should this sub-issue go on?", ...question }],
  };
}
