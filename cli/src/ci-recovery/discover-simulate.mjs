// Replays past runs under a proposed policy and says what recovery would have been
// allowed to do. It reads only its inputs: `effects` is a seam for the tests, and
// nothing here ever calls it, so a simulation opens no issue, creates no branch,
// makes no model call and asks for no approval.

import {
  authorise,
  MONITORING_VARIABLE,
  RECOVERY_VARIABLE,
  resolveRecoveryPolicy,
} from "./policy.mjs";

export const SIMULATED_ACTIONS = ["investigate", "suggest", "retry-job", "repair-code"];
const FAILING = new Set(["failure", "timed_out", "startup_failure"]);

function targetOf(run) {
  if (run.event === "pull_request") return { kind: "pull-request", fork: run.fork === true };
  return { kind: "branch", name: run.branch };
}

function discoveryReasons(discovery, workflow, job) {
  const found = discovery?.workflows.find((w) => w.name === workflow);
  if (!found) return [];
  const own = found.jobs.find((j) => j.name === job);
  return [...found.reasons, ...(own?.reasons ?? [])].map((r) => `${r.code}: ${r.detail}`);
}

/**
 * @param {{
 *   policy: string,
 *   repo: { defaultBranch: string, branches: string[] },
 *   runs: Array<{ id: string, workflow: string, event: "pull_request" | "push", branch?: string, fork?: boolean, conclusion: string, checks: Array<{ job: string, conclusion: string, change?: object }> }>,
 *   discovery?: ReturnType<import("./discover.mjs").discover>,
 * }} input  `policy` is the proposed file's text.
 * @param {{ effects?: object }} [options]
 */
export function simulate({ policy, repo, runs, discovery }, { effects } = {}) {
  void effects;
  // Both switches are read as on so the report shows what the policy would allow;
  // the report also says they are off in the installation.
  const hypothetical = { [MONITORING_VARIABLE]: "true", [RECOVERY_VARIABLE]: "true" };
  const resolved = resolveRecoveryPolicy({ base: policy, repo, env: hypothetical });
  const results = runs.map((run) => {
    if (!FAILING.has(run.conclusion)) {
      return { id: run.id, workflow: run.workflow, conclusion: run.conclusion, checks: [] };
    }
    const checks = run.checks
      .filter((check) => FAILING.has(check.conclusion))
      .map((check) => {
        const verdicts = {};
        for (const action of SIMULATED_ACTIONS) {
          const verdict = authorise(resolved, {
            action,
            workflow: run.workflow,
            job: check.job,
            target: targetOf(run),
            change: check.change,
          });
          verdicts[action] = {
            allowed: verdict.allowed,
            reasons: verdict.allowed
              ? []
              : [
                  ...new Set([
                    ...verdict.reasons,
                    ...discoveryReasons(discovery, run.workflow, check.job),
                  ]),
                ],
          };
        }
        return { job: check.job, verdicts };
      });
    return { id: run.id, workflow: run.workflow, conclusion: run.conclusion, checks };
  });
  return {
    mode: "dry-run",
    policyStatus: resolved.status,
    problems: resolved.problems,
    hypothetical: "monitoring and recovery are read as on; in the installation both are off",
    changes: { issues: [], branches: [], modelCalls: 0, approvalRequests: [] },
    runs: results,
  };
}
