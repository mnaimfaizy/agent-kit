// The Decision Request of a task that reached `max_resolutions` (#829): it conflicts
// again, and a person decides whether the Factory keeps resolving, plans the task again,
// or the person withdraws it. Pure: no IO. Every word is the Kit's own, and goes through
// the shared renderer like any other request.

import { stateLabel } from "../sweep/states.mjs";
import { renderDecisionRequest } from "./request.mjs";

/**
 * @param {{ attempt: number, plan: number, pull: number, head: string, used: number, max: number }} input
 *   `used` is the successful resolutions counted against the limit `max`.
 * @returns {string}
 */
export function renderResolutionsRequest({ attempt, plan, pull, head, used, max }) {
  const times = `${used} ${used === 1 ? "resolution" : "resolutions"}`;
  return renderDecisionRequest({
    attempt,
    plan,
    kinds: ["resolutions"],
    title: "The Factory stopped after repeated conflict resolutions",
    intro: `Pull request #${pull} conflicts with its base again, and this task has had ${times}, the limit (max_resolutions is ${max}). No resolve Stage started. The task is moved to ${stateLabel("needs-decision")} so that it does not keep conflicting. To withdraw it, remove its factory label instead of answering.`,
    questions: [
      {
        question: "Should the Factory keep resolving this task's conflicts?",
        options: [
          "Yes: queue the task and the conflict is resolved. The count of resolutions starts again.",
          "No: queue the task and the plan Stage runs again.",
        ],
        recommendation: "1, unless the base has changed so much that the plan no longer fits.",
        evidence: `Successful resolutions counted: ${used}. Pull request #${pull} conflicts at ${head.slice(0, 7)}.`,
      },
    ],
  });
}
