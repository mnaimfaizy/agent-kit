// What a plan needs a person for (spec #500, Contracts and the state table):
// the planner's own questions, `plan_approval`, and drafted acceptance criteria
// for an issue that has none. Pure: no IO. The sweep posts what this returns as
// one Decision Request (request.mjs).

import { RISKS } from "../checks/plan-header.mjs";

/** `plan_approval`: the lowest Risk tier whose plans wait for a person; `none` holds none. */
export const PLAN_APPROVALS = Object.freeze(["none", "low", "medium", "high"]);
export const DEFAULT_PLAN_APPROVAL = "high";

/** Stands for a config file that exists and could not be read. */
export const UNREADABLE = Symbol("unreadable factory config");

/** The question a held plan asks. */
export const APPROVAL_QUESTION = "Build this plan?";

/**
 * `plan_approval` from the factory config's text. A missing file or key is the
 * default; a file that is not JSON, or a value that is not a tier, holds every
 * plan (`low`) and says why in `problem`, so a typo never loosens the hold.
 * @returns {{ value: string, problem?: string }}
 */
export function planApprovalFromConfig(text) {
  if (text === null || text === undefined) return { value: DEFAULT_PLAN_APPROVAL };
  if (text === UNREADABLE) return { value: "low", problem: "the factory config could not be read" };
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return { value: "low", problem: "the factory config is not JSON" };
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { value: "low", problem: "the factory config is not an object" };
  }
  if (!("plan_approval" in data)) return { value: DEFAULT_PLAN_APPROVAL };
  if (!PLAN_APPROVALS.includes(data.plan_approval)) {
    return {
      value: "low",
      problem: `plan_approval is ${JSON.stringify(data.plan_approval)}, not one of ${PLAN_APPROVALS.join(", ")}`,
    };
  }
  return { value: data.plan_approval };
}

/** Whether a plan of Risk tier `risk` waits for approval under `planApproval`. */
export function planHeld(risk, planApproval) {
  if (planApproval === "none") return false;
  const floor = RISKS.indexOf(planApproval);
  const at = RISKS.indexOf(risk);
  return floor !== -1 && at !== -1 && at >= floor;
}

/** The question a Spec plan's breakdown asks. */
export const SPEC_APPROVAL_QUESTION = "Create these sub-issues?";

/** The most characters of evidence a breakdown's question shows; a larger one is cut, and says so. */
export const BREAKDOWN_CAP = 30000;

/** A Spec plan's whole breakdown as text: each sub-issue, its edges, its paths and its summary. */
export function renderBreakdown(split) {
  return split
    .map((e, i) =>
      [
        `#### ${i + 1}. ${e.title}`,
        `Blocked by: ${e.blocked_by?.length ? e.blocked_by.map((b) => `"${b}"`).join(", ") : "none"}`,
        `Allowed paths (a hint): ${e.allowed_paths.map((p) => `\`${p}\``).join(", ")}`,
        "",
        e.summary,
      ].join("\n"),
    )
    .join("\n\n");
}

/** The breakdown's evidence, which says so when the cap cut it: the plan comment holds all of it. */
function specEvidence(planNumber, split) {
  const lead = (what) =>
    `Plan ${planNumber} (a Spec plan): ${what}, ${split.length} sub-issues, always held for you whatever plan_approval is.\n\n`;
  const breakdown = renderBreakdown(split);
  const whole = lead("the whole breakdown") + breakdown;
  if (whole.length <= BREAKDOWN_CAP) return whole;
  return (
    lead(`the breakdown, cut at ${BREAKDOWN_CAP} characters (the plan comment holds all of it)`) +
    breakdown
  );
}

const bullets = (items) => items.map((c) => `- ${c}`).join("\n");

/**
 * The Decision Request a valid plan calls for, or null. The planner's questions
 * come first and alone: answers change the plan, so approval waits for the next
 * one. Otherwise approval (Q1) and drafted criteria (next) share one request.
 * @param {{ header: object, planNumber: number, planApproval: string, criteria: string[] | null }} input
 *   `criteria`: the issue's acceptance criteria, or null when the issue was not read
 *   `specPlan`: a Spec plan always asks for approval of its breakdown, whatever `planApproval`
 *   is, and asks for no drafted criteria: it is never built
 */
export function decisionForPlan({ header, planNumber, planApproval, criteria, specPlan = false }) {
  if (header.questions?.length) {
    return {
      kinds: ["questions"],
      title: `plan ${planNumber} needs your answers`,
      intro: `The planner could not finish plan ${planNumber} without these answers. The task plans again with them once you set it to queued.`,
      questions: header.questions,
    };
  }
  const questions = [];
  const kinds = [];
  if (specPlan) {
    kinds.push("approval");
    questions.push({
      question: SPEC_APPROVAL_QUESTION,
      options: [
        `Yes: create these ${header.split.length} sub-issues and their blocked-by edges.`,
        "No: plan again, with my answer as the feedback.",
      ],
      recommendation:
        "Yes, if every sub-issue is the right size and its acceptance criteria and blocked-by edges are what you want built.",
      evidence: specEvidence(planNumber, header.split),
      evidenceCap: BREAKDOWN_CAP,
    });
  } else if (planHeld(header.risk, planApproval)) {
    kinds.push("approval");
    questions.push({
      question: APPROVAL_QUESTION,
      options: ["Yes: build it as planned.", "No: plan again, with my answer as the feedback."],
      recommendation: "Yes, if the Allowed paths and the test plan are what you want built.",
      evidence: `Plan ${planNumber}: risk ${header.risk} (${header.risk_reason}), size ${header.size}, held because plan_approval is ${planApproval}.\nAllowed paths:\n${bullets(header.allowed_paths.map((p) => `\`${p}\``))}`,
    });
  }
  if (!specPlan && criteria !== null && criteria.length === 0) {
    kinds.push("criteria");
    questions.push({
      question: "The issue lists no acceptance criteria. Use these drafted ones?",
      options: ["Yes: use them.", "No: plan again, with my criteria in the answer."],
      recommendation: "Yes, if they say what done means for this issue.",
      evidence: `Drafted from plan ${planNumber}'s test plan:\n${bullets(header.test_plan.map((e) => e.criterion)) || "- none"}`,
    });
  }
  if (!questions.length) return null;
  return {
    kinds,
    title: `plan ${planNumber} waits for you`,
    intro: specPlan
      ? `Plan ${planNumber} breaks this spec into sub-issues and the Factory is holding it. Answer Q1; the sub-issues are created once you set it to queued.`
      : `Plan ${planNumber} is ready and the Factory is holding it. Answer ${questions.length === 1 ? "Q1" : "each question"}; the task builds once you set it to queued.`,
    questions,
  };
}
