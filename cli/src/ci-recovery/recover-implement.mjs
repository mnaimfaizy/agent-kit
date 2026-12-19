import { resolvePolicy } from "./policy.mjs";
import { planRecovery } from "./recover.mjs";

/**
 * What the implement Stage's verify failure asks recovery, before any pull request exists. The
 * policy is resolved here from the process environment, so a run where
 * `AGENT_KIT_CI_RECOVERY_ENABLED` is not true gets "none", and the owner is the issue's
 * implementation record, never read from a branch name.
 * @param {{ env: Record<string, string | undefined>, policyText: string | null, repo: { defaultBranch: string, branches: string[] }, workflow: string, issue: number, head: string, observed: object, state?: object, limits?: Record<string, number> }} input
 */
export function implementRecoveryPlan({ env, policyText, repo, issue, head, ...rest }) {
  return planRecovery({
    ...rest,
    policy: resolvePolicy({ base: policyText, repo, env }),
    owner: { kind: "implementation", id: `issue-${issue}`, source: "trusted-record" },
    target: { pr: null },
    live: { head },
  });
}
