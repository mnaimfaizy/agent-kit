---
status: accepted
---

# CI incident notifications are independent of verification

Maintainers need to quiet repeated alerts during an investigation without hiding a broken branch. Keep the [CI incident](0069-a-ci-incident-follows-the-affected-branch-until-verification.md) tied to observed check results. Closing an issue, suppressing notifications or acknowledging a failure cannot satisfy a merge requirement.

## Reach the responsible people

GitHub issues, mentions, comments and checks provide the complete default experience. Support an optional generic webhook initially. Add Slack and Microsoft Teams later and defer direct email and PagerDuty until needed. Prefer explicit owners, optionally consult CODEOWNERS when affected files are reliably known, then fall back to configured repository recipients. Broad mentions require explicit policy.

Consumers may route notifications by workflow, branch and failure category to configured users and teams. A repository-wide default is sufficient without any routing rules.

Determine severity from configuration, branch importance, required checks and impact. Authorised maintainers may override it. Apply transient failure handling and grace periods before escalation. Cap automatic reminders and allow Consumers to configure the intervals.

| Severity | Impact                       | First notification            | Reminder interval |
| -------- | ---------------------------- | ----------------------------- | ----------------- |
| Critical | Major delivery interruption  | Immediate                     | 30 minutes        |
| High     | Important validation blocked | Immediate                     | 2 hours           |
| Medium   | Limited development impact   | After applicable grace period | 8 hours           |
| Low      | Minor validation issue       | After applicable grace period | 24 hours          |

## Control interruptions

- Acknowledgement records who is investigating and suppresses routine reminders until withdrawn. It grants no repair approval.
- A time-limited snooze suppresses routine reminders and automated repair for one incident. Continue monitoring and announce recovery even during the snooze.
- Scheduled maintenance windows temporarily suppress selected notifications and automated recovery. Continue recording failures.
- Provide explicit actions to mark duplicates, accept known limitations or temporarily suppress alerts. A manual issue closure alone does none of these.

Report recovery with duration, affected checks, verification evidence and relevant commits or pull requests. Distinguish a code correction, successful retry, environmental recovery and an unknown cause.

## Make monitoring observable

Expose CI status, incidents and reports in human-readable and JSON forms through the CLI. Separate measurements from estimates and omit unsupported savings claims. Factory reports and the dashboard derive active incidents, inherited failures, held tasks, repair rounds, Corrective pull requests and costs from shared tracker evidence. Keep private Run Records for drill-down only, following [ADR 0044](0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md).

Show the last successful observation, configuration validation, permission problems and notification delivery failures in CLI health output and workflow summaries. Monitoring failures cannot trigger CI recovery.
