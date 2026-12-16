---
status: accepted
---

# A CI incident follows the affected branch until verification

Several runs can expose one defect, and two failures on the same branch can need different owners and fixes. Track each distinct failure independently. Merging a Corrective pull request leaves the incident open until the affected check passes on the current commit of the affected branch.

## Choose what to monitor

Use the Consumer's configured default branch as the primary monitoring and recovery target when supplied. Otherwise discover it from repository metadata. Validate that the configured branch exists. Warn when it differs from the repository default and protect both branches. Consumers may select additional long-lived branches such as `release/*` with separate policies.

When monitoring is enabled, the primary branch uses `issue` unless configured otherwise. Choose `off` for no activity, `notify` for alerts alone or `issue` to maintain a tracking issue. The modes `diagnose`, `suggest` and `draft-pr` add investigation, a verified proposal or an eligible corrective draft pull request respectively. These modes also require [agent-driven recovery](0065-ci-monitoring-runs-independently-of-ci-recovery.md).

## Track the failure

Record the first failure immediately. Notify on confirmed deterministic regressions immediately. For a known transient failure, retry once before escalation when [retry policy](0066-ci-recovery-separates-failure-evidence-from-repair-authority.md) permits. Give unclassified failures a configurable grace period of five minutes by default. Cancelled and superseded runs cannot open an incident.

Where tracking issues are enabled, group occurrences by branch, workflow, affected check and failure signature. Update the existing issue when the cause matches. Link related incidents with distinct causes. Within a configurable seven-day recurrence window, reopen a resolved issue when evidence supports the same cause. Otherwise create a linked issue. Identify incident issues explicitly and exclude them from normal implementation and Factory intake unless a person authorises a handoff.

Compare the last successful and first failing commits, intervening pull requests, changed files, test history and reproduction results. Separate suspicion from confirmation. Notify configured owners or maintainers by default. Mention an author only when enabled and supported by evidence. Commit proximity alone establishes no personal responsibility.

Optional bisection is off by default. Limit it to deterministic, reproducible failures in a sandbox with time and cost limits, without privileged credentials or commands with external side effects.

## Correct the affected branch

Only explicit `draft-pr` mode may open a corrective draft automatically. Require reproduction or equivalent deterministic evidence, successful targeted verification and [authorised scope](0067-ci-repair-cannot-weaken-verification-or-expand-its-own-scope.md). Use the Kit-owned pull request runner and normal review requirements. Before the first correction, require explicit allowed paths in trusted recovery policy or an approved plan covering the change. Without either, offer a suggestion and wait for scope authorisation.

Keep at most one active Corrective pull request per incident. Update it only while recovery owns the branch and no conflicting human changes have occurred. Allow one bounded repair round on that pull request. If it fails, escalate without opening another pull request.

Recovery may recommend a revert with evidence. Preparing a revert pull request requires explicit human approval. Never automatically revert migrations, published releases or irreversible external effects.

## Limit the impact on Factory

Consumers may enable holds on affected builds and automatic merges for independently confirmed inherited failures. Such failures do not consume Factory Attempts. Planning, investigation and unaffected work can continue. Existing Factory emergency controls remain in force.
