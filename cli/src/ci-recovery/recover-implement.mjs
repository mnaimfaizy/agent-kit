import { resolveRecoveryPolicy } from "./policy.mjs";
import { planRecovery } from "./recover.mjs";

const OWNERS = new Map([
  ["implementation", "implementation"],
  ["factory", "factory-task"],
]);

/**
 * What the implement Stage's verify failure asks recovery, before any pull request exists. The
 * policy is resolved here from the process environment, so a run where
 * `AGENT_KIT_CI_RECOVERY_ENABLED` is not true gets "none". `runKind` is the trusted run's own
 * kind ("implementation" or "factory"): a Factory run is the Dispatcher's, and a kind that is
 * missing or unknown is refused, never taken for an implementation.
 * @param {{ env: Record<string, string | undefined>, policyText: string | null, repo: { defaultBranch: string, branches: string[] }, workflow: string, runKind: string, issue: number, head: string, observed: object, state?: object, limits?: Record<string, number> }} input
 */
export function implementRecoveryPlan({ env, policyText, repo, runKind, issue, head, ...rest }) {
  const kind = typeof runKind === "string" ? OWNERS.get(runKind) : undefined;
  if (kind === undefined)
    return {
      action: "refuse",
      code: "run-kind-unreadable",
      reasons: ["run-kind-unreadable"],
      state: null,
    };
  return planRecovery({
    ...rest,
    policy: resolveRecoveryPolicy({ base: policyText, repo, env }),
    owner: { kind, id: `issue-${issue}`, source: "trusted-record" },
    target: { pr: null, issue },
    live: { head },
  });
}
