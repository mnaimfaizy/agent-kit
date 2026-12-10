# The Factory's Dispatcher

The Dispatcher is the sweep that moves a queued issue through the Factory. This page covers the first slice: the sweep, its Claim, the Kit-owned bundle and the Workflow engine's dispatcher workflow. The Factory's design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0034](../adr/0034-stages-never-move-a-factory-label.md), [0037](../adr/0037-the-workflow-dispatcher-is-one-queued-sweep-over-the-tracker.md) and [0043](../adr/0043-the-factory-sweep-runs-from-a-kit-owned-bundle-and-its-github-setup-is-a-separate-command.md). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

## What one sweep does

With the Kill switch on, one sweep reads every open issue that carries a `factory:*` state label and returns an ordered list of actions:

| The issue                                                                | The sweep                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory:queued` with `ready-for-agent`, a slot free                     | Writes a Claim comment, reads it back, moves the issue to `factory:planning`, and starts the `factory-plan` Caller with `issue`, `attempt` and `claim`.                                                                                                                                                                                                                                                                                                                                                                            |
| `factory:queued` without `ready-for-agent`                               | Comments why, then moves it to `factory:needs-decision`. Only a person takes it out.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `factory:planning` whose Claim has expired                               | Cancels the run by its nonce, edits the Claim to `released=expired` and puts the issue back to `factory:queued` for another Attempt. After `max_attempts` failed Attempts it posts a Decision Request and goes to `factory:needs-decision` instead: [Attempts](attempts.md).                                                                                                                                                                                                                                                       |
| `factory:planning` with a plan, or a failure note, for its Claim         | Moves to `factory:planned` and releases the Claim `done`, or releases it `failed` and goes back to `factory:queued`: [the plan Stage](plan.md).                                                                                                                                                                                                                                                                                                                                                                                    |
| `factory:planning` with a plan that asks, or one held by `plan_approval` | Posts a Decision Request, moves to `factory:needs-decision` and releases the Claim `question`: [Decision Requests](decisions.md).                                                                                                                                                                                                                                                                                                                                                                                                  |
| `factory:queued` after a person answered a Decision Request              | Reads the answers from write users' replies: an empty `A<n>:` sends it back to `factory:needs-decision`; otherwise the Attempt count starts again and the task plans again, or builds if its plan was approved: [Decision Requests](decisions.md).                                                                                                                                                                                                                                                                                 |
| `factory:planned` with a valid plan, a slot free                         | Writes a build Claim, reads it back, moves to `factory:building` and starts `factory-build`; a verified head moves it on to `factory:reviewing`: [the build Stage](build.md).                                                                                                                                                                                                                                                                                                                                                      |
| `factory:reviewing`                                                      | Starts `factory-review` under a review Claim, then moves to `factory:checking` on the engine's `factory/review` success, or back to `factory:building` on its failure: [the review Stage](review.md).                                                                                                                                                                                                                                                                                                                              |
| `factory:checking`                                                       | Starts `factory-qa` and `factory-security`, each under its own Claim, for the pull request's head. Moves to `factory:ready-to-merge` when the engine's `factory/qa` and `factory/security` both pass on that head, or back to `factory:building` when either fails. A head the security Stage pushed [as a fix](security.md#when-the-audit-writes-a-fix) stays here and gets the review Stage too; a security suggestion for a person moves to `factory:needs-decision`: [the QA Stage](qa.md), [the security Stage](security.md). |
| `factory:ready-to-merge`                                                 | Runs the merge gate: one edited comment on the pull request, a behind branch updated and the Stage checks carried over in `shadow` and `on`, back to `factory:checking` when the head moved, a `factory-merge` dispatch in `on` when every fact holds, `factory:merged` when the pull request merged: [the merge gate](merge-gate.md).                                                                                                                                                                                             |
| Two state labels                                                         | Kept by an allowed Human move, else by the evidence: [label ownership](labels.md). Left alone, with a notice, when the timeline does not show who added them.                                                                                                                                                                                                                                                                                                                                                                      |
| `planning` with no Claim of this engine                                  | Left alone, with a notice in the log.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `factory:paused`                                                         | Cancels the Stage run of each live Claim by its nonce and releases it `paused` (no Attempt); nothing else starts or moves until the label comes off: [pausing](pause.md).                                                                                                                                                                                                                                                                                                                                                          |
| A state the sweep does not own yet                                       | Left alone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Before any of that, the sweep reconciles each issue's labels with its evidence: it allows a write user's six Human moves, reverts anything else with one edited comment, treats evidence that someone else edited as void, and takes an `agent:*` Trigger label off a factory issue: [label ownership](labels.md).

The sweep never reads the event that woke it: every run re-derives each issue from the tracker, so a dropped or reordered event heals on the next run. It claims the oldest `factory:queued` issue first, up to `max_running` (3) Claims at once, never builds two tasks whose Allowed paths overlap, never plans a task that an open issue blocks, and never treats a spec issue as a task ([slots, path overlap and blockers](slots.md)); and only while the day's tokens allow: a Stage whose cap does not fit the Daily cap waits, and a smaller one may start first ([the Daily cap](budget.md)).

**The Kill switch** is the repository variable `AGENT_KIT_FACTORY_ENABLED`, and only exactly `true` turns the Factory on. Unset, empty, `TRUE`, `true ` or anything else drains it: the sweep reads nothing, claims nothing, moves nothing and merges nothing, and a Stage that is running finishes and is read from its evidence once the switch is on again: [pausing, the drain and `factory stop`](pause.md). No command sets it.

## The Claim

A Claim is one comment the engine writes:

```
<!-- factory:claim v=1 engine=workflow claim=<nonce> stage=plan attempt=1 run=<run id> expires=<ISO time> -->
```

`v` is the marker's version, and a reader that sees a version it does not know treats the comment as no Claim; a marker without `v` is read as version 1. `expires` is the Stage's job timeout plus 15 minutes. A release edits the marker in place, adding `released=<reason>`.

The sweep reads the issue's comments again after writing, and the Claim stands only if its own comment is the oldest live, unexpired Claim of that Stage by the engine's login (a Claim of another Stage does not compete: QA and security start together). If not, it releases its comment as `lost-race` and moves nothing. A Claim by any other login is never a Claim.

## The Stage

A Stage starts by `workflow_dispatch` of its Caller, `factory-<stage>.yml`, with `issue`, `attempt` and `claim` inputs. The Caller puts the nonce in its `run-name` (`factory-plan #7 attempt 1 claim=<nonce>`), which is how an expired Claim's run is cancelled. `factory-plan` wraps the plan reusable and leaves a plan comment or a failure note: see [the plan Stage](plan.md). `factory-build` wraps the implement reusable and leaves a pull request, a failure note or a Decision Request: see [the build Stage](build.md). `factory-review` wraps the review reusable and leaves the `factory/review` commit status: see [the review Stage](review.md). `factory-qa` calls the QA reusable, which posts the QA Report as the engine, then checks it and writes the `factory/qa` commit status: see [the QA Stage](qa.md). `factory-security` wraps the security audit reusable and writes `factory/security`: see [the security Stage](security.md). `factory-merge` is not a Stage: the merge gate dispatches it with `issue`, `pull`, `head` and `method` when `merge.mode` is `on`, and its `merge` job holds the App token ([the merge gate](merge-gate.md#merging-in-on)).

