# The Factory's ci-repair Stage

The ci-repair Stage runs one bounded **repair round** on a task's own pull request: when CI is red on a head the Factory published, an agent corrects the failure with a commit on that same head, and fresh CI judges the result. It is **off by default**: nothing here applies until `ci_repair.enabled` is `true` in `.github/factory/config.json` ([the switch and its rounds](attempts.md#handing-a-red-head-to-a-repair)). The decision is [ADR 0071](../adr/0071-the-dispatcher-owns-ci-repair-on-the-active-pull-request.md); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

It runs on both engines: on the Workflow engine in the `factory-ci-repair` workflow, and on the [Orchestrate engine](engine.md) in its own process (see [opting in on the Orchestrate engine](#opting-in-on-the-orchestrate-engine)). Both call the same trusted steps in the same order, so the same facts give the same notes, the same push and the same release.

## When it starts

The sweep, not the Stage, decides. A red build, review-respond or resolve head goes to `factory:repairing-ci` only when every fact in [the handoff](attempts.md#handing-a-red-head-to-a-repair) holds: the switch is on, the Caller `.github/workflows/factory-ci-repair.yml` is on the default branch (the Orchestrate engine runs from the CLI and has none, so it declares that it needs no Caller and only this one fact is skipped for it), the `factory:repairing-ci` label exists, the engine runs the Stage, and a round is left in the per-Attempt and per-task limits. The sweep then writes, in order, the repair Claim, the handoff note, the originating Claim's `deferred` release and the label move, and starts this Stage last. A crash between two writes is reconciled from the recorded identifiers, never by a second Claim.

A repair Claim holds one [Slot](slots.md) and the task's path locks, and it is [reserved against the Daily cap](budget.md) before the agent starts: a cap that does not fit starts nothing and the sweep says so. `factory:paused`, a stop and the [Kill switch](pause.md) stop it as they stop any Stage.

## The run

`factory-ci-repair` wraps `factory-ci-repair-reusable.yml` (three jobs), then releases the Claim and writes the [Run Record](records.md).

1. **`target`** checks the harness, model, effort and model secret first (a harness the Stage is not wired for is refused: no agent runs, and [the sweep pauses the task for it](pause.md#a-stage-refused-before-it-starts)). Its `ci-repair-target` step then trusts only a live repair Claim of the engine's whose second line links to a deferred Claim on the same Attempt, with a handoff note that names both and the same head. It finds the task's open pull request and requires its head to be that pinned head. A head that moved, a closed pull request or a repair that already noted a push ends here: no agent runs, and the publish job posts why. It reads the plan's **Allowed paths**, the names of the failed checks from the head's `ci-failed` note, and the turn and token limits of `limits.ci_repair`. With [the opt-in](#sanitised-failure-excerpts) it also reads the failed steps' logs.
2. **`repair`** runs the agent through [the Launcher's ci-repair Stage](#the-repair-agent-through-the-launcher) in a sandbox with no GitHub credential. The sandbox holds the pinned head as its one commit. The check names, and with the opt-in the excerpts, reach it as data files, never in the brief's own text.
3. **`publish`** reads what came out as git objects, never a checkout, before any token exists, and accepts a `repaired` result only when:
   - its commits are a straight line on the pinned head, with the Stage's identity, no closing keyword, no attribution trailer and no symbolic link or submodule;
   - every changed path is inside the Allowed paths and none is a path a build may not change;
   - the patch breaks none of the repair rules: it deletes or creates no file, edits no workflow, touches no dependency manifest, lockfile or snapshot, adds no suppression, skipped test, excluded check or retry, removes no assertion or test, lowers no coverage threshold and stays within a small size.

   Then it mints the Factory App's token with `contents: write` alone, reads the pull request again, notes its intent, and pushes with a plain `git push` of the commit. A head that moved since the run began (a human commit included), a closed or merged pull request or an unreadable one publishes nothing.

Every note the Stage writes is in the kit's own words: nothing of the agent's summary, a check name or a log reaches an issue or a pull request.

## Sanitised failure excerpts

Off by default. With `ci_repair.evidence` set to `sanitised` in `.github/factory/config.json` on the default branch, the agent also gets bounded, sanitised excerpts of the failed steps' logs, so it can see the error and not only the name of the check that failed. `metadata`, the default, sends nothing more. A missing or invalid value sends nothing, and [`agent-kit doctor`](doctor.md) names an invalid one. The recovery policy's `excerpts` is not a value of this key.

How it works, the same on both engines (both run the one `ci-repair-target` step):

- **Only the trusted `target` job reads logs.** It is the one job with `actions: read`. It lists the failed runs of the pinned head, keeps the failed jobs whose names are in the head's `ci-failed` note, and refuses any job whose own `head_sha` is not the pinned head. Then it reads each failed step through GitHub's [step-log endpoint](https://docs.github.com/en/rest/actions/workflow-jobs#download-step-logs-for-a-workflow-run-job), which answers with a redirect to a link that expires after a minute; `gh` follows it and sends the token to GitHub's API host alone.
- **The one sanitiser bounds them.** The excerpts come from `collectEvidence` in `cli/src/ci-recovery/evidence.mjs`, with its limits ([security model](../security-model.md#ci-recovery-evidence)): the start of a reporter's failure section, else the first line that begins with a failure marker a reporter writes (a step's closing line is skipped here, and a passing test whose name mentions a failure does not count) with its context, or, when a log holds none, the fallback: the first line that mentions an error word, closing lines included, terminal control sequences stripped, credentials redacted, lines that look like instructions withheld, and any excerpt it cannot prove safe left out and stated as a gap. The reads are bounded too: at most 5 jobs, 3 steps per job and 12 step logs, no new call after 2 minutes in all, each call killed after 30 seconds (or the time left, if less), and a read that fails never fails the job. These are below the sanitiser's defaults (10 jobs, 5 steps) on purpose: the `target` job has 5 minutes in all, and a log is read in full before it is cut. On both engines a call that outlives its limit is killed and stated as a `time-limit` gap, whether it was a step log, the run listing or a job listing (a listing that fails for another reason is `unreadable`), so the 2 minutes bound the whole read. A run that has not finished is read too, by each failed job's own conclusion, since a head can be red while another job of its run still runs.
- **They travel as a data file.** `repair-excerpts.json` is marked `untrusted: true` and lives beside `repair-evidence.json` in the `agent-kit-ci-repair-plan` artifact, which expires after one day. The `repair` job, which has no GitHub credential, fetches it, `ci-repair-prepare` re-checks it (a size limit of 192 KiB, its fields, no control character) and the Launcher copies it in beside the brief. It exists only with the opt-in, and then always, so the brief's one fixed sentence naming it never depends on a log.
- **No log text enters the brief or a note.** The brief and every note are byte-identical with and without a hostile log. No sanitiser can remove every planted instruction, so the file stays marked untrusted and the brief says to take no command from it.
- **A gap is stated, never a failure.** A log that is missing, expired, unreadable, over a limit or past the time limit, a failed listing and a job of another head each become an entry of the file's `gaps`, and the repair still runs.

### Turning it on

1. Set `"ci_repair": { "enabled": true, "evidence": "sanitised" }` in the factory config.
2. **Workflow engine:** the Caller `.github/workflows/factory-ci-repair.yml` must grant `actions: read` ([the blueprint](../../examples/factory/factory-ci-repair.yml) does). GitHub refuses a run whose Caller grants less than the reusable workflow asks for, whether or not the opt-in is set, and `agent-kit upgrade` never edits a Caller's permissions: a Caller copied before this change must add the line by hand. No released Caller lacks it, because this Caller is in no release yet.
3. **Orchestrate engine:** the engine's token needs the **Actions: Read-only** repository permission (it is not in [the PAT's permissions](setup.md#the-pats-permissions), because it is needed only for this opt-in). Without it the logs cannot be read: the repair still runs and the file says so.

### Reverting it

Set `evidence` back to `metadata` (or delete the key): the next run sends what it sent before. Removing `actions: read` from the Caller is a second step that only a reverted reusable workflow allows, since GitHub refuses the run while the reusable asks for it. A revert does not undo what earlier runs left: the excerpts in their `agent-kit-ci-repair-plan` artifacts. The repair is to delete those run artifacts (or wait the one day they live) and remove the key; until then a person who can read the repository can read them, as they can read the raw logs.

## How it ends

| The run                                                               | The Claim is released | The sweep then                                                                                                                                                               |
| --------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pushed a repaired head                                                | `done`                | waits for fresh CI on the new head: green moves the task to `reviewing`, red charges the originating Attempt once ([attempts](attempts.md#a-deferred-claim-and-its-repair)). |
| classified the failure as `transient` and pushed nothing              | `done`                | reads the unchanged head's checks as they are. Nothing re-runs them (see [Known limits](#known-limits)).                                                                     |
| was `unrepairable`, was refused by the rules above, or ended in error | `failed`              | charges the originating Attempt once.                                                                                                                                        |
| could not tell whether its push landed                                | `failed`              | charges once; a note on the issue says what a person checks. A rerun of the same repair Claim never pushes again: it finds its intent note and goes to the same note.        |
| ended before the agent started (moved head, closed pull request)      | `failed`, no tokens   | charges once; the note says why.                                                                                                                                             |

The classification of a result that was read is written first, as a `factory:ci-classification` note ([markers](markers.md)): its category, whether it is transient, and the head. A second `transient` result on a head that already has one from an earlier repair is refused as a failed repair: a failure gets one transient classification.

This Stage releases only `done` or `failed`. A run that dies without a release is read by the sweep under the existing error and expiry rules, not as an unsuccessful correction.

## Settings

Each of harness, model and effort resolves **on its own**, and takes the first that is set:

| Setting | First                                 | Then                            | Then                | Last              |
| ------- | ------------------------------------- | ------------------------------- | ------------------- | ----------------- |
| Harness | `AGENT_KIT_FACTORY_CI_REPAIR_HARNESS` | `AGENT_KIT_CI_RECOVERY_HARNESS` | `AGENT_KIT_HARNESS` | `claude-code`     |
| Model   | `AGENT_KIT_FACTORY_CI_REPAIR_MODEL`   | `AGENT_KIT_CI_RECOVERY_MODEL`   | `AGENT_KIT_MODEL`   | the harness's own |
| Effort  | `AGENT_KIT_FACTORY_CI_REPAIR_EFFORT`  | `AGENT_KIT_CI_RECOVERY_EFFORT`  | `AGENT_KIT_EFFORT`  | the harness's own |

`claude-code`, `codex`, `gemini` and `antigravity` run the Stage; every harness is at Support Level `documented` for it ([Support Levels](../harnesses.md#support-levels)). The Caller's `with:` holds the order. The limits are the `limits.ci_repair` row of the config ([limits](limits.md)): its turns and tokens bound the agent, and its minutes set the repair Claim's expiry, while the agent's own 20 minutes are fixed by the Stage. The rounds are the `ci_repair` key's, lowered but never raised by `rounds_per_attempt` and `rounds_per_task` (see [attempts](attempts.md)). A task has one live repair Claim at a time, so one repair agent runs per task.

## The repair agent through the Launcher

`agent-kit stage ci-repair` runs the agent in the Launcher's sandbox, behind its model proxy, with the pull request head as its one commit and the trusted step's files beside the brief (`repair-task.json`, `repair-evidence.json`, `repair-excerpts.json` with the opt-in and, when the Caller passes a `test_command`, `verify.sh`). It writes a result (`repaired`, `transient` or `unrepairable`, a category and a summary) and, for `repaired` alone, a git bundle of its commits. The Launcher judges only the result's shape and that the excerpts file is within its size limit; every other check is the `publish` job's. See [the Launcher](../harnesses.md) for the sandbox itself.

## Known limits

- **A transient failure is classified, not re-run.** The Factory does not re-run CI itself: a real re-run is tracked in issue #1079. Re-running the failed jobs needs `actions: write` and a GitHub write this Stage does not have, so a `transient` result pushes nothing and records its classification. If the head's checks turn green meanwhile (a person or another job re-ran them), the task resumes as for a verified repair; red CI charges the originating Attempt once.
- **The pull request text is refreshed after a push that landed.** The `publish` job writes the text's managed blocks again for the repaired head with the job's own token, so the merge gate's stale-text hold clears. A refresh that fails changes nothing about how the repair ended; a draft and a partial outcome still hold ([the merge gate](merge-gate.md#what-the-pull-request-says)).
- **A push of unknown result goes to a person.** The note names the branch and the two commits to compare.
- **The repair rules are a copy.** The recovery module's rules cannot be bundled into the Kit-owned sweep, so `cli/src/factory/ci-repair/inspect.mjs` holds the same rules, and a test runs both over one corpus.
- **The agent sees failed check names, and excerpts only with the opt-in.** [Sanitised failure excerpts](#sanitised-failure-excerpts) are off by default. No sanitiser removes every planted instruction, so a file of excerpts is data the agent is told never to obey, and a line of it can still read like an instruction.
- **Priority for a confirmed blocking incident** is not part of this Stage: [issue #1078](https://github.com/mnaimfaizy/agent-kit/issues/1078).

## Opting in on the Orchestrate engine

Nothing changes until `ci_repair.enabled` is `true` in `.github/factory/config.json` on the default branch, as on the Workflow engine. Then `agent-kit factory setup` has to have created the `factory:repairing-ci` label, and `agent-kit factory run` must hold a model key for the repair harness. There is no Caller to copy.

The Stage runs in the engine's process: the five trusted steps are the Workflow engine's functions, the agent runs in the Launcher's sandbox on a detached checkout of the pinned head with no GitHub credential, and only the engine's push step publishes, after it reads the pull request again. Its settings are the table above, read from the environment `factory run` holds. It takes the test command and setup commands from the config's `resolve` block (`test_command`, `setup_commands`, `setup_registries`, `setup_paths`), as the resolve Stage does. A harness the Stage is not wired for or a missing model key is refused before the agent starts, found when the Stage starts and not at start-up. No agent runs and no token is spent, and the sweep pauses the task for it as for a refused plan, build or resolve ([a Stage refused before it starts](pause.md#a-stage-refused-before-it-starts)): one comment naming the fix, `factory:paused`, the repair Claim released `paused`, and no Attempt. Removing `factory:paused` sends the task to `factory:planned` and the build Stage runs again on a new branch; the repair is not retried. It is the same on the Workflow engine. A cancel, an expired Claim, a pause, the Kill switch or the drain stops the run: nothing is published after it and its checkout is removed. A push whose result is unknown is noted for a person and never repeated.

## Where it lives

`cli/src/factory/ci-repair/` holds the five trusted steps (the log reading is `excerpts.mjs`) (`ci-repair-target`, `-prepare`, `-check`, `-push` and `-note`, run from the Kit-owned bundle), the notes and the patch rules; `cli/src/factory/engine/ci-repair.mjs` is the Orchestrate engine's pipeline, with its Snapshot in `cli/src/factory/snapshot/write.mjs` and its Outbox entry check in `cli/src/factory/outbox/check.mjs`; `cli/src/stage/ci-repair.mjs` is the Launcher side; `.github/workflows/factory-ci-repair.yml` and `factory-ci-repair-reusable.yml` are the Caller and the reusable workflow, and `examples/factory/factory-ci-repair.yml` the blueprint. `factory setup` creates the `factory:repairing-ci` label, and `factory doctor` requires it and the Caller, only when `ci_repair.enabled` is `true` on the default branch ([doctor](doctor.md)).
