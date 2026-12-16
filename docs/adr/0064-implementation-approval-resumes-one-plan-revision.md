---
status: accepted
---

# Implementation approval resumes one plan revision

A label alone cannot tell a maintainer which scope they authorised after replanning. Both workflows accept an issue comment such as `/agent approve 2` or `/agent reject 2` for the current plan revision. A rejection may include a reason for replanning.

Repository maintainers, administrators and explicitly configured users or team members can approve, subject to path-specific restrictions. Automation cannot grant itself permission. The trusted workflow checks the approver, issue, plan revision, scope and current policy. Approval starts or resumes implementation without a second trigger. Factory resumes through the Dispatcher under its existing controls.

Approval expires after seven days by default. Consumers can change that lifetime. Relevant scope, requirement, policy or authority changes invalidate it earlier. Rejection sends feedback to planning. `/agent stop` halts automated progression and preserves work for a person.

## Factory state ownership

This decision amends the human-only exit from `factory:needs-decision` in [ADR 0034](0034-stages-never-move-a-factory-label.md) and the evidence rules of [ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md). A validated human command authorises the Dispatcher to resume that specific request. Stages still never change Factory labels. Pauses, budget and concurrency limits still apply. Existing structured answers and manual requeue remain supported.

## When scope changes

The implementer stops before exceeding the Allowed paths and reports the missing scope and reason. The planner publishes a revised plan. An earlier approval cannot transfer to it. Work may resume automatically if policy permits, risk has not increased and the revision needs no approval. Otherwise request a decision.

Allow two automatic scope revisions per implementation by default. At the configured limit, summarise the scope changes and wait for a person before revising again.

## When work already exists

Keep one active implementation pull request per issue by default. Split issues can each have their own. Before publication, preserve an Implementation checkpoint privately where supported. After publication, reuse the existing branch and refresh the description, evidence and risk assessment. Revalidate the saved work before reuse and restart from the revised plan if safe recovery is impossible.

Preserve intervening human commits. Reassess the head, invalidate affected evidence and ask for a decision if the checkpoint or plan conflicts with those commits.

Sensitive approval also requires current repository write access or higher, even for a named approver. A stakeholder may answer a product question without granting implementation permission. For a split, the command authorises only the displayed decomposition. Each child undergoes its own eligibility check.
