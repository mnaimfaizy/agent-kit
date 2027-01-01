---
status: accepted
---

# A Stage check is a commit status, and the merge gate checks who wrote it

Review, QA and security each record a **Stage check** on the head commit of a Factory task's pull request: a commit status with the context `factory/review`, `factory/qa` or `factory/security`. The merge gate reads only these statuses, the same way on either Factory engine.

Decided in [Verdicts on the head commit](https://github.com/mnaimfaizy/agent-kit/issues/487), on the map [Wayfinder: Agentic Software Factory](https://github.com/mnaimfaizy/agent-kit/issues/480).

- **States.** `pending` when the Stage starts; `success` or `failure` only from a Stage result a trusted step has validated; `error` when the Stage left no valid result (crash, timeout, malformed report). The Dispatcher counts `failure` as a failed Attempt and treats `error` as a retry. **Amended 2026-12-22 for `factory/security` only ([Security Stage check authority](#security-stage-check-authority-amended-2026-12-22), points 4 and 6):** an incomplete run or invalid report there is a Technical hold, not a retry and not a failed Attempt, and a refusal keeps `error`; the state each hold writes is open, and is neither an `error` a current reader retries nor a `failure` that starts a build. Decided, not built.
- **Writer.** The trusted step after the Stage ([ADR 0026](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)), never the agent: the publish job on the Workflow engine, the Dispatcher's publish step on the Orchestrate engine. Each engine writes with one fixed identity, and the merge gate refuses a Stage check whose `creator` is not that identity. On the Orchestrate engine that identity is the PAT's user. On the Workflow engine it is `github-actions[bot]`, which every workflow in the repository granted `statuses: write` shares, so there the creator check alone cannot tell the trusted step from another of the Consumer's own workflows (see Consequences). **Amended 2026-12-22 for `factory/security` only ([point 9](#9-one-authority-rule-for-every-reader)):** where Confidential delivery is in force, the creator check alone no longer establishes a pass. Decided, not built.
- **One head.** A status belongs to one SHA, so every new head, a fix push or a base-branch update alike, starts with no Stage check, and all three Stages run again. Nothing carries over, with one exception added by [ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md): across a clean base-only update (no conflict, and the base side changed none of the pull request's files), the merge gate copies the three Stage checks to the new head, each description with ` (carried from <sha7>)` appended. Before matching a description against the exact values below, the gate strips one such trailing suffix _(amended 2026-12-22 for `factory/security`: the suffix is display only, [point 9](#9-one-authority-rule-for-every-reader))_, and only when its `<sha7>` is the previous head the gate itself updated from; any other suffix leaves the description unmatched, which holds the merge. For `factory/security`, the carry-over bullet of [ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md) carries a dated note of 2026-12-22 ([point 9](#9-one-authority-rule-for-every-reader)).
- **Review.** Findings stay threads ([ADR 0011](0011-every-review-finding-is-a-thread.md)). The Review report gains a strict header line, the result and the head SHA, which the trusted step parses. It fails while any open Finding on that head is above nit; a declined thread the reviewer left silent, which means it agrees, does not count. Amended by [ADR 0054](0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md): every Review report carries the header, and a Finding's severity is a field the kit writes on its thread.
- **QA.** Derived from the strict QA Report header ([ADR 0033](0033-qa-report-summary-is-the-post-with-a-strict-header.md)), whose commit must equal the head. Items held for a person are not a failure: the status is `success` with the description `passed; held <n>`, so the gate reads the held count from the status alone and routes the merge to a human. A header saying no manual QA was needed is `success`.
- **Security.** The description is exactly `passed` or `held for a maintainer`: no count, no severity, no link. Findings stay in the private draft advisory. An audit that could not run for a reason outside the refusal list ([ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md), `checks/refusal.mjs`) writes the same `held` text, so a hold does not say which it was _(amended 2026-12-22: such an audit is a Technical hold, [point 4](#4-a-technical-hold-costs-nothing-and-starts-nothing); noted 2026-12-24: since [#1148](https://github.com/mnaimfaizy/agent-kit/issues/1148) such a run writes `failure` `no audit result`, [point 11](#11-public-output-stays-generic))_. A refused audit (a missing advisories token or Threat pack, a missing credential, a harness not wired) writes `error` with a fixed description and pauses the task. Amended 2026-12-22 by [ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md): a third description, `fixed on next head`, is written as `failure` on a head that the security Stage's fix push replaced, still with no count, severity or link; the merge gate matches only `passed`, so its exact match is unchanged.
  - **Amended 2026-12-22 by [ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) (Confidential delivery, not built).** Where Confidential delivery is in force, the Consumer's Reporting destination takes the place of the private draft advisory this bullet names, for every finding and for a failed run, and ADR 0075 point 2's rules on email and on the Fix pass apply. Nothing else in this record changes for it. Its Stage check states stay in this record, in the section below.
  - **Amended 2026-12-22:** how this check holds, refuses and recovers is [Security Stage check authority](#security-stage-check-authority-amended-2026-12-22), below.

## Security Stage check authority (amended 2026-12-22)

Decided in [Record how the security Stage check holds, refuses and recovers](https://github.com/mnaimfaizy/agent-kit/issues/1120). It amends the States, Writer and Security bullets and the Consequences of this record, for `factory/security` only, and builds on [ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md), whose rules it cites by point and does not restate.

**Who it reaches.** Points 4, 7, 8 and 9 (except its **Writer** part) apply to every Factory security Stage, whether or not Confidential delivery is in force: a security run that crashes, times out or leaves no valid report will pause the task for a person instead of rebuilding or retrying. Points 5, 9's **Writer** part and 10 apply only where Confidential delivery is in force.

### 1. One home

Point 10 lives in [ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md); the notes in [ADR 0034](0034-stages-never-move-a-factory-label.md), [ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md), [ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md) and [ADR 0042](0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md) link here.

### 2. Four facts, judged apart

A security run is judged on four separate facts:

- whether the audit completed;
- whether its report is valid;
- where Confidential delivery is in force, whether its delivery is confirmed (ADR 0075 point 2);
- whether the result is attributable to an authorised run (point 9).

None is inferred from another. An incomplete run or invalid report is never read as clean, and never as a finding.

### 3. One recovery path per outcome

| Outcome                                                               | The only recovery allowed                                                                                                                                                                            |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refused before provider use                                           | Point 6. The Stage, which never ran, starts again only after its prerequisites and authority are checked again.                                                                                      |
| Incomplete run or invalid report                                      | Point 4.                                                                                                                                                                                             |
| Missing, failed or uncertain delivery (Confidential delivery only)    | Point 5.                                                                                                                                                                                             |
| A run that cannot be attributed (Confidential delivery only, point 9) | Progression stops. The task stays held while the evidence is reconciled, or until a person restarts or withdraws it.                                                                                 |
| A valid result that needs a correction                                | The existing remediation and Fix pass rules (ADR 0055, and ADR 0075 point 2 where Confidential delivery is in force). The task goes to `factory:needs-decision` where those rules call for a person. |
| A valid result that allows progression                                | Progression, only with attribution as point 9 sets out, confirmed delivery where it is required, and a result for the current head.                                                                  |

### 4. A Technical hold costs nothing and starts nothing

An incomplete run or invalid report is a **Technical hold**: a failure to verify, not a finding. It blocks progression and pauses the task (point 7). It counts no Attempt, neither the task's count nor the security Stage's own, and it starts no automatic rebuild, retry or paid rerun. Valid implementation, Review and QA evidence for the same head is kept.

- **Which endings are holds.**
  - Not a hold: a run the engine or a person ended on purpose, because the other check failed, a new head arrived or a person paused the task. It is released as today (`paused` or `stopped`), counts no Attempt, and a check its cancelled run leaves is not read as a finding.
  - A hold: a run whose Claim expired, and a run that ended after the Launcher started without a valid report, including one whose Claim was released `engine-restart`.
  - The one exception to the first bullet: on the Workflow engine `agent-kit factory stop` releases no Claim, so a security run it cancelled is a Technical hold once its Claim expires; on the Orchestrate engine the drain releases it `stopped`, and it is not a hold.
- **A failure before the Launcher** that is not on the refusal list gets one free automatic retry, but only with trusted evidence that no provider was used. A second such failure in a row, or one without that evidence, is a Technical hold.
- **Revalidation.** The run's restricted evidence is kept. A deterministic, lossless normalisation and revalidation of the kept report is allowed only where it leaves the meaning unchanged. It never invents a count or a finding.
- **The only ways out** are a revalidated report; an audit-only retry on the same head that a person explicitly authorised; a new head, on which the Stages run as on any new head once the task is no longer paused (a new head starts no work while `factory:paused` is on); and a person's restart or withdrawal of the task. Answering a Decision Request does not end the hold and authorises no paid run. Re-queuing the task once answered is not a restart and ends no hold. Once the hold has ended, removing the label resumes the task as today.
- **Amended 2026-12-27 ([#1175](https://github.com/mnaimfaizy/agent-kit/issues/1175)):** where Confidential delivery is in force, this note covers every execution that ended with no valid result and handed over nothing, whether its report was refused, could not be sealed, or never existed because the run crashed or was lost. It also covers one whose sealed transfer the publisher refused for good before an entry was written, for example because its key was revoked. Its execution record is final: no report of it is filed later, and no Delivery receipt follows. So revalidating a report is not a way out, and recovery under points 5 and 7 has nothing to deliver. Its Delivery hold ends when a person explicitly authorises an audit-only retry, which is a new execution with its own record, and that retry's delivery is confirmed; the retry's own result then applies, with any hold of its own. A person's restart or withdrawal of the task also ends it. A new head does not (point 5). A run ended on purpose is still no hold (point 4). This note does not cover a transfer that expired or was lost, a write that is not confirmed, or a valid report too large to file: for these, ADR 0075 point 4 and points 5 and 7 apply as before. Nothing changes where Confidential delivery is not in force. **Noted 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** the audit-only retry that this note names is not built by the recovery work of #1247. Until it is built, such a hold ends by a person's restart or withdrawal.

This amends, for `factory/security`, the States bullet's "treats `error` as a retry" and the Security bullet's rule that such an audit writes the `held` text of a finding and so counts an Attempt.

**Trade-off.** A crash, a timeout or an expired Claim now waits for a person, where today it retries or rebuilds by itself. A flaky provider or runner will stop tasks that would have recovered alone, and the Factory does less unattended. That is accepted because a run with no valid result says nothing about the code: an automatic rerun spends again with no new evidence, and a rebuild sends a builder after a problem that is not in the code. One free retry before the Launcher is allowed because, with trusted evidence that no provider was used, a retry spends nothing; it is allowed once in a row and only with that evidence, so it cannot turn into a paid loop.

### 5. How a Delivery hold is shown and lifted

Where Confidential delivery is in force, a missing, failed or uncertain delivery is a **Delivery hold**, the hold of ADR 0075 point 2 ("No delivery, no progression"):

- The head's security result is never a pass while it stands.
- The engine pauses the task (point 7) with one comment that names no finding. The label, comment and Stage check are the same whatever the withheld result is, so the hold itself does not reveal it.
- It counts no Attempt. Usage is counted as point 8 says.
- It is lifted only by recovery under ADR 0075 point 4 with a confirmed receipt, after which the original result is applied again to the same head with no model call, or by a person's decision where ADR 0075 point 4 calls for one. A person's restart or withdrawal of the task also ends it (point 7); the undelivered report stays pending for recovery under ADR 0075 point 4, except for an execution [point 4's note of 2026-12-27](#4-a-technical-hold-costs-nothing-and-starts-nothing) covers. Removing the label lifts nothing (point 7), and neither does a new commit on the pull request: under ADR 0075 point 4 a person then decides again. **Amended 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** on the Workflow engine the receipt of a recovered report is read from the Recovery run ([ADR 0075 point 4](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit)), in GitHub's own records of that run, never from a status, a comment or an artifact. The original result is applied only to the same head. Where the delivery itself is left to a person, the decision is a Closing decision. A new commit alone calls for none. A Closing decision lifts nothing by itself: the head gets no pass, and the hold stands until a person's restart or withdrawal of the task, or until a new audit that a person authorises, which is not built. A delivered report whose Recovery run could show neither a clean nor a held result keeps its hold in the same way. Removing the label still lifts nothing. This is not built yet.
- Once it is lifted, a reapplied held result counts its ordinary Attempt.

### 6. How a refusal before provider use is shown

A run refused under ADR 0075 point 6 is a refusal under [ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)'s rule:

- the engine writes its own `error` Stage check, with a fixed description from the closed list;
- the task is paused;
- no Attempt is counted, and the release carries zero tokens ([ADR 0042](0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md)).

The closed list gains the entries this needs. Each is a fixed Kit string that names no finding, setting value or Reporting destination. Such a run is not an audit execution (ADR 0075 point 6). When a person removes the label, the Stage runs its pre-provider checks again before it starts. The existing refusals keep their meaning.

### 7. Who adds the pause label, and what removing it does

- **When the engine adds `factory:paused`.** Only when its own trusted record of the hold is on the issue, and only for these holds: a refusal (ADR 0038, point 6); a Technical hold (point 4); a Delivery hold (point 5); a run that cannot be attributed, where Confidential delivery is in force (point 9, **Writer**); and unknown usage (point 8). This is the exception to [ADR 0034](0034-stages-never-move-a-factory-label.md)'s "a human owns the `paused` modifier", scoped to these cases.
- **Removing it asks for a fresh look.** For each of these holds except a refusal, removing the label makes the next sweep check the hold's record again.
  - While the hold stands, the engine adds the label again after every removal, and keeps one comment per hold, edited in place with a count, as ADR 0038 does for a wrong move.
  - The re-add is a new add on standing evidence, not a revert of a **Human move**. It starts no Stage, counts no Attempt and spends nothing.
  - Removing the label grants no spending authority and no acceptance. Further paid validation needs explicit approval. Recovery that calls no model (ADR 0075 point 4) has its own bounds.
- **Once a hold has ended,** removing the label resumes the task as today.
- **A refusal pause keeps today's meaning:** removing the label runs the refused Stage again, after point 6's checks.
- **The other Human moves are unchanged.** A restart runs on a new head, so nothing of the old head carries over. An undelivered report stays pending for recovery under ADR 0075 point 4, except for an execution [point 4's note of 2026-12-27](#4-a-technical-hold-costs-nothing-and-starts-nothing) covers.

Today removing a pause resumes work whatever caused it. For a hold whose cause is still there, that would be a retry or a paid run no one authorised, so the label now asks a question instead of giving an order. The cost is recorded in ADR 0038's Consequences: a forged hold record keeps a task paused until the record is reconciled.

### 8. Usage is counted once, and unknown usage holds

- A held run's actual usage is counted once, on its original UTC day, through its release comment (ADR 0042), across reassessment and recovery, which add no charge.
- A missing or unknown total still counts at the full cap. For the security Stage it also holds the task until a person reconciles the usage. A new commit on the pull request does not end it, so an expired Claim followed by a new commit still waits for a person. A person's restart or withdrawal of the task ends this hold too, and the usage stays counted at the full cap.
- Factory metrics count the run once ([ADR 0044](0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)).

A run ended on purpose (point 4) is charged at the full cap when its total is unknown and starts no Usage hold.

Counting an unknown total at the full cap keeps the daily cap safe without knowing the spend; that is ADR 0042's rule and it stays. The hold is added because, while the cost of the earlier run is unknown, the engine does not spend again until a person has looked. A restart or withdrawal ends it so that the hold never traps a task, and the charge stays because the spend may have happened.

### 9. One authority rule for every reader

The sweep, the merge gate, carry-over, label reconciliation and the standalone follow-up all apply this rule.

- **Progression** needs all of:
  - a valid result that allows progression (point 3), for the current head;
  - confirmed delivery where it is required;
  - attribution to an authorised, completed run of the security Stage for that Claim and head, as **Writer** below sets out.

  A standalone audit outside the Factory has no Claim; its binding is point 10's.

- **Closed Claims.** Authority survives a Claim's closing. A cancelled run, a run that expired without completing, and superseded or ambiguous work never count.
- **Carry-over** ([ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)).
  - A carried pass counts only when the original completed run and the base-only relationship are checked with full revisions.
  - The sweep and the merge gate accept exactly the same lineage. The ` (carried from <sha7>)` suffix is display only.
  - A pass is carried only from a head whose required delivery was confirmed before the update. A result recovered after the head changed is never carried (ADR 0075 point 4).
- **Label reconciliation** binds a refusal or a pause to attributable evidence for the relevant Stage and Claim, and never grants merge eligibility.
- **Reader limits.** Readers hold no reporting credential and read no confidential content (ADR 0075 point 3). Metrics come only from the tracker (ADR 0044).
- **Writer.** Every Consumer needs attributable execution evidence, but a hold enforces it only where Confidential delivery is in force.
  - There, the creator check alone does not establish a pass, and a setup whose attribution has not been shown stays held.
  - Elsewhere, the creator check and the risk the Consequences below accept stay until a mechanism is shown and a later decision extends the hold.

  The mechanism is open. Until it is shown, no security pass can be established where Confidential delivery is in force; that path is not built and stays off (ADR 0075 point 5).

  **Noted 2026-12-29 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** a mechanism is proposed for the Workflow engine. The Dispatcher leaves a Start record for each security Stage it starts, and a reader follows the Claim to that record and to the run, in GitHub's own records ([design](../design/workflow-publication.md#the-run-reader)). It takes the verdict from the run's own conclusion and its jobs, never from a commit status. It cannot show a second run that somebody deleted, nor a run whose record GitHub no longer keeps, and it trusts the default branch's reviewed code. Nothing calls it, and it has not been shown on GitHub, so the mechanism stays open and no security pass follows from it until it is qualified.

  **Noted 2026-12-30 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** for the Orchestrate engine a mechanism is proposed, and its first half is built. The engine keeps a Host run record of each confidential audit, and hands the sealed report to a publisher under another account of the computer, whose receipt the engine cannot write ([design](../design/local-publication.md)). The publisher's side, and a reader that compares the record with the receipt, are not built. Every admitted audit that was not cancelled writes `failure` `no audit result`, so its task is a Technical hold, although point 5 asks for a Delivery hold while a report is undelivered. This build admits none. The mechanism is unshown and stays open, and no security pass follows from it. **Noted 2026-12-31 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** its second half is built, dormant: the publisher's command, and a reader that compares the record with the receipt ([design](../design/local-publication.md#the-evidence)). Nothing starts the one or calls the other. The reader needs a package check that nothing supplies on this path. The mechanism is still unshown and open, and the Technical hold stays as the note above says.

  **Noted 2026-12-31 ([#1236](https://github.com/mnaimfaizy/agent-kit/issues/1236)):** one function now answers for every reader what the evidence of a security result says, on both engines ([design](../design/security-evidence.md)). Where the notes above say that nothing calls a reader, this function calls it, and no sweep or gate asks the function yet. The confidential workflow hands on its receipt's values, and a confidential Claim records the pull request's base. The mechanism is still unshown and open, and no security pass follows from it.

One rule for every reader means each reader that can move or merge a task decides a security result the same way, a carried status included.

### 10. Standalone authority

Its home is the outside-the-Factory bullet of [ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md), amended 2026-12-22.

### 11. Public output stays generic

- The context stays `factory/security`. Every description, a new one included, is a fixed string with no count, severity or link ([ADR 0059](0059-a-pr-audits-public-output-carries-no-count-or-severity.md)).
- Labels and comments may show the kind of hold, and nothing more. A Delivery hold never reveals the withheld result (point 5).
- A reader can tell a Technical or Delivery hold from a hold on findings by the pause and its comment. This amends the "only blur" sentence in Consequences: telling them apart says only that the audit did not finish or did not deliver, which the old blur hid at the price of a rebuild.
- A hold never reads as a pass, on any engine or reader version.

### 12. What does not change, and what is built

The Review and QA Stage checks, every other Stage, a person's own merge and ADR 0059's rule stay as they are.

**Built today:** nothing in this section. What it keeps is built: the refusal list, the refusal pause and its engine-added label (ADR 0038), the refusal's zero-token release (ADR 0042), the creator check, the carry-over suffix (ADR 0041), and the free first `error` retry, which point 4 narrows to a failure before the Launcher with trusted evidence that no provider was used. Today a security failure before the Launcher that writes a check is held like a finding and counts an Attempt; only a run that wrote no check, or whose Claim was released `engine-restart`, gets the free first `error` retry, and no trusted evidence that no provider was used exists outside a refusal. Today a cancelled audit's check also reads `held for a maintainer`, as the Factory's security docs say. Points 2 to 11 are decided and not built. Until the code follows, the behaviour the earlier text of these records and the Factory docs describe stands. _Noted 2026-12-24:_ [#1148](https://github.com/mnaimfaizy/agent-kit/issues/1148) builds points 2, 4, 5, 7, 8 and 11 in the sweep both engines run: the `no audit result` check, the Technical and Usage holds with their records, and the Claim's nonce on its check; Delivery and Authority are inputs nothing produces yet, and the free retry on trusted no-provider evidence is reached only by tests.

### Still open

These are recorded as open. None is claimed as proven, and nothing here claims a platform behaviour.

- _Noted 2026-12-24:_ this release's sweep reads `no audit result` as a Technical hold; how an earlier sweep's reading of it (any security `failure`) is handled stays open.

- The Stage check state and description for each outcome other than a refusal (point 6), until contract tests on both engines settle them. Whatever is chosen for a Technical, Delivery or unattributed hold, it is neither an `error` that a current reader retries nor a `failure` that starts a build. How a sweep or gate of an earlier release reads it stays open with those tests.
- How a reader proves which run wrote a result, including whether a platform record, such as a workflow run and its attempt, survives reruns and expiry. ADR 0075's question on a receipt's writer stays with ADR 0075.
- How a person authorises an audit-only retry, and the bounds for recovery that calls no model. **Noted 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** The bounds of recovery are decided in [ADR 0075 point 4](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit) and not built. The authorisation of a retry stays open.
- Which trusted step may revalidate a kept report, under Private delivery only: where Confidential delivery is in force, an execution with no valid result has no report to revalidate ([point 4's note of 2026-12-27](#4-a-technical-hold-costs-nothing-and-starts-nothing)). It is never the sweep or the gate (point 9).
- How a person reconciles unknown usage, and what record ends that hold.
- How a person's decision under ADR 0075 point 4 is recorded, so that it ends a Delivery hold. **Noted 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** it is recorded as a Closing decision ([ADR 0075 point 4](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit), not built), and it ends no hold (point 5).
- How a run that cannot be attributed is reconciled, beyond holding it.
- Whether branch protection can be shown to enforce the standalone follow-up's check (point 10).

## Considered Options

- **Check runs.** Rejected. Only a GitHub App can create one, so the Orchestrate engine, writing with the user's own token, could not. And every Actions run is the same "GitHub Actions" App, so the gate could not tell the trusted step's check from one any workflow in the repository wrote ([GitHub facts the factory depends on](https://github.com/mnaimfaizy/agent-kit/issues/483)). A commit status works with any write token and records its creator's login.
- **Reuse the word Verdict.** Rejected. **Verdict** already names the Review responder's answer on one thread (`fixed`, `addressed`, `declined`).
- **Strict re-runs on every base update.** Rejected by [The merge gate](https://github.com/mnaimfaizy/agent-kit/issues/492), which amends this ADR ([ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)): a clean base-only update cannot change what the three Stages judged, and CI still runs on the new head.
- **Held QA items as `failure`.** Rejected. A required status in `failure` blocks the human merge the held items are asking for.
- **Retry or rebuild after an audit with no valid result.** Rejected (2026-12-22): it spends again with no new evidence; see [point 4](#4-a-technical-hold-costs-nothing-and-starts-nothing).

## Consequences

- A fix push, or a base update with a conflict or with base changes to the pull request's files, costs a full review, QA and security run.
- On the Workflow engine, a Consumer workflow that holds `statuses: write` could write a `factory/*` status the gate would accept. v1 accepts that risk, as [ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md) accepts a forged engine comment on the Orchestrate engine: those workflows are the Consumer's own code, reviewed like any other. A distinct writer identity for Stage checks on that engine is left open. **Amended 2026-12-22 for `factory/security` only ([point 9](#9-one-authority-rule-for-every-reader)):** where Confidential delivery is in force this risk is no longer accepted, and a setup whose attribution has not been shown stays held. Decided, not built.
- The merge gate's inputs are three statuses and their creators; it parses no comment. **Amended 2026-12-22 for `factory/security` only ([point 9](#9-one-authority-rule-for-every-reader)):** the gate applies the same authority rule as every other reader, so where Confidential delivery is in force a status and its creator are not enough for a security pass, and elsewhere they still are until a later decision ([point 9](#9-one-authority-rule-for-every-reader), **Writer**); what further evidence the gate reads is open. Decided, not built.
- A failed `factory/security` on a public repository still says something was held; sharing that text with "could not run for a reason outside the refusal list" is the only blur _(amended 2026-12-22, [point 11](#11-public-output-stays-generic): a Technical or Delivery hold is told apart from a hold on findings by the pause and its comment)_. A refused audit is `error`, not `failure`, and is told apart on the head.

- **Amended after the review Stage was built ([#509](https://github.com/mnaimfaizy/agent-kit/issues/509)):** the review header is `<!-- agent-kit-review v=1 result=pass|fail head=<40 hex> blocking=<n> -->`, one line under the Review report's title, written only with `factory: true`. `blocking` counts the open Findings above nit. A **nit** is a finding whose thread body starts, on its first line, with `nit:` (after the kit's own "moved here" note, any case): the reviewer's own word is all there is to judge severity by, the Stage result gains no severity key, and a nit stays a thread ([ADR 0011](0011-every-review-finding-is-a-thread.md)).
