# A plan that splits

A big issue becomes a set of queued sub-issues. The planner's [Plan header](plan.md) may carry `split`, a list of entries `{ title, summary, allowed_paths, blocked_by }`. When the plan is valid and nothing in it waits for a person, the [sweep](dispatcher.md) splits the task instead of building it, closes it once every child is merged, and goes [one level deep only](#one-level-only). A parent a person wrote and marked `factory:spec` is [entered](#entering-a-spec-that-has-sub-issues) as it is, and [closes](#a-spec-closes) by its sub-issues. A marked issue with no sub-issues is [split by a Spec plan](#a-spec-plan).

## Entering a spec that has sub-issues

A parent that already has sub-issues, written with `/to-spec` and `/to-tickets` or by hand, is handed to the Factory in one [Human move](labels.md#the-seven-human-moves): add `factory:spec` to it, with no Factory state. `factory:spec` is a marker beside the state labels, never a state: the parent stays a [spec issue](slots.md#a-spec-issue-is-never-a-task), with no state, no slot and no Claim ([ADR 0056](../adr/0056-a-spec-runs-in-the-factory-as-one-pull-request-per-sub-issue.md)).

On the next sweep:

1. Every open sub-issue with no Factory state gets `factory:queued`. A closed sub-issue, and one that already has a state, are left as they are. One that carries `factory:spec` itself is not queued: it is [held to one level](#one-level-only).
2. One comment on the parent lists the sub-issues it queued (the list is empty when none was left to queue):

```
<!-- factory:note v=1 reason=spec-entered children=11,12,13 -->
The Factory took on this spec and queued 3 sub-issues:
...
```

From there each sub-issue is an ordinary task: it is planned, built, reviewed and merged on its own, and waits for its native [blockers](slots.md#native-blockers). It is queued with that one label only, so it needs `ready-for-agent` like any other task.

- **Once.** An engine list on the parent that nobody edited says the spec is entered, and so does the list of a [split](#what-the-sweep-does) (a Spec plan's, or any plan's) on a parent marked afterwards, which names sub-issues the engine queued already; where the parent has more comments than the sweep reads, all of them are read to look for it. A sub-issue added afterwards, or withdrawn afterwards, is not queued again: it needs its own Human move.
- **A sweep that stopped half way** has posted no list, so the next one queues the sub-issues still without a state and lists them with those already queued.
- **A former task.** A Claim left by a task that was withdrawn while a Stage ran is cancelled and released `stopped` when the issue is entered as a spec.
- **Controls.** A paused parent (`factory:paused`) and a [Kill switch](pause.md) that is off enter nothing. Parents whose sub-issues cannot be read (more than 100, or a failed read) are not entered that sweep (`spec-unreadable` notice).
- **On a task.** `factory:spec` on an issue that has a Factory state changes nothing: the task goes on, the sweep says `spec-label-on-task` in its log each time, and one comment on the issue says it once (`reason=spec-label-on-task`). The label takes effect once the task has no state. On a sub-issue of a spec it never takes effect ([one level only](#one-level-only)), and no comment is posted.
- **No sub-issues.** A marked issue with none is not entered: it gets a [Spec plan](#a-spec-plan).

## A spec closes

Every sweep reads each open, unpaused spec with its sub-issues. Once the spec is entered, the sweep closes it as completed (`close-issue`, with a `reason=split-done` comment) when it has at least one sub-issue, **every** native sub-issue is closed, and every one that carried a Factory state is merged. The list does not limit this: a sub-issue added after entry counts too.

- **Carried a Factory state** means it has a state label now, a `factory:` state label was ever added to it, or an engine list on the spec names it. A sub-issue closed without ever carrying one needs no merge.
- **Merged** means closed with `factory:merged`, or recorded merged by the merge gate in the same sweep; the close then goes before that record, so a close that fails is tried again.
- **An open sub-issue** keeps the spec open, whether or not the Factory ever ran it.
- **Closed without a merge** keeps the spec open, and one comment names those sub-issues, once. A merge the Factory did not record counts as none: a pull request merged by hand before `ready-to-merge`, or one on a branch that is not the task's own.

```
<!-- factory:note v=1 reason=spec-incomplete -->
Closed with no merge the Factory recorded: #12. The Factory leaves this spec open for a person to decide: ...
```

A person then closes the spec, or reopens the sub-issue and gets its work merged through the Factory; the Factory closes the spec after that. A sub-issue closed in `factory:ready-to-merge` whose pull request is merged but not yet recorded is waited for, not reported.

A spec that cannot be read this sweep (`spec-unreadable` notice), one that is already closed and one that is paused are left alone. So is one whose list someone edited: the edited list is void, so the spec is entered again with a new list, but the Factory no longer closes it, and a person does.

A split parent, a Spec plan's or one marked afterwards, follows this rule with its split's list as the entry: it is not entered again, so a sub-issue withdrawn in between is not queued again, and it closes once its sub-issues do.

## A Spec plan

A parent marked `factory:spec` that has **no sub-issues** is large work with nothing to run yet. It is broken down, never built whole: the sweep claims it for the plan Stage and tells the planner it is a **Spec plan**.

1. **The claim.** The marked issue (no Factory state, not paused, not a sub-issue of anything) gets a plan Claim, the move to `factory:planning` and a Stage start, as a queued task does, under the same limits: it holds one [Slot](slots.md) while the Stage runs, takes the plan Stage's caps and is admitted against the [Daily cap](budget.md) like any plan. A Kill switch that is off, a paused issue, no free Slot and a spent Daily cap start none. It needs no `ready-for-agent`: the person's `factory:spec` is its triage. A sub-issue of a spec that carries the label is [held to one level](#one-level-only) first, so it never gets a Spec plan. `factory:spec` put on a task that already has a state is not one: it goes on as it was ([on a task](#entering-a-spec-that-has-sub-issues)), at the plan Stage too. A Spec plan waiting for approval in `factory:needs-decision` is still a Spec plan: the sweep leaves it alone and the dashboard lists it.
2. **The brief.** The planner is told, after the fenced issue text, that the issue is a spec with no sub-issues, that it must split it and never build it, and what each entry holds. The Workflow engine (`agent-plan-reusable.yml`) and the Orchestrate engine (`pipelines.mjs`) tell it the same.
3. **The Plan header check.** For a Spec plan the [check](plan.md#the-plan-header) requires a `split` of at least two entries, each with an `## Acceptance criteria` heading line in its `summary`. A plan without that fails the check at publish, and is a failed plan Attempt like any malformed plan; the sweep reads it the same way. The spec's own acceptance criteria need no `test_plan` entry: a Spec plan is never built.
4. **Approval.** Every Spec plan raises a `plan_approval` [Decision Request](decisions.md#a-spec-plans-breakdown) showing the whole breakdown (each sub-issue's title, its blocked-by edges, its Allowed paths hint and its summary with the criteria), whatever `plan_approval` is set to in the config and whatever the Risk tier. The planner's own questions still come first. No drafted-criteria question is asked: a Spec plan builds nothing.
5. **No.** An answer of no, with feedback, plans again with the answer in the brief, as for any plan.
6. **Yes.** An approved Spec plan goes through [the split path below](#what-the-sweep-does) unchanged: sub-issues, blocked-by edges, list, Claim released, state removed. Its children carry the `split-child` marker, and the parent keeps `factory:spec`. It then has sub-issues and no state, so it is a spec issue that is [entered by its split's list](#entering-a-spec-that-has-sub-issues) and [closes](#a-spec-closes) when they do.

## What the sweep does

Questions, `plan_approval` and drafted acceptance criteria come first, as for any plan ([Decision Requests](decisions.md); a [Spec plan](#a-spec-plan) always asks for approval and never for criteria); an approved plan that splits is split, never built whole. Then, in one sweep, for the parent:

1. **`split`** (one action) creates each entry as an issue and attaches it to the parent as a native sub-issue. A child's **body** is the entry's `summary`, then the entry's `allowed_paths` as a hint, then a `Split from #<parent>` line and its marker. Its labels are `ready-for-agent` and `factory:queued`, set in the same request that creates it. Then `blocked_by` (sibling titles) becomes GitHub's native "blocked by" edges between the children, and one comment on the parent lists them.
2. The plan Claim is released `done`.
3. The parent's Factory state label is removed. The parent keeps no Factory state: the sweep no longer reads it, and, now that it has sub-issues, it would be a [spec issue](slots.md#a-spec-issue-is-never-a-task) if a state came back.

The comment on the parent is the engine's list, and [the close-out](#the-parent-closes) uses it:

```
<!-- factory:note v=1 reason=split plan=1 children=11,12,13 -->
Plan 1 splits this issue into 3 queued sub-issues:
- #11 Add the parser
...
```

A child carries `<!-- factory:note v=1 reason=split-child parent=7 plan=1 index=0 -->` in its body. Both are `factory:note` markers with their own `reason`, versioned like every marker ([markers](markers.md)).

## One child, once

A sweep may stop half way, so each step can run again and a repeated sweep makes no child twice:

- A child the read already holds, found by its marker (parent, plan and entry), is not created again. The sweep hands it over as `existing` and the shell only checks that it is attached.
- A blocking edge that is already there is not added again.
- The list comment is posted once for a plan: an engine list on the parent that nobody edited is the sign that the children, edges and list are done, and only the release and the label removal are left. A task in `planning` with no live Claim and a list posted gets just the removal.
- The release goes before the removal, so a sweep that stopped between them is finished by the next one.
- A child waits (`split-pending` notice) while its parent still carries a state and a plan with a split, so no child is planned before its blockers exist.

## Each child is planned on its own

A child is an ordinary queued task: it takes a slot, is planned by the plan Stage, built, reviewed and merged by the usual rules. Its entry's `allowed_paths` are a **hint** in its body, not a limit: the child's own plan sets its Allowed paths, which the build and the merge gate hold it to. The `blocked_by` edges are native, so the sweep's [blocker rule](slots.md#native-blockers) keeps a child queued until its blockers are closed.

A child body is only a summary, so it usually lists no acceptance criteria. The existing rule then asks for drafted criteria first (one Decision Request per child, kind `criteria`), and the child builds after that is answered. To skip that question, write the criteria into the entry's `summary` as an `## Acceptance criteria` section.

## One level only

Sub-issues go one level deep, whoever wrote them. An issue is a sub-issue here when:

- its body carries the `split-child` marker, so the Factory made it (a person who adds the marker to an issue can only make a split stop there); or
- it is a native sub-issue of a [spec issue](slots.md#a-spec-issue-is-never-a-task): its parent carries `factory:spec`, or the engine has written no Claim on its parent. A sub-issue of a parent that is a task of its own is not held.

Such a sub-issue stops in `factory:needs-decision` with one Decision Request (kind `questions`) in two cases:

| Case                      | Request title                                               | Claim               |
| ------------------------- | ----------------------------------------------------------- | ------------------- |
| Its own plan splits       | "plan N splits again, and a split goes one level only"      | released `question` |
| It carries `factory:spec` | "this sub-issue is a spec, and a split goes one level only" | none is written     |

A person answers it and sets `factory:queued` again: the plan Stage runs with the answer in its brief, and an earlier plan is not read as approved. To fix a nested spec, edit the breakdown: remove `factory:spec`, or move the pieces up to the parent spec and withdraw the sub-issue.

- **Marked as a spec.** It is never entered: its parent's entry does not queue it, and nothing under it is queued. It is asked when it has no state or is `queued`; a task already running goes on, and is asked if it returns to `queued`. It is asked once: re-queued with the label still on, it is planned as a task (`spec-label-on-task` in the log). If it has sub-issues of its own it stays a spec issue, so it is planned only after those are moved away.
- **A parent that cannot be read** leaves the sub-issue as it is that sweep (`spec-parent-unreadable` notice): it is not split, asked or entered.

## The parent closes

This is the close-out of a split. A parent marked `factory:spec` closes by [its own rule](#a-spec-closes) instead.

When every child the list names is merged, the sweep comments on the parent and closes it as completed (`close-issue`). A child counts as merged when it is in `factory:merged`, when the merge gate records it merged in the same sweep, or, for a sibling the sweep no longer reads, when the tracker shows it closed with `factory:merged`. A child closed without a merge does not count.

The close is applied before the last child's own move to `factory:merged`. If it fails, that child stays in `factory:ready-to-merge` and the next sweep tries again, so the parent is never left open for good. A parent that cannot be read this sweep (`split-parent-unreadable` notice), one that is already closed, and one with no unedited engine list are left alone.

## Where it lives

| Part                                              | File                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------- |
| Markers, child body, list, the one-level request  | `cli/src/factory/sweep/split.mjs`                                      |
| A Spec plan: when it applies, its claim           | `cli/src/factory/sweep/spec.mjs`, `startSpecPlans` in `sweep-core.mjs` |
| A spec: its list, notes, evidence and close-out   | `cli/src/factory/sweep/spec.mjs`                                       |
| The split, the one-level limit and the close-outs | `cli/src/factory/sweep/sweep-core.mjs`                                 |
| Applying `split`, reading the parent              | `cli/src/factory/sweep/shell.mjs`                                      |
| Create, attach, blocking edge, read parent, close | `cli/src/factory/tracker/github.mjs`                                   |
| Fixtures                                          | `split-*` and `spec-*` under `scripts/fixtures/factory/sweep/`         |
| Shell and tracker tests                           | `scripts/factory-sweep-split.test.mjs`                                 |
