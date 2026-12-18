// The Decision Request of a task a person stopped with `/agent stop`. Pure: no IO. Its kind is
// `attempts`, so a re-queue plans again and no answer approves an earlier plan.

import { stateLabel } from "../sweep/states.mjs";
import { renderDecisionRequest } from "./request.mjs";

/**
 * @param {{ attempt?: number, plan: number }} input
 * @returns {string}
 */
export function stoppedRequest({ attempt = 1, plan }) {
  return renderDecisionRequest({
    attempt,
    plan,
    kinds: ["attempts"],
    title: "A person stopped this task",
    intro: `A person with write access replied \`/agent stop\`, so the Factory cancelled the Stage that was running, counted no Attempt and moved the task to ${stateLabel("needs-decision")}. The work done so far is kept.`,
    questions: [
      {
        question: "Should the Factory plan and build this task again?",
        options: [
          "Yes: the task is queued again and the plan Stage runs again.",
          "No: I will take it over, or withdraw the task.",
        ],
        recommendation: "2, if you stopped it to take over the work.",
        evidence: "The `/agent stop` reply on this issue.",
      },
    ],
  });
}
