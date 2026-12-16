---
status: accepted
---

# CI recovery reserves tokens before starting work

One outage can start investigations on many pull requests at once. Use a configurable repository-wide daily recovery token cap and the [Factory reservation model](0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md). Reserve each run's maximum before starting it and reconcile measured consumption afterwards. Factory recovery must fit both budgets.

When the recovery budget runs out, continue enabled deterministic monitoring, incident tracking and notifications. Explain why model-assisted work cannot start. Reconsider eligibility after the budget resets or an authorised maintainer changes it.

## Execution limits

Use the same limits in normal and Factory recovery wherever the Harness supports them. Validate these starting values in Agent-kit before broader rollout.

| Operation          | Minutes | Turns |    Tokens |
| ------------------ | ------: | ----: | --------: |
| Diagnosis          |      10 |    25 |   250,000 |
| Suggestion         |      15 |    50 |   500,000 |
| Repair             |      20 |    75 | 1,000,000 |
| Optional bisection |      30 |    30 |   500,000 |

For diagnosis, allow `AGENT_KIT_CI_DIAGNOSE_MODEL` and `AGENT_KIT_CI_DIAGNOSE_EFFORT` to override general recovery settings. Never escalate to a more expensive model without explicit Consumer configuration.

## Account for every decision

Write a structured audit record even when a decision needs no model. Record the trigger, actor, repository, branch, pull request, commit, category, origin, policy, decision and outcome where applicable. Include the Harness, model, effort, approvals, validation, rounds, retries, verification and usage when available. Exclude raw logs, credentials and sensitive finding bodies.

Enforce measurable resource limits. Treat [monetary costs as estimates](0058-estimated-cost-is-shown-never-enforced-from-a-shipped-price-list.md) and identify missing prices.
