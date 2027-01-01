# Pausing, the drain and `factory stop`

A person can stop one task, drain the whole Factory, or stop it at once, and lose no work. None of the three is an Attempt.

| To stop                    | Do                                                     | What happens                                                                                   |
| -------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| One task                   | add `factory:paused` to the issue                      | Its running Stage is cancelled and released `paused`; the task is frozen. Remove it to resume  |
| A Stage that cannot start  | nothing: the engine pauses it                          | A Stage [refused before it starts](#a-stage-refused-before-it-starts) is paused with a comment |
| The whole Factory, gently  | set `AGENT_KIT_FACTORY_ENABLED` to anything but `true` | The Factory drains: nothing new starts or moves; running Stages finish                         |
| The whole Factory, at once | `agent-kit factory stop`                               | Every queued or running Factory workflow run is cancelled, as `gh run cancel` would            |

## `factory:paused`

Only a person with write access may add or remove it ([label ownership](labels.md)); a label from anyone else is put back. The exceptions are the engine's own adds for a [refused Stage](#a-stage-refused-before-it-starts) and for a [security hold](#a-security-hold), which need their evidence; only a person removes it.

With the label on, the next sweep (an `issues` `labeled` event wakes the [Dispatcher](dispatcher.md) at once) does this for each live Claim on the issue, whatever its Stage and whatever its expiry:

1. `cancel-stage`: the Stage run whose `run-name` ends `claim=<nonce>` is cancelled, as an expired Claim's is. A run that already ended is not an error.
2. `release`: the Claim comment is edited to `released=paused`.

A paused task holds no Slot, but it keeps its path locks until it moves on, as every paused task does: another task whose plan overlaps its Allowed paths waits.

Nothing else is done for the issue while the label stays: no Claim, no start, no move, no gate comment. A person's [Human moves](labels.md) still apply on a paused issue (a `needs-decision` move releases a Claim `stopped`, and the pause then has nothing left to cancel). The next sweep finds no live Claim and does nothing, so the cancel is done once. A paused task holds no `max_running` slot.

**A pause is never an Attempt.** The [Attempt count](attempts.md) counts only Claims released `expired`, `failed` or `error`; `paused` is none of them, so a task paused and resumed any number of times has used none. A Claim past its expiry on a paused task is released `paused`, not `expired`.

A late result from the cancelled run is ignored: its nonce no longer matches a live Claim.

Where [the security evidence is needed](#under-confidential-delivery), the run is still cancelled at once, but its Claim may stay live for a while: only the release waits. The sweep first writes a `security-ending-paused-<claim>` [note](markers.md), so that the later release says why the run ended.

**Resume.** Removing the label resumes the task from its evidence:

| State               | After the label comes off                                                                                                                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planning`          | back to `factory:queued` (reason `resumed`); the plan Stage runs again                                                                                                                                                                                   |
| `building`          | back to `factory:planned` (reason `resumed`); the build Stage runs again, on a fresh branch                                                                                                                                                              |
| `reviewing`         | no Claim is live, so the review Stage is claimed again                                                                                                                                                                                                   |
| `checking`          | no Claim is live, so the QA and security Stages are claimed again, and review too on a head the [security Stage pushed](security.md#when-the-audit-writes-a-fix) or a later one                                                                          |
| `repairing-ci`      | back to `factory:planned` (reason `resumed`) once no Claim is live, and the build Stage runs again on a new branch (a refused repair is not retried); a repair Claim released `done`, `failed` or expired is settled as in [Attempts](attempts.md) first |
| `resolving`         | no Claim is live, so the resolve Stage is claimed again; a head that no longer conflicts goes to `factory:reviewing`                                                                                                                                     |
| `review-responding` | no Claim is live, so the review-respond Stage is claimed again on the same head; a head that moved goes to `factory:reviewing`                                                                                                                           |
| `ready-to-merge`    | no Stage Claim was held; the [merge gate](merge-gate.md) goes on as before                                                                                                                                                                               |

The move back is the engine's own, not a person's: a plan Claim released `paused` supports `factory:queued` as evidence, so [label ownership](labels.md) does not revert it.

## A Stage refused before it starts

A Stage can be refused before the Launcher starts, for a reason only a maintainer can fix: a missing credential, a missing or unusable advisories token, a Threat pack missing from the default branch (on the Workflow engine, from the trusted branch: `trusted_branch`, else the default branch), a harness not wired for the Stage. Retrying cannot help, and every retry is a run that cannot pass and is charged against the [Daily cap](budget.md). So the engine pauses it instead, on both engines.

**The signal.**

<!-- generated:factory-refusing-reusables -->

The reusable workflows for `plan`, `build`, `review`, `security`, `resolve` and `ci-repair` expose a `refused` output.

<!-- /generated:factory-refusing-reusables -->

The reusable's early check steps set this output from the Caller's inputs and the presence of its secrets. The first step checks the harness, model, effort and credential using Kit code from the pinned tag, before any pull request code is checked out. The output takes a value from the Kit's closed list. One value comes later: the security audit's Launcher step sets `reporting-eligibility` itself, only when the Launcher exits `20` and wrote no transcript.

| Value                       | Meaning                                                                                                                                                                                                                                                                           | The Stage check's description |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `credential:<secret input>` | the resolved harness's model credential was not passed (the secret's input name only)                                                                                                                                                                                             | `needs secret openai_api_key` |
| `advisories-token`          | the security audit's advisories token is missing, rejected, or cannot write advisories                                                                                                                                                                                            | `needs advisories token`      |
| `threat-pack`               | the security audit's Threat pack (the threat model or the findings ledger) is not on the trusted branch (`trusted_branch`, else the default branch): `init --factory` writes starters, and `doctor`'s `factory-threat-pack` check names what is missing                           | `needs threat pack`           |
| `reporting-eligibility`     | the security audit's Launcher refused the run by the [reporting policy](../design/reporting-eligibility.md) (`.github/agent-kit/reporting-policy.json`, read at the commit the run takes its trusted files from): exit `20` with no transcript. The run's log names the reason id | `needs reporting eligibility` |
| `harness:<name>`            | the harness is not wired for the Stage, has no Launcher path, or the security audit does not run it (`custom` for `custom:*`). On the security Stage, "not wired" also means below Support Level `tried`, or a Custom harness                                                     | `harness opencode not wired`  |

It is empty for every other outcome, including every other failure after the Launcher starts, a bad model, an effort or a typo in a harness name. Nothing from the agent, the pull request or a log can set it. The `check` job of the [review](review.md) and [security](security.md) Callers passes it to `review-check` or `security-check` (`--refused`), which writes the Stage check as `error` with the fixed description above. A value outside the list is ignored: the check keeps its generic description and the Stage is retried as before. The Orchestrate engine writes the same description on its own Stage check when it refuses the Stage before the Launcher from its own knowledge (a harness not wired, no model key of the harness in its environment, an advisories token the endpoint refuses, a Threat pack file missing from the default branch), and `reporting-eligibility` when its Launcher exits `20` and left no transcript and no error log, so both engines leave the same trail.

**What the sweep does.** For a running review or security Stage whose newest check **created by the engine's identity** is an `error` with such a description, written after the live Claim:

1. `comment`: one engine comment naming the Stage, the refusal and the fix (which secret or variable to set), linking the [setup page](setup.md). It carries a `factory:note` marker with the reason `refused-<stage>-<claim>`, so a later sweep does not post it again. Everything in it comes from the closed list and the Stage's name; no text from the run reaches it.
2. `add-label`: `factory:paused`. This is the one label the engine adds for a refusal; it also adds `factory:queued` on a sub-issue when it enters a spec and `factory:needs-decision` on a sub-issue that nests one ([label ownership](labels.md)).
3. `release`: the Claim, `paused`. It is **never an Attempt** and never the free first `error`: [attempts](attempts.md) counts only `expired`, `failed` and `error`.

The task keeps its state label (`factory:reviewing`, `factory:checking`). The next sweep finds the label on and no live Claim, and does nothing more. A refusal check from any identity but the engine's is ignored, as if it were not there. An `error` check with the generic description keeps today's [retry rule](attempts.md).

### A plan or build Stage refused before it starts

A Stage with no Stage check (plan, build, review-respond, resolve and ci-repair) is paused the same way, from its running state, so the refusal travels in the engine's own **release comment** instead (decided in dr16: the human chose this over a new check). The Caller's `release` job passes the reusable's `refused` output to `stage-release` (`--refused`). When it is a value of the closed list, the release comment gets one more anchored line, `Refused: <value>`, and says `tokens=0` (the Launcher never ran, so nothing is charged against the [Daily cap](budget.md); a refused review or security Stage's release carries both too, with the sweep still reading its Stage check). A value outside the list is dropped; older readers read only the marker line and ignore the new one, and a newer reader of an older comment finds no such line, so the two parse each other's comments.

The sweep pauses a task in the running state of such a Stage whose live Claim has such a release comment **from the engine's identity** for that Claim's nonce and Stage: the same three actions as above (one comment, `factory:paused`, the Claim released `paused`), under the same evidence rule for the label. A comment from anyone else, for another Claim, or with a value outside the list is ignored, and the Claim's expiry keeps its failed Attempt as before.

For a task in `factory:repairing-ci`, the Claim is the repair Claim that a deferred Claim's handoff note names, and only while it is unexpired. The repair Claim is released `paused` and the originating build Claim stays `deferred`, so neither is a failed Attempt. A refused repair costs no repair round under `rounds_per_attempt` or `rounds_per_task`, and it is not retried on the old head: after the resume the next red head gets its own repair. The comment names the Stage's own variables, `AGENT_KIT_FACTORY_CI_REPAIR_HARNESS`, then `AGENT_KIT_CI_RECOVERY_HARNESS`, then `AGENT_KIT_HARNESS`, on both engines.

**Resume.** Add the secret (or set the variable) the comment names, then remove `factory:paused`. The same Stage runs again and no Attempt was used: a review or security Stage on the same head; a plan Stage from `factory:queued`; a build Stage from `factory:planned`, under a new Claim on a new `factory/<issue>/attempt-<n>` branch; a review-respond or resolve Stage from its own state, on the same head; a repair refused from `factory:repairing-ci` goes back to `factory:planned` and the build Stage runs again on a new branch (the repair is not retried on the old head). A refusal that is still there pauses it again, with a new comment for the new Claim. The refusal check on the head is older than the new Claim, so it never pauses the new run.

### A refusal under Confidential delivery

Where the security evidence is needed, a refusal status alone moves no label. It counts only when the evidence shows that no audit was executed: on the Workflow engine the run's `publish` job was skipped, on the Orchestrate engine the Stage for the Claim has ended with no Host run record. A refusal that counts pauses the task as above, also over a restart of the engine. Once the engine's refusal comment is on the issue it is the proof: a sweep that stopped part way is finished also when the status is gone. The engine's pause stays over a new head; only a person takes the label off, also before the Claim's release was written. A `/agent stop` goes before the pause.

## A security hold

A security run that leaves no valid result, or whose token total is unknown, pauses the task for a person ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#4-a-technical-hold-costs-nothing-and-starts-nothing), [#1148](https://github.com/mnaimfaizy/agent-kit/issues/1148)). It counts no Attempt and starts no retry, rebuild or model call.

The table says when each hold is taken from the Claim and its status; [under Confidential delivery](#under-confidential-delivery) the evidence decides instead.

| Hold      | Taken when                                                                                                                                                                                                                                      | Ends on                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Technical | the judged security Claim's own check is `no audit result`, or an `error` not on the refusal list; no answered check by the Claim's original expiry; a limit stop; a voided Claim; a check newer than the Claim naming another Claim, at expiry | a new head on the pull request, read once the label is off; a person's restart or withdrawal of the task |
| Usage     | a security Claim since the latest restart ended with `tokens=unknown`, a release comment someone else edited, a voided Claim, or no release comment by its original expiry (not one released `lost-race`, which never ran)                      | a person's restart or withdrawal; the full cap stays charged                                             |

**What the sweep does**, in this order, so a sweep that stops part way is finished by the next: the security Claim is released `held` if still live (its run cancelled by its nonce; [under Confidential delivery](#under-confidential-delivery) it may be `done`), one record per hold is written unless one for that Claim and kind is on the issue, then `factory:paused` is added. A record is a fixed comment ([markers](markers.md)); a record from anyone else is no evidence, and one someone else edited is written again. With the label on, every other live Claim is released `paused` as by any pause. While a hold stands, a removed label is added back by the next sweep, and the record counts the re-adds; a re-add starts, counts and spends nothing. The one exception is the [look at a Delivery or an Unattributed hold](#looking-at-a-hold-again). Nothing else ends a hold: not a later check, record, release comment or Claim, nor a Decision Request answered or re-queued. Once every hold has ended, removing the label resumes the task as today. A `/agent stop` on a held task is answered once the hold has ended.

A run released `paused`, `stopped` or `question` ended on purpose: no hold, no Attempt, and the Stage runs again when the task next may. When QA failed on the same head, QA's failed check moves the task as before and the security run adds no note; a Usage hold is still taken.

### Under Confidential delivery

In the sweep, a security status alone passes and fails nothing where the evidence is needed (the merge gate still decides from the status): under a `confidential` reporting policy, or one that cannot be read, for a Claim that was started for a confidential audit, and on the Orchestrate engine for a Claim with a Host run record. The sweep then reads the [security evidence](../design/security-evidence.md) of the run. A new commit, a person's restart or withdrawal and every other move out of `factory:checking` release the Claim as always.

A live Claim that a hold releases here is released `done` when the audit completed, or nothing shows whether it did, and `held`, `expired`, `paused` or `stopped` as above otherwise. While the answer may still come, the Claim stays live.

| Hold         | Taken when                                                                   | Ends on                                                                      |
| ------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Delivery     | the audit completed, or nothing shows whether it did, with no receipt for it | [a look](#looking-at-a-hold-again) that confirms it, a restart or withdrawal |
| Unattributed | the result is not shown to be the engine's own                               | the same                                                                     |

A run that is found and did not complete takes a Technical and an Unattributed hold, and a Delivery hold when there is no receipt. An audit that was delivered and attributed takes a Technical hold when its result is neither a pass nor held for a person; a result held for a person moves the task to `factory:needs-decision` with a [Decision Request of the kind `security`](decisions.md): the failed check counts an Attempt, and the request then starts the count anew.

**Waiting.** An answer can come late and be good: the run has not ended, it cannot be read, its records are not finished, or the audit completed and has no receipt yet. The sweep waits until two hours after the audit's end, or after the Claim's `expires` when no end is known. A run that cannot be read then gets one `security-unread-<claim>` note, and a later sweep that still cannot read it takes the hold. A `factory/security` check is no pass and no failed check while the sweep waits. A security Claim of the other engine on the head is waited for too and starts nothing; two hours after its `expires` the task gets an Unattributed hold.

**No second audit by itself.** While a Claim on a head, written since the latest restart, stands released in any way other than for a [refusal](#a-refusal-under-confidential-delivery), on purpose or as the loser of a race, no new audit starts on that head.

### Looking at a hold again

When a person removes `factory:paused`, a Delivery and an Unattributed hold of the pull request's current head are looked at before the label goes back, for a task in `factory:checking`:

- What the hold waited for is confirmed: its record is marked `ended=1`. When no hold is left, the original result applies to the same head in the same sweep, with no model call.
- The answer is still a wait: the label stays off, the hold stands, and the next sweep asks again. With an unanswered `/agent stop` on the issue the label goes back at once.
- The answer is final and does not confirm it: the label goes back.

A hold of a carried head, or of the other engine's Claim, is not looked at: it ends on a restart or a withdrawal. On the Workflow engine no receipt can be added to a run that has ended, so only a receipt that was there and could not be read can still end a Delivery hold.

Three limits:

- On an issue with more than 100 comments no look may happen. A restart is then needed.
- Where a comment that may be the merge gate's was edited by someone else, no security Stage starts, and only a line in the sweep's log says so. Delete that comment, or restart the task, to go on.
- On an Orchestrate host whose settings are not in order the task waits without the label until they are.

## Quieting CI incident notices

This is separate from pausing a task: it quiets the notices for a [CI incident](../../GLOSSARY.md), never the incident itself. `cli/src/ci-recovery/remind.mjs` is a library that nothing calls yet, so no installation changes until a later ticket wires it in.

An acknowledgement quiets reminders until it is withdrawn, or until the incident recovers or reopens. A snooze quiets reminders and pauses automated repair for one incident until its end time; it has a limit and cannot be open-ended. A maintenance window selects a branch, workflow or check, and quiets first notices and reminders and pauses automated repair until its end time or until it is cancelled.

- A quieted notice is not delivered, so it does not use up the reminder cap, and it is planned again when its control ends.
- A recovery is always announced, during a snooze, an acknowledgement or a maintenance window alike.
- Failures during a maintenance window stay in the incident ledger; `failuresDuring` lists them.
- None of them resolves an incident or grants permission to repair. Only a pass of the check on the branch's current tip ends an incident.
- Monitoring health (the last observation, permission problems and failed deliveries of incidents that are still open) goes in the workflow summary and the `ci-recovery-health` doctor check. A failed delivery is a report, never an incident or a repair, and the check's own conclusion is passed through unchanged.
- Whoever writes a control record must first check that the person may act; the library records the login and trusts the caller.

## The Kill switch drain

The Kill switch is the repository variable `AGENT_KIT_FACTORY_ENABLED`. Only exactly `true` turns the Factory on; unset, empty, `TRUE`, `true ` and anything else **drains** it. A drained sweep reads nothing and returns one notice, so it makes:

- no new Claims, and no Stage starts;
- no moves, no Human move applied, no Decision Request or comment written;
- no merges, and no gate comment or branch update: a gate decision that would have been made is held.

It also cancels nothing, `factory:paused` included. A Stage that is already running **finishes**: it writes its result (a plan, a pull request, a Stage check). Nothing reads it while drained. Once the switch is `true` again, the next sweep picks every task up from that evidence, as it would after a dropped event. A Claim that expires meanwhile is expired as usual then, and that is the one way a long drain costs an Attempt: switch on again within a Claim's limit and a finished Stage is read first.

No command sets the Kill switch.

## `agent-kit factory stop`

```
agent-kit factory stop [--repo <owner/name>]
```

Stops at once, as `gh run cancel` would: it lists the queued and running runs of the Dispatcher, each Stage's Caller (`factory-<stage>.yml`, `factory-review-respond.yml` included) and the merge gate's, and cancels each, Dispatcher first so that it cannot start another. A workflow the repository does not have is skipped. A run that ended meanwhile is not an error. It prints each run it cancelled.

- It does not release Claims and moves no label, as `gh run cancel` does not. The cancelled Stages' Claims expire on their own, and an expiry is a failed Attempt; a cancelled security run is a [Technical hold](#a-security-hold) instead. Where [the security evidence is needed](#under-confidential-delivery), the evidence decides which holds it takes. To stop without that, add `factory:paused` to the tasks, or switch the Kill switch off and let running Stages finish.
- It does not set the Kill switch. When the variable is still exactly `true`, it says so: the next sweep (every 15 minutes, or on a label event) would start new Stages. Switch the Kill switch off to keep the Factory stopped.
- `--repo` defaults to `gh`'s choice for the current directory. It needs a `gh` login that may cancel Actions runs (`actions: write`).

Exit codes: 0 stopped (including nothing to stop), 1 a cancel failed, 2 usage error.

## Where it lives

| Part                                                    | File                                                                          |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| The pause cancel, resume and the drain                  | `cli/src/factory/sweep/sweep-core.mjs`                                        |
| Evidence for the resume move and for the engine's pause | `cli/src/factory/labels/evidence.mjs`                                         |
| The refusal pause (comment, label, release)             | `cli/src/factory/sweep/refusal-pause.mjs`                                     |
| The closed list and its descriptions                    | `cli/src/factory/checks/refusal.mjs`                                          |
| `factory stop`                                          | `cli/src/factory/stop/command.mjs`                                            |
| Fixtures                                                | `scripts/fixtures/factory/sweep/paused-*`, `resume-*`, `drain-*`, `*refusal*` |

## On the Orchestrate engine

`factory run` ([the engine](engine.md)) drains on its first Ctrl-C and on `factory stop` on the same machine: no new Claims, running Stages finish for up to `--drain`, the rest are cancelled and their Claims released `stopped` (no Attempt), their tasks moved back (`planning` to `queued`). A security Claim [for which the evidence is needed](#under-confidential-delivery) is not released: the engine writes a `security-ending-stopped-<claim>` note before it cancels, and its next sweep releases the Claim. A second signal stops at once and writes nothing to the tracker.
