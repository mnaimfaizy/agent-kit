---
status: accepted
---

# Pull requests show change-specific risk and evidence

[ADR 0050](0050-pull-requests-go-through-one-kit-owned-runner.md) gives every pull request the same shape, but the automated fallback leaves reviewers to work out what a revert would undo. This decision amends that fallback and extends the shared body with before-and-after evidence.

Local sessions, the normal workflow, Factory and Orchestrate explain the problem, outcome, changes, relevant decisions and verification. The Evidence section compares behaviour before and after the change, with screenshots for web and mobile changes where feasible. Merge risk describes what could go wrong, how to recover and whether a revert is sufficient.

The trusted publisher distinguishes verified results from the agent's own assessment. A claim in the description cannot authorise a change or satisfy a merge check.

Show material risks up front and fold supporting analysis away. Assess Reversibility independently of Risk tier. Keep the final `**Reversible:** yes|no — <reason>` line. When a revert's effect is unknown, explain the uncertainty and require a human assessment.

## Evidence over the life of a pull request

Every description includes Evidence between Changes and Issues, with Before and After subsections. Use a comparison suited to the change, such as command output, a failing and passing reproduction, or comparable measurements. Embed approved web and mobile screenshots where feasible. Repository privacy and upload rules apply to every attachment.

Implementation supplies available evidence when opening the draft. QA can add evidence later through the trusted publisher, and review checks it against the claimed outcome. Show whether evidence is verified, partial, pending, unavailable or not applicable. Explain unavailable or inapplicable comparisons. Missing evidence permits a draft, but missing required evidence holds automatic merging for a human decision.

Identify the base and head revisions for each comparison. Consumers choose approved GitHub hosting, workflow artifacts with access and retention details, their own storage or local-only capture. Reuse Manual QA publication where permitted.

## Review and revision changes

After a push, including a review fix, mark affected evidence stale until revalidated or regenerated. Review checks the acceptance criteria, authorised scope, outstanding work, description, evidence, risk and recovery instructions against the current diff. Report material discrepancies and raise the tier where necessary.

## Issue closure

Only complete work may close the issue. A partial draft links the issue without closing it and lists the work still outstanding. Report blocked work on the issue and include available diagnostics for failures.

Factory opens complete work ready for review. Partial work stays in draft on both paths and cannot auto-merge. A blocked Factory task needs a Decision Request, while a failure follows the existing Attempt rules.

Consumers choose evidence requirements by change type and can require specific comparisons for automatic merging. After implementation, review fixes, conflict resolution or QA, refresh the sections the Kit manages. Preserve human additions and reconcile overlapping edits before replacing text.
