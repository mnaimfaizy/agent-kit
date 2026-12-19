# The merge gate

The merge gate decides, for each `factory:ready-to-merge` task, what it would do with the pull request's **exact head**, and says so in one comment. In `off` and `shadow` it merges nothing. In `on`, a task whose every fact holds and whose tier is in `auto_tiers` is merged by a dispatched `factory-merge` job, at the exact head, and a bad merge trips the gate back to `shadow` ([the trip](#the-trip)). The gate spends no tokens, so the [Daily cap](budget.md) does not hold it; the [Orchestrate engine](engine.md) runs the same gate in its sweep. The hard calls are ADRs [0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md) and [0041](../adr/0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

## `merge` in the factory config

```json
"merge": { "mode": "off", "auto_tiers": ["low"], "method": "squash" }
```

`mode` is `off` (default), `shadow` or `on`; `method` is the merge method `factory-merge` uses (`squash` by default, or `merge` or `rebase`). The config is a Guarded path and the sweep reads it from the default branch. A missing file or key is `off`; a file or value the sweep cannot read keeps the mode `off` and says why in the log, so a typo never turns the gate on. `auto_tiers` defaults to `[low]`, takes `medium` too, and `high` is dropped whatever the file says, so the riskiest work always has a person merge it. `on` merges only while the gate is not tripped.

## The decision

`cli/src/factory/gate/gate-core.mjs` is a pure function from facts to one decision. Its suite is `scripts/factory-gate-core.static.test.mjs`, one fixture per fact holding and failing (`scripts/fixtures/factory/gate/`).

