---
status: accepted
---

# Implementation eligibility is separate from Merge eligibility

The normal workflow and Factory share a Plan header and its validation. A trusted Kit step determines Implementation eligibility from the proposed work and repository policy. The issue shows the outcome and next action first, followed by scope, estimated risk, reversibility, decisions and verification, with detailed analysis folded away.

A high Risk tier still permits an authorised agent to prepare a change, but requires human approval to merge. Existing file restrictions remain the default. A repository may authorise a wider scope with independent approval, isolated execution, trusted publication and human review for sensitive changes. Permission to implement never grants permission to merge.

Planning estimates risk, implementation reassesses it against the actual diff and review independently checks that assessment. Automation may raise the Risk tier at each step. This lets a reviewer see when implementation went beyond the risk anticipated at planning time.

Assess behaviour, compatibility, security, data integrity, operational impact, reversibility, verification gaps and the reach of the change. Repository rules can set a minimum tier for a path. Pause before newly sensitive work or when risk crosses an approval threshold. Show the previous and revised assessments in the [approval request](0064-implementation-approval-resumes-one-plan-revision.md).

Normal implementation opens a draft for human review at every Risk tier. Only Factory may merge automatically through its Merge gate.

## Which plan applies

Keep one current summary on the issue and fold superseded plans into the history. Incorporate status in the summary where possible. Before starting, check for changed requirements, relevant file changes, policy changes, a newer plan and unanswered questions. Unrelated commits alone do not invalidate the plan.

In the normal workflow, eligible work maps to `ready-for-agent`, clarification to `needs-info`, and approval or a split decision to the optional sixth role `needs-decision`. Reserve [ready-for-human](../agents/triage-labels.md) for work requiring human implementation. Preserve human triage decisions, including `wontfix`. Factory keeps its lifecycle labels.

## Who can authorise changes

The repository chooses `restricted` by default, `supervised` for explicit approval of sensitive changes, or `custom` for repository-defined rules. Agent-kit aims to use supervised implementation for its own workflows, skills, runtime and policy. The trusted base revision governs the run, so a proposed policy change cannot authorise itself.

Allowed paths may include scoped directory patterns. Work outside them requires a revised plan. Implementation approval covers one plan revision and its stated scope. Applying `agent:implement` alone grants no sensitive permissions.

Custom policy may cover all ordinary repository source, including workflows, skills, instructions and runtime files, where the platform permits. Credentials, privileged execution, trusted publication and independent validation remain outside the scope of a file grant.

Use the existing planning, implementation and review Stages for risk assessment. An authorised maintainer can correct an assessment with a recorded reason. Reapply repository floors and mandatory review requirements after a correction.

Keep one issue summary with current progress and links to the run, active PR and outstanding decision. For an oversized issue, show the proposed children, dependency order and scope before a person approves the split. Each child gets its own plan and PR. The parent tracks completion.
