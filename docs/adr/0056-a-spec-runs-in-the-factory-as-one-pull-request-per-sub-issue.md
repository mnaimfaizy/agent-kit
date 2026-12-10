---
status: accepted
---

# A spec runs in the Factory as one pull request per sub-issue, never on an integration branch

A **Spec issue** in the Factory is never built whole and never collects its work on an integration branch. Each sub-issue is an ordinary Factory task with its own plan, Risk tier, Allowed paths, pull request to the default branch and merge gate decision. Its native "blocked by" edges order the work. The Spec issue closes once every sub-issue is closed and every one the Factory ran is merged. The interactive `orchestrate` spec run and `/implement-spec` both offer an integration branch, so this is a deliberate difference: the Factory's safety rests on judging one task's exact head at a time, and an integration branch would take that away.

- **The merge gate judges one task.** The tier, the Allowed paths fence, the Guarded paths and the three Stage checks are all read for one pull request head ([ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)). A whole spec's diff almost always reaches tier `high`, so nothing in it would ever auto-merge, and the fence would cover every sub-issue's paths at once.
- **The Workflow engine has nowhere local to keep it.** `orchestrate` keeps an integration branch local because it holds unreviewed work from several Delegations ([orchestrate DESIGN.md](../../skills/orchestrate/DESIGN.md#the-integration-branch-stays-local)). On Actions the branch would have to be pushed, and so made public, before any of it is reviewed.
- **CI sees each piece.** With one pull request per sub-issue, CI and every Stage run on each piece as it lands. On an integration branch they see nothing until the final pull request.
- **The cost is more merges and conflicts between sibling sub-issues.** When one sub-issue merges, a sibling that is still open can conflict with it. The Factory pays for that with **Conflict resolution** (the resolve Stage), not by grouping the work.

## Considered Options

- **An integration branch with one final pull request**, as `/implement-spec` and the `orchestrate` spec run do. Rejected for the reasons above.
- **Building a large issue whole under a larger Task size.** Rejected: it runs into the build's token cap and the Daily cap, and gives a person one large diff to review. A Spec plan splits it instead, and a person approves the breakdown first.
