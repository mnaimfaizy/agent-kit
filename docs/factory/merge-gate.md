# The merge gate (off and shadow)

The merge gate decides, for each `factory:ready-to-merge` task, what it would do with the pull request's **exact head**, and says so in one comment. In `off` and `shadow` it merges nothing: the real merge (`on`) is a later ticket of [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500), as are the Daily cap and Run Records. The hard calls are ADRs [0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md) and [0041](../adr/0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

## `merge` in the factory config

```json
"merge": { "mode": "off", "auto_tiers": ["low"], "method": "squash" }
```

`mode` is `off` (default), `shadow` or `on`. The config is a Guarded path and the sweep reads it from the default branch. A missing file or key is `off`; a file or value the sweep cannot read keeps the mode `off` and says why in the log, so a typo never turns the gate on. `auto_tiers` takes `low` and `medium`; `high` is dropped whatever the file says. `on` acts as `shadow` until the merge ticket lands, and the sweep notes that.

## The decision

`cli/src/factory/gate/gate-core.mjs` is a pure function from facts to one decision. Its suite is `scripts/factory-gate-core.test.mjs`, one fixture per fact holding and failing (`scripts/fixtures/factory/gate/`).

| Decision           | When                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `merge <head>`     | Every fact holds. In `shadow` the comment says "would merge"; at most one per sweep in `on`.  |
| `update`           | The only thing in the way is that the branch is behind the base, with no conflict (`shadow`). |
| `hold <reasons>`   | At least one fact fails, or cannot be read.                                                   |
| `back to checking` | The head has no passing QA and security check by the engine: the head moved.                  |
| `merged`           | A person merged the pull request: the task is recorded as `merged`.                           |

The facts, each read for the exact head:

- the mode, and the **tier**: the highest of the plan's, the risk rules applied to the final diff's real paths (and to a diff over 400 lines as size `l`), and a person's `risk:<tier>` label. The rules are read from the base branch; a missing or unreadable file, a plan that cannot be read or a diff that cannot be read makes the tier `high`. A tier outside `auto_tiers` holds as `tier <t>`; when that is the only hold, the comment reads `held: tier <t> only (would merge at <sha>)`.
- the three Stage checks, by creator (the engine's identity): QA and security must be `success` or the task goes back to checking; QA must read exactly `passed` (`passed; held <n>` holds), security exactly `passed`, review `success`. A trailing ` (carried from <sha7>)` is removed first, and only when `<sha7>` is the head the gate itself updated from.
- required CI from the ruleset: every required status context (a `factory/*` one is never counted) is `success` on the head. A ruleset that requires none holds, since there is then no CI fact to rest on.
- base green: the base branch tip's checks all succeed.
- the diff inside the plan's Allowed paths, and touching no **Guarded path** (`.github/factory/**`, `.github/workflows/**`, `.github/agent-factory/**`), judged on the base copy of the rules and config.
- not paused, the Kill switch on, and the head up to date with the base.

A fact the shell cannot read (a failed read, a diff GitHub cut short, a mergeability GitHub is still computing) arrives as unknown and **holds**: the gate fails closed. A paused task is frozen by the sweep before the gate is reached, as every Stage is. A drained Factory (a Kill switch that is not exactly `true`) holds every decision: no gate comment, no update, no merge ([pausing](pause.md)).

## The comment

One comment per pull request, found by `<!-- factory:gate v=1 head=<sha> ... -->` among the engine's own comments, edited in place, and not written again when its text is unchanged.

- `off`: the tier, the holds (or "No holds"), and "Mode is off: a person merges."
- `shadow`: "Would merge at `<sha>`", or "Held: ..." with the reasons.

`off` writes only this comment: it never updates a branch or writes a status.

## Update and carry-over

In `shadow`, a branch that is behind, with nothing else holding, is updated through GitHub's update-branch API, with the head the gate read as `expected_head_sha`. The comment first records `updating=1` for that head. On the next sweep the head is a new one, and the gate copies the three Stage checks to it, each with ` (carried from <sha7>)`, only if:

1. the new head descends from the recorded old head,
2. the files the update brought in are none of the pull request's files (so the base side changed none of what the Stages judged), and
3. the old head still has all three checks by the engine, passing.

Anything else, a conflict included, leaves the new head with no checks, so it goes back to `checking` and all three Stages run again. A head that moves any other way (a fix push) is the same.

## Known limits

- The Workflow engine's sweep runs as `github-actions[bot]`. A branch update made with `GITHUB_TOKEN` starts no workflows, so the updated head's CI does not run and the gate holds on required CI. The App token that fixes this belongs to the merge ticket (ADR 0041).
- The dispatcher workflows gain `contents: write` (update-branch) and `statuses: write` (the carry-over). The sweep still checks out the default branch with no credentials persisted.
- A task whose pull request a person merged is read from its closed issue: the `ready-to-merge` read also takes closed issues, newest first, 100 at most.
- A `ready-to-merge` task that goes back to `checking` waits there: starting the Stages again on a new head is the Dispatcher's later work.