## The Dispatcher workflow

`examples/factory/factory-dispatcher.yml` is the blueprint Caller you copy. It wakes on `issues` (labeled, unlabeled, closed), `pull_request` closed, `workflow_dispatch` and a 15-minute `schedule`, and calls `factory-dispatcher-reusable.yml`, pinned to one Agent-kit tag. Leave its `permissions:` as they are (see [Permissions](#permissions)) and add no `concurrency:` to it. It passes `AGENT_KIT_FACTORY_ENABLED`, `AGENT_KIT_FACTORY_DAILY_TOKENS` and `AGENT_KIT_APP_BOT_ID` as inputs.

The reusable holds:

- **`GITHUB_TOKEN` only.** No secret and no App token. Its label and comment writes start no workflow, and it never dispatches itself.
- **One concurrency group**, `factory-dispatcher-<repository>`, with `cancel-in-progress: false` and `queue: max`, so runs queue and one writes at a time. A Stage run never holds it.
- **The default branch's tip**, checked out for every wake (never a pull request's ref), and `node .github/agent-factory/sweep.mjs`.
- **A sender check:** an `issues` or `pull_request` wake is acted on only when the sender is trusted. A person is trusted with write access (`admin`, `maintain` or `write`). The Factory's own App is trusted too, so a gate merge wakes the sweep at once, not up to 15 minutes later: the sender must be a `Bot` whose numeric user ID is exactly the one in `AGENT_KIT_APP_BOT_ID`, which [`factory setup`](setup.md) sets when it creates the App. A name never counts, since anyone may register an App; a `User` that carries the ID does not count; no lookup is made. Any other sender goes through the permission check, which a bot without write access fails, and the log names a Bot that did not match. With the variable unset no App is known. The next wake, or the schedule, sweeps what a skipped event left.

## The bundle

`.github/agent-factory/` is a Kit-owned path: `init` copies it, `upgrade` replaces it whole, and you never edit it. Its `sweep.mjs` is the sweep's modules joined into one file by `cli/src/factory/bundle.mjs`, a plain concatenation with no build tool. After you change a module under `cli/src/factory/`, rebuild it, and the bundle test fails until you do:

```bash
node cli/src/factory/bundle.mjs
```

## The tracker adapter

The sweep reads and writes only through named operations, each listed with its `github` mapping in `cli/src/factory/tracker/operations.mjs`. One sweep makes one GraphQL query, with one field per Factory state, so a label added a moment ago is never missed by a search index. The same query reads each issue's label timeline and each comment's last editor. Then one status read (every status, newest first) per distinct head of a linked pull request, and, for a `factory:building` task whose live Attempt's pull request has red CI, one read of that head's checks by name (`read-failed-checks`, for the [`ci-failed` note](build.md#the-note-red-ci-leaves)). `create-sub-issue`, `add-blocked-by`, `read-split-parent` and `close-issue` serve [a plan that splits](split.md). A state with more than 100 issues is cut at 100 and noted in the log.

Moving a state label adds the new label, then removes the old one. GitHub has no compare-and-swap on labels, so a sweep that stops between the two leaves an issue with two state labels, which the next sweep keeps one of: [label ownership](labels.md).

## `agent-kit factory sweep`

```bash
agent-kit factory sweep --repo owner/name --dry-run
```

Runs one sweep from the same module, over your `gh` login, and prints each action. `--dry-run` reads and prints without writing. The Kill switch comes from `AGENT_KIT_FACTORY_ENABLED` in the environment, else from the repository variable. A real sweep by hand writes Claims as your login, which the Actions sweep (as `github-actions[bot]`) does not recognise: use `--dry-run`, or turn the workflow off first. Exit codes: 0 swept or drained, 1 an action failed, 2 usage error.

## Known limits of this slice

- A `start-stage` dispatch that fails after the move to `factory:planning` leaves a live Claim and no run. The sweep waits for the Claim to expire (the Stage timeout plus 15 minutes) and retries, and that counts as an Attempt.
- A resumed Claim (a sweep that ended between the Claim and the move) is not held back by `max_running`.
- A state with more than 100 issues, or an issue with more than 100 comments, is read in part and noted in the log; the "oldest first" order holds only within the part read.
- The sweep reads three Stage checks by their creator: `factory/review` ([the review Stage](review.md)), and `factory/qa` and `factory/security` ([the security Stage](security.md)); the merge gate reads them again for the exact head ([the merge gate](merge-gate.md)). The build Stage reads each pull request's branch, address and its head's check rollup in the same GraphQL query; only a red build head's checks are then read by name.
- A queued issue without `ready-for-agent` has any live Claim of the engine released as `stopped` before it moves to `factory:needs-decision`.

## Not built yet

The sweep starts the QA and security Stages from `factory:checking`. `factory-qa` calls a QA reusable that posts the QA Report as the engine, "no manual QA needed" or a held report ([qa](qa.md#how-qa-is-declared)), so QA no longer stops a task at `checking`: a held report reads `passed; held 1` and the merge gate holds the task for a person. What a task needs to reach `factory:ready-to-merge` is every Stage check passing on the head ([the security Stage](security.md) has its own limits).

## The engine interface

An engine supplies exactly what the sweep's shell cannot: start-a-Stage, cancel-a-Stage, start-a-merge and its identity. The Workflow engine does it by `workflow_dispatch` of a Caller; the Orchestrate engine ([`factory run`](engine.md)) by a pipeline in a Launcher sandbox. Two optional fields let an engine say more. `assignee` is a login the sweep adds to a task when it writes that engine's Claim (best effort: a refused assignment does not undo the Claim). `stages` lists the Stages the engine can run: the shell drops a `claim` or `start-stage` of any other Stage, with the moves that follow it, and says so once, so the task waits instead of spending an Attempt. A Claim released `engine-restart` (the Orchestrate engine, at its start) reads as an `error`.

## Permissions

The token is `GITHUB_TOKEN`, with exactly these five permissions, each the least the sweep's calls need. The reusable and both Callers carry the same list and a comment for each, and a contract test holds the exact set.

| Permission             | What uses it                                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contents: write`      | the merge gate's update of a behind branch (PUT pulls/<n>/update-branch).                                                                                                        |
| `issues: write`        | the Factory state labels, Claims, gate and note comments, sub-issues, closing a parent.                                                                                          |
| `pull-requests: write` | the merge gate's branch update (it asks for pull request write too), the reads of a pull request, and closing an earlier Attempt's superseded pull request with its one comment. |
| `actions: write`       | starting each Stage's and the merge's Caller by workflow_dispatch, and cancelling an expired Claim's run.                                                                        |
| `statuses: write`      | the merge gate's copy of the Stage checks to a new head.                                                                                                                         |

Nothing else is granted: no `id-token`, no `packages`, no `workflows`.
