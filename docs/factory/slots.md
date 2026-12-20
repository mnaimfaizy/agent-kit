# Slots, path overlap and blockers

The Factory's load is bounded and its builds never collide. The [sweep](dispatcher.md) enforces three rules before it plans or builds a task, and one more about what counts as a task. All of them are read from the tracker alone.

## Slots: `max_running`

`max_running` (default 3, in `.github/factory/config.json`) caps how many Stages run at once. A task in `factory:planning`, `factory:building`, `factory:reviewing`, [`factory:review-responding`](review-respond.md), `factory:checking`, [`factory:resolving`](resolve.md) or [`factory:repairing-ci`](attempts.md#a-deferred-claim-and-its-repair) holds one slot, whichever Stage its Claim is for (a `repairing-ci` task whose repair ended `done` without green CI is asked about after a fixed wait, which frees it); a task with `factory:paused` holds none. A sweep takes a new Claim only while a slot is free, and counts each Claim it writes, so one sweep never goes past the cap.

Queued tasks are taken **oldest `factory:queued` first**: by the time of the latest event that added the label, read from the issue's timeline, so a restart counts from the restart. Two queued at the same moment go lowest number first, and a task whose queue time is not in the read goes after those that have one. A task that cannot start (blocked, or one whose Stage does not fit the [Daily cap](budget.md)) does not hold up the next.

### A confirmed incident's fixing task

The task that fixes a confirmed CI incident is considered first for the next free Slot ([ADR 0071](../adr/0071-the-dispatcher-owns-ci-repair-on-the-active-pull-request.md)). The incident and its task are named by one record, a comment the engine writes on the **Factory control issue** ([markers](markers.md)). **Nothing in the Kit writes the record yet**, so no task has priority today.

| The record is | When                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Confirmed     | The engine wrote it, it names one task, and no later recovery record of the engine names the same incident.                  |
| Forged        | Someone else wrote it, or was the last to edit it. It is not read, and neither is a forged recovery record.                  |
| Stale         | The engine's newest record for the incident is more than 24 hours old. Posting the record again renews it; an edit does not. |

Only a confirmed record that is not stale gives priority, and only to the task it names. A record that cannot be read, or whose task is closed or not in the sweep's read, gives none.

- **What counts as waiting.** The task has priority in `factory:queued`, in `factory:planned`, and in `factory:ready-to-merge` while its head conflicts and needs the [resolve Stage](resolve.md). In any other state, or with `factory:paused`, it keeps its usual turn. A merge is never reordered.
- **A Slot that frees during the sweep.** If every Slot is taken, the task starts nothing and nothing running is stopped. As soon as another task frees a Slot in the same sweep, the fixing task is judged again before any other task can take it. A task that only moves on to another state that holds a Slot frees none.
- **Every other limit stands.** `max_running`, path overlap, native blockers, a pause, the Attempt limits and the [Daily cap](budget.md) decide as they do for any task. A fixing task that one of them stops holds no Slot back: the next task takes it. The fixing task goes before the other tasks that need a free Slot, not before a running task ahead of them, which keeps its turn at the Daily cap.
- **The read.** The sweep reads the control issue once and shares it with the Daily cap and the [merge gate](merge-gate.md). If the read fails, no task has priority, the log says so, and nothing else changes.

To revert the priority, revert the change that added it and regenerate the bundle (`node cli/src/factory/bundle.mjs`). It stores nothing: a record left on the control issue is then an ordinary comment.

## Path overlap

`factory:planned` moves to `factory:building` only when no task in `factory:building`, `factory:reviewing`, `factory:review-responding`, `factory:checking`, `factory:resolving`, `factory:repairing-ci` or `factory:ready-to-merge` has overlapping Allowed paths. Each task's Allowed paths are those of its newest valid Plan header. Overlap is conservative: **two paths overlap when the literal part of one, the text before its first wildcard (`*`, `?`, `[`, `{`), is a prefix of the other's.**

| One task       | The other         | Overlap                        |
| -------------- | ----------------- | ------------------------------ |
| `docs/**`      | `docs/factory/**` | yes                            |
| `src/a/**`     | `src/a/b.mjs`     | yes                            |
| `cli/**/x.mjs` | `cli/src/y.mjs`   | yes (it cannot tell, so waits) |
| `src/a/**`     | `src/b/**`        | no                             |
| `docs/*.md`    | `cli/*.md`        | no                             |

A task waits with a `waiting-on-overlap` notice, and builds on a later sweep once the other one is `merged` or has left those states. Two planned tasks that overlap build one at a time, the lower number first. A task whose plan cannot be read holds a build with unknown paths, so it blocks every planned task until it is read or leaves. A `merged` task (closed issue, or a merged pull request of its own branch) no longer holds a build. The merge gate later measures the real diff against the Allowed paths: the overlap rule only keeps two builds from starting on the same files.

## Native blockers

A task with an open native blocker (GitHub's "blocked by" relationship) is not planned: it stays `factory:queued` with a `blocked` notice and takes no slot. The sweep reads up to 50 blockers of each task, each with its state, with a read-only GraphQL query (no mutation); once every blocker is closed, the next sweep plans the task. If a task has more blockers than were read, the sweep cannot tell that none is open, so it waits too. Only native edges count: a "Blocked by" list in an issue body is not read here.

## A spec issue is never a task

A spec issue, the parent that lists the work, is not a Factory task. The sweep treats two kinds of issue as one:

- an issue a person marked with `factory:spec` that carries no Factory state;
- an issue that has sub-issues of its own, and on which the engine has written no Claim.

A spec issue is left out of every rule above, holds no slot, and is never claimed or moved. The one exception is a marked issue with no sub-issues yet: it is claimed for a [Spec plan](split.md#a-spec-plan), moves to `factory:planning`, and holds one slot (and counts against the Daily cap) while its plan Stage runs. If one with sub-issues carries a Factory state label, the sweep says so in a `spec-issue-is-not-a-task` notice (each sweep) and leaves the label. To hand the Factory the whole spec, a person adds `factory:spec` and no state: see [entering a spec](split.md#entering-a-spec-that-has-sub-issues).
