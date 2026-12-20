import { resolveRecoveryPolicy } from "./policy.mjs";
import { emptyRecovery, limitsLeft } from "./recover.mjs";
import { implementRecoveryPlan } from "./recover-implement.mjs";

export const PLAN_REPORT_VERSION = 1;

const COMMIT_SHA = /^[0-9a-f]{40}$/;

// The one failure this report can name: verify's commands failed, and nothing yet reads what broke.
const verifyFailure = {
  id: "verify",
  job: "verify",
  category: "unknown",
  origin: "unknown",
  paths: [],
};

export const planMarker = ({ issue, head }) =>
  `<!-- ci-recovery:plan v=${PLAN_REPORT_VERSION} issue=${issue} head=${head} -->`;

// A policy problem quotes the trusted file's own words: keep it to one short printable line.
const oneLine = (text) =>
  String(text)
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/[`<>]/g, "'")
    .slice(0, 160);

/**
 * What recovery would do after a failed verify, as the issue comment's text. It carries no log
 * text and never says a repair would run: the failure's category, origin and paths are unknown.
 * `post` is false when there is nothing true to report: recovery is off, or the run kind is
 * not `implementation`.
 * @param {{ env: Record<string, string | undefined>, policyText: string | null, repo: { defaultBranch: string, branches: string[] }, workflow: string, runKind: string, issue: number, head: string }} input
 */
export function buildPlanReport({ env, policyText, repo, workflow, runKind, issue, head }) {
  const plan = implementRecoveryPlan({
    env,
    policyText,
    repo,
    workflow,
    runKind,
    issue,
    head,
    observed: { head, ci: "failed", failures: [verifyFailure] },
  });
  const marker = planMarker({ issue, head });
  if (runKind !== "implementation" || plan.code === "recovery-not-enabled")
    return { plan, marker, body: null, post: false };

  const resolved = resolveRecoveryPolicy({ base: policyText, repo, env });
  const selected = resolved.policy?.workflows.includes(workflow) === true;
  const left = limitsLeft(emptyRecovery(), { head: COMMIT_SHA.test(head) ? head : "" });
  const policyLine = resolved.problems.length
    ? `${resolved.status} (${oneLine(resolved.problems[0])})`
    : resolved.status;
  const answer = plan.code ? `${plan.action} (${plan.code})` : plan.action;
  const body = [
    marker,
    `**CI recovery plan for the failed verify of ${head.slice(0, 12)}**`,
    "",
    "This is a report only. No agent ran, nothing was pushed and no recovery record was written.",
    "",
    `- Recovery enabled: ${resolved.enablement.recovery ? "yes" : "no"}`,
    `- Policy: ${policyLine}`,
    `- Workflow ${oneLine(workflow)} selected: ${selected ? "yes" : "no"}`,
    `- Run kind: ${runKind}, accepted`,
    `- Owner: ${runKind} issue-${issue}`,
    `- Rounds left: ${left["per-push"]} per push, ${left["per-pull-request"]} per pull request`,
    "- Stop state: none (no recovery state is stored yet, so none is read)",
    `- Adapter answer for the failed verify: ${answer}`,
    "",
    "The failure's category, origin and paths are unknown: nothing yet reads which files the verify commands broke.",
    "",
  ].join("\n");
  return { plan, marker, body, post: true };
}
