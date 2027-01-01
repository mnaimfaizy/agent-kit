---
status: accepted
---

# Response decisions come only from an Approved operator account, and count only once read back

[ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) decides how an audit's findings reach a Consumer's Reporting destination where Confidential delivery is in force. It does not decide who may then decide what happens to those findings, or how such a decision is kept, checked and recovered. The Security Response Run works only on draft advisories, which do not exist where Confidential delivery is in force, and keeps every decision on a local board that is never committed or sent anywhere ([RUN.md](../../skills/security-response/RUN.md#layout)).

This record states the requirements below for human authority over those decisions, and leaves exact fields to code and schemas. Accepting it accepts those requirements only: nothing here is built, and the items under "Open mechanisms (proposed)" stay open.

Decided in [Record human authority over security response decisions in one ADR](https://github.com/mnaimfaizy/agent-kit/issues/1134).

## 1. Scope and one owner

This record applies only where Confidential delivery is in force. Elsewhere the Security Response Run, Private delivery and the draft advisories stay as they are. This record is the only place these rules are written. Other documents link here instead of restating them.

## 2. Who may decide

- **A Response decision is a person's.** A **Response decision** is a person's formal decision about a finding delivered by Confidential delivery: its evidence outcome (confirmed, rejected, duplicate or below the Medium floor), its severity, accepting a risk, recording a fix with no check behind it, and closing it.
- **Only an Approved operator account authors one.** An **Approved operator account** is a GitHub account the Consumer approves in trusted settings, read under [ADR 0075 point 6](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#6-refuse-before-any-provider-use). No setting from audited content, a report, a pull request or a Reporting destination record can add one. The exact form of the list is left to code.
- **Triage only proposes.** Where Confidential delivery is in force, triage lands no evidence outcome or severity by itself: a triage outcome is a proposal until a person decides it.

## 3. Explicit approval of the exact decision comes first

An agent may prepare a Response decision. It may submit it signed in as an Approved operator account, such as the person's own `gh` login, only after a person has explicitly approved that exact decision: its contents, its scope and the decision it replaces, if any. One approval covers one submission. Any change needs a new approval. Approval is never inferred: not from silence, an earlier approval, a merged pull request, a delivery, a receipt, a read-back, a comment, or text an agent or an audit wrote.

## 4. Where it is kept

A Response decision is recorded in the Reporting destination, with the record it concerns. It has its own stable identity, separate from every delivery identity ([ADR 0075 point 2](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#2-delivery-is-mandatory-and-a-receipt-needs-read-back)). Writing the same decision again keeps its identity and adds no second decision. A decision is never a delivery or a receipt. The local board is a working view, never the record of a decision. A decision not yet read back is pending.

## 5. Read-back on write and on recovery

After each write, and each time a decision is recovered or the board is rebuilt, the decision is read back from the Reporting destination with a fresh read, not taken from the write call's answer. A decision write is checked against the Reporting destination as [ADR 0075 point 2](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#2-delivery-is-mandatory-and-a-receipt-needs-read-back) checks every write. The read checks:

- **authority**: its author is an Approved operator account, and was one at the decision's time;
- **contents**: they equal the decision the person approved;
- **scope**: the repository, finding and occurrences it covers;
- **time**: when it was decided;
- **supersession**: which decision it replaces, that the replaced one was the current one, and that no scope has two current decisions.

A decision that fails any check, or cannot be read, is not applied, and is raised to a person. Only a Response decision that passes every check above closes a finding. A pending, missing, edited, conflicting or unverifiable decision never does. Edited means that its contents, read back, differ from the decision the person approved.

## 6. An account is not a person

Attribution shows which account wrote a decision. It cannot show which person submitted it, or that a person, and not an agent acting under that login, did. This record claims no more.

## 7. The reporting App only delivers

- **It authors no Response decision.** The App of [ADR 0075 point 3](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#3-publisher-authority-is-isolated) authors no Response decision. A record it wrote, or one written by any account that is not approved, is never read as a Response decision, whatever it says, and is flagged, not applied. The App never authors a decision under [ADR 0075 point 4](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit) either. **Amended 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** a Closing decision of [ADR 0075 point 4](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit) is a person's decision to give up one delivery. The App writes its record and names the Approved operator account that gave it. The App decides nothing, and that record is never read as a Response decision. An Approved operator account may so give a Closing decision too. It is a record of its own kind and is not flagged as a false Response decision. Attribution is weaker here than in point 6: GitHub names the App as the record's author. The account stands in the record, and on the Workflow engine also in GitHub's own record of the Recovery run, for as long as GitHub keeps it. On the Orchestrate engine nothing proves it. This is not built yet.
- **Its work is no proof of approval.** A delivery, a receipt or a read-back by the App is never proof that a person approved anything.
- **Each is attributed on its own.** A disposition and a delivery are each attributed on their own, the delivery to the App and its receipt, the decision to an Approved operator account, and neither stands in for the other.

## 8. Closing as fixed needs fresh evidence

A Response decision closes a finding as fixed after a code fix only on fresh verification of the corrected code. No result from another head, no delivery and no earlier decision is carried over. A fix with no code closes only by a Response decision, checked at its own source where there is one. Any paid audit run to verify a fix needs fresh human approval. If that is declined, the finding stays open unless a Response decision accepts the risk.

## 9. Occurrence history

- **One occurrence per execution.** An **Occurrence** is one audit execution's report of a finding. Each execution that reports a finding adds one to the finding's history. A recovery or repeated publish of the same delivery adds none.
- **A decision names its occurrences.** A decision names the occurrences it covers. It never merges, edits or removes one. An occurrence after a closing decision is raised to a person, and the earlier decision does not cover it.
- **Matching is not a decision.** Matching an occurrence to a finding is not a decision. Matching is deterministic and versioned, an ambiguous match goes to a person, and no agent suppresses or closes a finding alone.
- **Absence closes nothing.** A finding that a later execution does not report, or whose record can no longer be read, stays open.
- **Concept ids and the findings ledger keep their meaning.**

## 10. Retention

- **What is kept.** The Reporting destination keeps minimal long-lived execution metadata and each finding's confidential history. That history keeps at least each finding's evidence and rationale, its fork pull request references, its fix commits (kept after the fork is gone), any CVE request, each rejection and risk acceptance with its review or expiry conditions, its occurrences, and its decisions with the ones they replaced.
- **Enough to rebuild.** A rebuild from these alone gives back every fact that today only the local board holds. Closing a finding erases none of it.
- **Nothing runnable or secret.** A Response decision, and the history kept with it, never holds a secret or a runnable reproduction (the proposed [ADR 0016](0016-security-pocs-are-never-delivered-rather-than-never-produced.md), from which this record takes no authority).
- **Not kept by default.** Transcripts, diagnostics and raw workspaces are not kept by default.
- **The Consumer sets retention.** The Consumer sets retention in versioned configuration within limits the kit sets. This record names no period, and promises no erasure from Git, issue history or notifications.

## 11. Supported recovery limits

A rebuild uses only the durable records in the Reporting destination and facts checked again at their own source (pull requests, commits and tags, as [RUN.md](../../skills/security-response/RUN.md#sources) "Sources" checks them). A rebuild after the local folder is deleted gives back each fact point 10 lists, or shows it as missing. Each decision is checked again as in point 5. A decision that was made but not written and read back is pending. One lost before its write is gone, and a person makes it again. What cannot be verified stays pending for a person.

## 12. The limits of editable history

The Reporting destination's history can be edited or deleted, by the reporting App ([ADR 0075 "Consequences"](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#consequences)) and by any account with write access to it. Read-back shows only what a record held when it was read. This record claims neither that a later change is prevented nor that it is always detected.

## 13. No Fix pass yet

[ADR 0075 point 2](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#2-delivery-is-mandatory-and-a-receipt-needs-read-back)'s "No Fix pass" stands. Whether a Fix pass can ever run where Confidential delivery is in force stays open.

## 14. Nothing public

Nothing in a Response decision reaches public output ([ADR 0059](0059-a-pr-audits-public-output-carries-no-count-or-severity.md)). The findings ledger stays the response's only public projection, written only through the existing close that a person merges ([RUN.md](../../skills/security-response/RUN.md#close-and-the-findings-ledger)).

## Open mechanisms (proposed)

These stay open. None is claimed as proven or decided, and nothing here claims a platform behaviour.

- How recovery is shown to be complete and correct.
- How the approved list is checked against GitHub accounts over time, through renames and removals.
- Whether a Fix pass can ever run where Confidential delivery is in force.

## What stays as it is

- Every mode of `security-response`, and every `record` form, behaves as today. The run still reads draft advisories only. **Note 2026-12-28 ([#1184](https://github.com/mnaimfaizy/agent-kit/issues/1184)):** where the reporting policy is confidential, each mode also reads the Reporting destination through `response-source.mjs`, and writes each Response record only after a person approves it, under this record's rules ([RUN.md](../../skills/security-response/RUN.md#confidential-rows)). With no policy, or a Private one, every mode and form behaves as before, except that the skill needs Node 22 or later and `git` and checks the policy at each mode's start, and that, when it cannot check the policy, no run closes and it never says "nothing to respond to". No rule of this record changes.
- Private delivery, and every draft advisory for Consumers who do not opt in.
- `SECURITY.md` and `docs/security-audit.md`.
- The findings ledger, its format and its close.
- How a person's decision under ADR 0075 point 4 is recorded so that it ends a Delivery hold stays open in [ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md) "Still open", with every other item there. **Noted 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** it is recorded as a Closing decision, which is not built, and it ends no Delivery hold ([ADR 0035 point 5](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#5-how-a-delivery-hold-is-shown-and-lifted)).
- No Response decision goes to a Run Record or a Sink ([ADR 0021](0021-run-records-go-to-a-private-sink-and-raw-folders-only-to-an-expiring-bucket.md)). A Response decision is not a Stage write under [ADR 0026](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md).
- [ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md), ADR 0059 and ADR 0075 each gain one dated note that links here. Nothing else in them changes.
- ADR 0016, [ADR 0017](0017-deep-scan-is-a-security-audit-mode-not-its-own-skill.md), [ADR 0025](0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md) and [ADR 0028](0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md) stay proposed and unchanged, and this record takes no authority from them. The Deep scan keeps Private delivery.

## Considered Options

- **Keep decisions on the local board.** Rejected: the board is never committed or sent anywhere, so a lost folder would take every decision with it, and nothing outside one machine could check who made one.
- **Let the reporting App record decisions.** Rejected: the App is the delivery credential, and one credential that both delivers a report and decides its findings could close what it delivered.
- **Treat a successful write call as recorded.** Rejected, as for deliveries in ADR 0075: a call can succeed while the record lands somewhere else, is changed afterwards or cannot be read.
- **Let triage land outcomes, as the run does today.** Rejected where Confidential delivery is in force: a triage outcome is written by an agent, and a decision there must be a person's.

## Consequences

- **Each decision needs a person each time.** Approval covers one submission, so a change, a correction or a repeat after a lost write is approved again.
- **Response depends on the Reporting destination.** A decision that cannot be read back is not applied, so while the Reporting destination cannot be read no finding closes there.