| Decision           | When                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `merge <head>`     | Every fact holds. In `shadow` the comment says "would merge"; in `on` the sweep dispatches `factory-merge`, at most one per sweep.           |
| `update`           | The only thing in the way is that the branch is behind the base, with no conflict (`shadow` and `on`).                                       |
| `resolve`          | The head conflicts with the base, and nothing else holds that a resolution cannot change ([below](#a-conflicted-head)).                      |
| `hold <reasons>`   | At least one fact fails, or cannot be read, including a [draft, unfinished work, stale text or unmet evidence](#what-the-pull-request-says). |
| `back to checking` | The head has no passing QA and security check by the engine: the head moved.                                                                 |
| `merged`           | A person merged the pull request: the task is recorded as `merged`.                                                                          |

The facts, each read for the exact head:

- the mode, and the **tier**: the highest of the plan's, the risk rules applied to the final diff's real paths (and to a diff over 400 lines as size `l`), and a person's `risk:<tier>` label. The rules are read from the base branch; a missing or unreadable file, a plan that cannot be read or a diff that cannot be read makes the tier `high`. The pull request's own Merge risk is reassessed from the diff by [`risk-assessment.mjs`](risk.md); the gate's tier here is still the one `gateTier` computes. A tier outside `auto_tiers` holds as `tier <t>`; when that is the only hold, the comment reads `held: tier <t> only (would merge at <sha>)`.
- the three Stage checks, by creator (the engine's identity): QA and security must be `success` or the task goes back to checking; QA must read exactly `passed` (`passed; held <n>` holds), security exactly `passed`, review `success`. A trailing ` (carried from <sha7>)` is removed first, and only when `<sha7>` is the head the gate itself updated from.
- required CI from the ruleset: every required status context (a `factory/*` one is never counted) is `success` on the head. A ruleset that requires none holds, since there is then no CI fact to rest on.
- base green: the base branch tip's checks all succeed.
- the diff inside the plan's Allowed paths, and touching no **Guarded path** ([below](#guarded-paths)), judged on the base copy of the rules and config.
- the pull request itself ([below](#what-the-pull-request-says)): not a draft, complete work, text written for this head, required evidence verified on this head, and no Risk tier above the one the text records.
- not paused, the Kill switch on, and the head up to date with the base.

A fact the shell cannot read (a failed read, a diff GitHub cut short, a mergeability GitHub is still computing) arrives as unknown and **holds**: the gate fails closed. A paused task is frozen by the sweep before the gate is reached, as every Stage is. A drained Factory (a Kill switch that is not exactly `true`) holds every decision: no gate comment, no update, no merge ([pausing](pause.md)).

### What the pull request says

The gate reads two more facts from the pull request, on both engines: whether it is a **draft**, and the **state line** in its body, one HTML comment the kit's shared renderer writes ([the pull request](build.md#the-pull-request)). The state line names the head the text was written for, how the work ended, the Risk tier the diff gave, the evidence kinds the change owes and the records that show them. Each of these holds, and only a person decides past it:

| Reason                                                                              | When                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `draft pull request`                                                                | The pull request is a draft. A partial, blocked or failed run opens as a draft.                                                                                                                                                                                                                                                                     |
| `partial work: a person decides` (also `blocked`, `failed`)                         | The state line says the work did not complete.                                                                                                                                                                                                                                                                                                      |
| `pull request text is for <sha7>, not this head`                                    | The head moved since the text was written. A review fix, a CI repair push, a conflict resolution and a QA result refresh it; a push by a person does not, so refresh it with `agent-kit pr open --refresh-pr <number>` (below). A head the gate itself updated from keeps its text, because the update brought in none of the pull request's files. |
| `required evidence not met: <kind> (<why>)`                                         | A kind the change owes has no record, only a record that is not verified, or a verified record taken on another head ([evidence](qa.md#revision-evidence)).                                                                                                                                                                                         |
| `Merge risk was not assessed`                                                       | The state line carries no tier.                                                                                                                                                                                                                                                                                                                     |
| `risk rose to <tier> since the text was written`                                    | The diff and the rules now give a higher tier than the text records. Refresh the text, so a reader sees why.                                                                                                                                                                                                                                        |
| `risk high in the pull request text`                                                | The text records `high` while the gate's own tier is lower.                                                                                                                                                                                                                                                                                         |
| `draft state unreadable` or `pull request text unreadable: no agent-kit state line` | The shell could not read the draft flag, or the body has no readable state line (a body a person wrote, a state line a person edited, or a pull request opened before this check).                                                                                                                                                                  |

A `high` tier is never an auto tier, so a high-risk pull request is held in `shadow` and `on` as `tier high` whatever `auto_tiers` says, and a person reviews and merges it. These holds apply in every mode, so the comment in `off` and `shadow` lists them too; no mode merges while one holds, and none of them changes what `off`, `shadow` and `on` do when nothing holds. The same decision runs in the sweep of both engines ([the engine](engine.md#the-merge-gate-on-both-engines)).

To recover from a hold on the text, refresh it for the current head: `agent-kit pr open --refresh-pr <number>` (or `node .github/agent-factory/sweep.mjs open-pr --refresh-pr <number>` in a workflow). It rewrites only the kit's blocks, [keeps what a person wrote](build.md#refreshing-the-text), and refuses, writing nothing, on a body it did not write. A draft is marked ready by a person, after the text says what is left.

### Guarded paths

A pull request that touches one is always `high`, is a hold reason itself, and is never auto-merged; the resolve Stage leaves a conflict in one to a person. The list is the Kit's, fixed in `cli/src/factory/gate/guarded.mjs`, so a pull request cannot shorten it:

<!-- generated:factory-guarded-paths -->

- The Factory's own control files: `.github/factory/**`, `.github/workflows/**` and `.github/agent-factory/**`.
- The trust anchors the security Stages read from the default branch: `.security/**`, `.agent-kit/harnesses/**`, `security/threat-model.md` and `security/findings-ledger.md`.

<!-- /generated:factory-guarded-paths -->

A Consumer whose security Caller reads its Threat pack from other paths adds a `high` risk rule for them.

## Merging in `on`

When the decision is `merge` and the gate acts as `on`, the sweep writes the gate comment ("Every fact holds at `<sha>`: the merge job merges that exact head.") and dispatches the `factory-merge` Caller (`examples/factory/factory-merge.yml`) with `issue`, `pull`, `head` and `method`. At most one merge is dispatched per sweep, so merges are serial.

The Caller has two jobs, and nothing runs unless `AGENT_KIT_FACTORY_ENABLED` is exactly `true`:

1. **`merge`** first refuses unless the pull request is on the task's own `factory/<issue>/attempt-<n>` branch and the engine's own gate comment says it decided to merge exactly that head (`workflow_dispatch` takes any inputs from someone with write access, so the job does not trust them), then mints the Factory App's one-hour token for this repository alone (Contents and Pull requests write, from `AGENT_KIT_APP_ID` and `AGENT_KIT_APP_PRIVATE_KEY`, the App `factory-build` already uses) and runs `node .github/agent-factory/sweep.mjs merge-run`. That step re-reads the pull request, refuses unless it is open at the head the gate judged, then runs `gh pr merge <n> --match-head-commit <sha> --<method>`; a squash also passes `--subject` (the pull request's title and ` (#<n>)`) and `--body` (its body), read in that step and capped, and the step refuses if the last paragraph of that message has a `Co-authored-by:` or `Signed-off-by:` line ([the security model](../security-model.md)). GitHub itself refuses the merge if the head moved between the read and the merge. There is no `--admin`, no `--auto` (GitHub's native auto-merge) and no merge queue, and a workflow contract test (`scripts/factory-merge-workflow-contract.test.py`) holds all three. The App's token is why the merge starts the base branch's `push` workflows, which a `GITHUB_TOKEN` merge would not.
   The `merge` job runs in the `factory-publish` environment, where [`factory setup`](setup.md) stores the App's key. Required reviewers on that environment would hold the merge until someone approves it.
2. **`record`** holds `GITHUB_TOKEN` alone and runs `merge-record`: once GitHub says the pull request merged at that head, by the App (a person's merge is never recorded as the gate's), the engine's gate comment is rewritten to read "merged at `<sha>`". Statuses and comments stay on one identity, the engine's, which is how the report tells a gate merge from a person's.

Merges are queued in one concurrency group and never cancelled. A second dispatch for the same decision finds the pull request already merged and only records it. The next sweep reads the merged pull request and records the task as `merged`.

## The trip

A **revert** of a pull request the gate merged, or a **`regression` issue** that links one, within 7 days of that merge, trips the gate. While it is tripped the gate acts as `shadow`: its comments say "Would merge" and a person merges. The evidence is read by the same code `factory report` uses, from the closed Factory issues of the last 30 days.

The trip is remembered on the **Factory control issue** (the one `factory setup` pins), as a comment the engine writes:

```text
<!-- factory:trip v=1 at=<time of the revert or regression> state=tripped -->
```

To leave the trip, a person with write access edits that comment and changes `state=tripped` to `state=cleared`. That alone does not turn the gate back on: it returns to `on` only when the **shadow bar is also met again, counted from the trip**, for every tier in `auto_tiers`. The bar is `gateSection` in `cli/src/factory/report/gate-section.mjs`, the function `factory report --gate` prints, given the trip's time so that decisions confirmed before it do not count. Until then the gate keeps acting as `shadow`, and its comments are the record that builds the bar.

A clearing by the engine, by someone without write access, or one the gate could not check leaves the trip standing. A newer revert or regression than the marker's `at` trips the gate again, whatever the old marker says. Any read the gate cannot make (the control issue, the evidence, who has write access) leaves it acting as `shadow`: it fails closed.

## A conflicted head

The sweep reads `mergeable` before the gate too: it starts no review, QA or security Stage on a head that conflicts, or whose mergeability GitHub has not worked out yet ([the Dispatcher](dispatcher.md#a-conflicted-pull-request-head)). So the gate meets a conflict only when it appears after those Stages passed, usually because another pull request merged first.

At the gate a conflicted head is decided `resolve` in every mode, whatever its tier, review or head CI, and the sweep moves the task to `factory:resolving` ([the resolve Stage](resolve.md)). It holds instead, as `conflicts with the base`, when something else is in the way that a resolution cannot change: the base is red or unreadable, a changed file is outside the Allowed paths or on a Guarded path (or the files or paths cannot be read), the task is paused, or the Kill switch is off. It holds the same way on an engine that does not run the resolve Stage. Either way the sweep notes the conflict on the issue, once per head: `<!-- factory:note v=1 reason=conflict head=<sha> base=<sha> -->`. The gate comment is edited over by a later sweep; the note stays, and [`factory report`](report.md#conflicts) counts it. A branch that is behind with no conflict is [updated](#update-and-carry-over) and nothing is noted.

## The comment

One comment per pull request, found by `<!-- factory:gate v=1 head=<sha> ... -->` among the engine's own comments, edited in place, and not written again when its text is unchanged.

- `off`: the tier, the holds (or "No holds"), and "Mode is off: a person merges."
- `shadow`: "Would merge at `<sha>`", or "Held: ..." with the reasons. While the gate is tripped, a line says so.
- `on`: "Every fact holds at `<sha>`: the merge job merges that exact head", then "merged at `<sha>`" once it has; or "Held: ...". A task whose tier is its only hold reads `Held: tier <t> only (would merge at <sha>)` in `shadow` and `on` alike, so a tier outside `auto_tiers` builds its own shadow record.

`off` writes only this comment: it never updates a branch or writes a status.

## Update and carry-over

In `shadow` and in `on`, a branch that is behind, with nothing else holding, is updated through GitHub's update-branch API, with the head the gate read as `expected_head_sha`. The comment first records `updating=1` for that head. On the next sweep the head is a new one, and the gate copies the three Stage checks to it, each with ` (carried from <sha7>)`, only if:

1. the new head descends from the recorded old head,
2. the files the update brought in are none of the pull request's files (so the base side changed none of what the Stages judged), and
3. the old head still has all three checks by the engine, passing.

Anything else, a conflict included, leaves the new head with no checks, so it goes back to `checking` and all three Stages run again. A head that moves any other way (a fix push) is the same. A head [the resolve Stage](resolve.md) pushed never gets a carried check.

## Known limits

- The Workflow engine's sweep runs as `github-actions[bot]`. A branch update made with `GITHUB_TOKEN` starts no workflows, so the updated head's CI does not run and the gate holds on required CI: only the merge itself uses the App token, so a person pushes or re-runs CI on an updated head.
- A merge GitHub refuses for a reason the gate cannot see (a ruleset it cannot read, a head that moved) fails the job, and the next sweep judges the pull request again: it dispatches again for a head that is still every-fact-holding. The failed run's log says why.
- If `record` fails after a successful merge, the gate comment never reads "merged at", so the report counts that merge as a person's and the trip cannot see it. The job's log says so; re-run the `record` job.
- The trip's memory is the marker comment and 30 days of evidence. The control issue's comments are read in full, 100 a page by cursor, so the marker, a live lease and the day's budget notice are found wherever they sit. A page that cannot be read, or an issue past 10,000 comments, makes the trip unreadable: the gate acts as `shadow`, never `on`. The control issue is the oldest open issue, opened by a person with write or admin access, whose body carries `<!-- factory:control v=1 -->` (the unversioned marker is also read): do not let another issue carry it.
- A trip that lands after a merge was dispatched is not seen by that queued run; the next sweep acts as `shadow`.
- The merge dispatch waits for a sweep: a gate that is `on` merges within one 15-minute schedule or the next event wake, not at the instant CI turns green.
- The dispatcher workflows gain `contents: write` (update-branch) and `statuses: write` (the carry-over). The sweep still checks out the default branch with no credentials persisted.
- A task whose pull request a person merged is read from its closed issue: the `ready-to-merge` read also takes closed issues, newest first, 100 at most.
- A `ready-to-merge` task that goes back to `checking` waits there: starting the Stages again on a new head is the Dispatcher's work, and starts when the sweep next takes the task.
