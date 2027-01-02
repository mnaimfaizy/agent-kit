# Label ownership by evidence

People can always steer, and a wrong label never skips a Stage. Every sweep derives what each factory issue's evidence supports, lets a person with write access make one of seven **Human moves**, and reverts anything else. There is no guard workflow and no list of who owns a label: the decision is [ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md), and the sweep is [the Dispatcher](dispatcher.md).

## The seven Human moves

A person with write access (`admin` or `write`, read from the repository) may:

| Move           | The label change                                       | What the sweep does                                                                                                                 |
| -------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Enter          | add `factory:queued` to an issue with no Factory state | Releases any older live Claim, writes the restart marker, plans as normal                                                           |
| Enter a spec   | add `factory:spec` to a parent issue                   | Queues each open sub-issue with no Factory state, once ([entering a spec](split.md#entering-a-spec-that-has-sub-issues))            |
| Pause, unpause | add or remove `factory:paused`                         | Cancels the running Stage and releases its Claim `paused`; nothing starts while it stays; moves apply at once ([pausing](pause.md)) |
| Needs decision | set `factory:needs-decision` from any state            | Cancels the Stage run and releases the live Claim `stopped`                                                                         |
| Answer         | swap `factory:needs-decision` for `factory:queued`     | Reads the answers as [Decision Requests](decisions.md) say                                                                          |
| Restart        | set `factory:queued` from any non-terminal state       | Releases the live Claim, writes the restart marker: the [Attempts](attempts.md) start again                                         |
| Withdraw       | remove every factory label                             | See the limits below                                                                                                                |

No forward jump is a Human move: a person who wants to merge merges, and the gate records `merged`. `factory:merged` is terminal: nothing leaves it. A Triage-only user has no moves.

## The actor

The actor of a move comes from the issue's timeline, never from the event that woke the sweep. The tracker read carries each issue's labeled and unlabeled events and each comment's last editor; the sweep takes the latest event that added each state label now on the issue, and the state label in force just before it is where the move came from (a person who removes the old label in the web UI and then adds the new one, within two minutes, still moved from the old). The sweep reads the repository permission of each distinct mover once per run. If it cannot read them it judges no label that run and says so.

## What the evidence supports

Each state rests on what its trusted writer left (the engine's identity for Claims, Plan headers and Decision Requests; a write user for replies; the engine for Stage checks, [ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md)):

| State                       | Supported by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planning`                  | a plan Claim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `planned`                   | a valid Plan header, or a plan Claim released `done`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `building`                  | a build Claim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `reviewing`                 | a build Claim released `done`, a review Claim, or the build Attempt's pull request with green CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `checking`                  | a review Claim released `done`, or the engine's `factory/review` success on the head                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `resolving`                 | a resolve Claim ([the resolve Stage](resolve.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `repairing-ci`              | a repair Claim that a deferred Claim's [handoff](attempts.md#a-deferred-claim-and-its-repair) names and that links back to it on the same head; no other repair Claim supports it, and a person adding it by hand is reverted; a repair that ended `done` ends the label too: green CI moves the task to `reviewing`, red CI back to `planned`, and no green CI after a fixed wait to `needs-decision`                                                                                                                                                                                 |
| `review-responding`         | a review-respond Claim ([the review-respond Stage](review-respond.md)); a round that cannot run ends it with a rebuild ([when a round cannot run](review-respond.md#when-a-round-cannot-run)), and one that left no head ends it with a request for a person ([when a person decides](review-respond.md#when-a-person-decides)); a hand move into it is no Human move and is reverted without one                                                                                                                                                                                      |
| `ready-to-merge`            | the same as `checking`: [the merge gate](merge-gate.md) itself checks QA, security and the head, and sends the task back                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `merged`                    | a merged pull request on one of the task's own branches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `needs-decision`            | the engine asked (a Decision Request, a not-ready or empty-answer note) and no Claim was written since                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `paused` (the engine's add) | the engine's `error` Stage check with a refusal description on the current head (review, security), or, for a Stage with no Stage check, the engine's release comment with a `Refused:` line, for a live or `paused` Claim of that Stage; or the engine's own [security hold](pause.md#a-security-hold) record written after the latest restart whose hold has not ended; where the [security evidence is needed](pause.md#under-confidential-delivery), also the engine's refusal comment, and a refusal check no longer supports the label once the evidence says that the audit ran |
| `queued`                    | the engine's own return (the newest Claim is a plan Claim released `failed`, `expired`, `error`, `lost-race` or `paused`), or a live Claim written after the label                                                                                                                                                                                                                                                                                                                                                                                                                     |

A label ranked above its evidence is a forward jump. A label below it is the sweep's own to move (a failed Attempt goes back to `planned`), unless a Stage runs under a live Claim of a later state. A label the evidence supports is left alone whoever set it; one it does not support is a Human move or a wrong move.

`factory:queued` also rests on **a spec's entry**: the engine's own add on a sub-issue that had no state, where the parent's unedited `spec-entered` list names it, or the parent carries `factory:spec` and has no list yet. The sweep takes it as an enter and writes the restart marker on the sub-issue, which carries it from then on. The same label from anyone without write access is reverted whatever the list says. A parent that cannot be read leaves the label alone.

## Evidence that someone else edited is void

A comment the engine wrote counts only while the engine is also its last editor.

- **A Claim** edited by anyone else is treated as expired: the Stage run is cancelled by its nonce, the comment is rewritten as released `expired`, and it counts as one failed Attempt. Until then its label is not judged.
- **A Plan header** edited by anyone else is a plan the sweep cannot read: one failed Attempt, as for a malformed plan.
- **Any other engine comment** (a Decision Request, a release comment, a note) edited by anyone else is not there as a question or an answer target. That the engine asked still stands for `needs-decision`, so an edit cannot make a question skippable.
- **A reply** with `A<n>:` answers, edited by someone other than its author, is not read.

## A wrong move is reverted

The sweep puts the label back to the state the evidence supports (where the engine asked and nothing has run since, that is `needs-decision`, which restores it rather than escalating), or takes the label off when the evidence supports no state. It leaves one comment per issue per wrong label, found by its marker, edited in place with a count and the latest actor:

```
<!-- factory:revert label=factory:merged count=2 actor=bob at=2026-12-02T09:00:00Z -->
```

`at` is the offending event's time, so a revert whose label write failed and is retried is not counted twice. A revert is never an Attempt (no Claim is released as failed), never a Decision Request, and never starts a Stage in the same sweep.

`factory:spec` is a modifier label, not a state, and is judged on its own like `factory:paused`: only a write user adds or removes it, and the engine never adds it. An add by anyone else comes off, and nothing is entered. A removal by anyone else is put back where the sweep still reads the issue.

Two state labels at once: the newest move wins when it is an allowed Human move; otherwise the evidence-backed label stays and the other comes off. When both are backed by evidence (a sweep that stopped between its two writes), the newer stays and the older comes off with no comment. `factory:paused` is judged on its own: only a write user adds or removes it, and the sweep's own reversal of a pause move is not read as a move. The one exception is the engine's own add for a Stage refused before it started ([pausing](pause.md#a-stage-refused-before-it-starts)): it stands only when its actor is the engine's identity and the engine's refusal check (an `error` Stage check with a refusal description, written by the engine's identity) is on the pull request's current head, for a review or security Claim that is live or was released `paused`. A resolve Stage and a review-respond Stage, which write no check either, count like a plan or build. So does a `ci-repair` Stage, but only the repair Claim a handoff note names, and only while the task is in `factory:repairing-ci`: once the task has resumed, the old refusal is no evidence for a later `factory:paused`. A plan or build Stage writes no check, so its evidence is the engine's own release comment for that Claim and Stage with a `Refused:` line of the same closed list. Without that evidence the engine's add is put back like anyone's, and only a person removes it.

## Trigger labels

An `agent:*` label (a pipeline Trigger label) on an issue that carries a factory label is taken off with one comment, `<!-- factory:trigger-refused -->`, said once. The Factory runs its own Stages, so a stray trigger starts nothing here. This needs no timeline.

## Limits

- **Withdraw** removes every factory label, so a label read no longer finds the issue and its Claim is not released then. A task entered again later releases it (enter releases any older live Claim), and a late Stage result is ignored by its nonce. A withdraw by a person without write access is not reverted: nothing finds the issue.
- A label with no event in the newest 100 timeline events (or no timeline at all, as in an older read) is not judged.
- A backward move to a state the evidence still supports and that no live Claim contradicts is the sweep's own kind of move and is not reverted.
- A pipeline workflow that wakes on the Trigger label still starts before the sweep takes the label off; refusing it there is outside the Factory's files.

## Where it lives

| Part                                          | File                                          |
| --------------------------------------------- | --------------------------------------------- |
| Voided evidence                               | `cli/src/factory/labels/voided.mjs`           |
| The timeline: movers and where they came from | `cli/src/factory/labels/timeline.mjs`         |
| The seven moves                               | `cli/src/factory/labels/moves.mjs`            |
| What the evidence supports                    | `cli/src/factory/labels/evidence.mjs`         |
| The comments and their markers                | `cli/src/factory/labels/revert.mjs`           |
| Reconciling one issue                         | `cli/src/factory/labels/reconcile.mjs`        |
| The tracker's timeline and editor read        | `cli/src/factory/tracker/github.mjs`          |
| Fixtures                                      | `scripts/fixtures/factory/sweep/label-*.json` |

## The normal workflow's `needs-decision` is a different label

The plan Stage's optional triage role `needs-decision` ([triage labels](../agents/triage-labels.md)) is a plain label a person reads. It is not `factory:needs-decision`: the Factory's evidence rules above read and revert only `factory:*` labels, and the plan Stage refuses a `factory:*` label as a triage role, so neither can move the other.
