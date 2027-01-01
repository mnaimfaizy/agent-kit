---
status: accepted
---

# Confidential delivery is opt-in, and a delivery counts only once it is read back

A security audit delivers its findings by Private delivery: finding text goes to a draft GitHub Security Advisory, plus optional email. If publishing still fails after its retries, the report is emailed when email is on, and is otherwise lost until the audit runs again. Run Records are optional, hold only fields that are safe to publish, and are not a delivery channel. Nothing makes a delivery mandatory, proves it arrived, or keeps a report from being lost.

**Confidential delivery** is a second path, for Consumers who opt in, to a private place the Consumer owns, the **Reporting destination**. Where it is in force, delivery is mandatory. This record states the requirements below, and leaves exact fields to code and schemas. Accepting it accepts those requirements only: the path is not built yet, and the items under "Open mechanisms (proposed)" stay open.

Decided in [Define mandatory Confidential delivery in one ADR](https://github.com/mnaimfaizy/agent-kit/issues/1118).

## 1. One owner

This record is the only place the Confidential delivery rules are written. Other documents link here instead of restating them.

Private delivery keeps its meaning: finding text goes only to a draft GitHub Security Advisory, plus optional email. Confidential delivery is a separate path, not a wider meaning of Private delivery, and it is never called private reporting or private delivery. Consumers who do not opt in keep today's advisory behaviour unchanged.

## 2. Delivery is mandatory, and a receipt needs read-back

- **Every execution leaves a record.** Where Confidential delivery is in force, every audit execution, whether clean, incomplete, failed or with findings, produces a minimal execution record in the Consumer's Reporting destination. An audit with findings to act on adds exactly one confidential report-level record, which holds all of its finding detail. A repeated publish or a recovery never creates a second one. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** when the Execution facts or the stored admission of an execution cannot be had, the publisher uses no key and writes no record. The run then counts as undelivered, never as clean, and a person closes it with a recorded decision. This is not built yet.
- **The Reporting destination is the Consumer's and does nothing else.** At first it is one access-restricted private GitHub repository per Consumer. Reporting destinations shared between Consumers wait until they are qualified. Its readers, notifications, installed apps, webhooks and automation are restricted to the Consumer's approved boundary. No central reporting service is required. **Amended 2026-12-23 ([#1134](https://github.com/mnaimfaizy/agent-kit/issues/1134)):** under [ADR 0077](0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md), the Reporting destination also holds the Response decisions about its records. Nothing else in this record changes.
- **The Reporting destination is checked around every write.** It is identified by a stable numeric ID. Its identity, exact visibility and access are checked before every write, and the result is checked after it. A change in any of them stops further writes until it is reconciled.
- **Each delivery has one identity.** That identity is stable and bound to the original execution, the Reporting destination and the report's digest.
- **A receipt needs read-back.** A receipt is issued only after the publisher has read the written records back from the Reporting destination and matched them to that identity and digest. A successful API call alone is not a receipt.
- **The receipt is minimal.** What gates progression sees only a minimal, attributable result. Finding detail, counts and severity are not in the receipt; they stay in the Reporting destination.
- **No delivery, no progression.** A missing, failed or uncertain delivery never allows progression. How that hold appears in Stage checks, labels and Attempt accounting, and how it is lifted, belongs to the separate Stage check authority work, which cites this rule.
- **No fallback.** Delivery never falls back to advisories, email or Run Records. Where Confidential delivery is in force, no full report or session transcript is emailed or filed as a draft advisory, including after a failed publish or an empty report. No email carries finding detail, counts or severity.
- **No Fix pass.** No Fix pass runs where Confidential delivery is in force. Introduced findings are held, and their detail goes to the Reporting destination. Whether a Fix pass can ever run there belongs to the human response authority work. This departs from [ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md) only where the path is in force.

## 3. Publisher authority is isolated

- **Its own credential.** Confidential delivery uses a dedicated GitHub App owned by the Consumer, scoped to the Reporting destination and to the fewest operations delivery needs. It never reuses the job token, the Orchestrate engine's token, or the optional Consumer App of [ADR 0026](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md). On the Workflow engine its token is minted only in the publication job. [ADR 0037](0037-the-workflow-dispatcher-is-one-queued-sweep-over-the-tracker.md) says only the build Stage's publish job mints a Consumer-owned App's token. Where Confidential delivery is in force, this job is a further exception to that sentence, as the security fix push of ADR 0055 already is. ADR 0037 is not changed here; the work that adds this job gives it a dated note saying so before the path is qualified.
- **Only trusted code holds it.** Only trusted publication code at a reviewed revision holds the reporting credential. The audit's agent, the pull request job and any other context that runs untrusted content never hold it, and never hold a key that decrypts a report. This follows [ADR 0005](0005-review-responder-holds-no-write-credential.md)'s pattern, where a job that runs pull request code holds no write credential and a separate trusted job publishes for it, and ADR 0026's rule that every GitHub write is a trusted step working from the Stage result. The proposed [ADR 0025](0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md) also says no agent holds a GitHub write credential; this record takes no authority from it. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** the trusted code of the **Reporting setup check** (point 5), at a reviewed revision, may hold the reporting credential too. On the Workflow engine it is one more job, which a person starts on the default branch. So the publication job is no longer the only one that mints this token, and this job is a further exception to [ADR 0037](0037-the-workflow-dispatcher-is-one-queued-sweep-over-the-tracker.md)'s sentence. It runs in the protected environment of the publication job, and the installed package is checked before any secret is in reach. From the App's private key it mints a token that reaches the Reporting destination alone and can only read. The key itself could mint more, so the job is protected as the publication job is. On the Orchestrate engine it is a call that a person starts under the publisher's own account, which neither the engine nor an audit's agent can use. The host's package tool checks the installed package before the account reads a secret, and the token has the same rights. Neither holds a key that opens a report or a model credential, and neither starts an audit. Neither is built yet.
- **Three separate privileges.** Reporting, Stage check status and verification are separate. The reporting credential writes no status. Dispatchers, sweeps and gates read a minimal result and hold no reporting credential; on the Workflow engine the Dispatcher keeps only `GITHUB_TOKEN` (ADR 0037).
- **On the Workflow engine,** publication runs in a separate, protected job from the default branch. For a standalone pull request audit, it runs in a trusted follow-up from the default branch, bound to the exact head that was audited.
- **On the Orchestrate engine,** publication runs as a separate, short-lived publisher after the audit's sandbox is torn down. It holds the reporting credential and not the engine's token. [ADR 0039](0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md) is amended to allow exactly this.
- **Reports cross between jobs only encrypted,** with established tooling, under keys the Consumer manages apart from the reporting credential. No plaintext report is shared as an artifact, output or log. On a single host, as on the Orchestrate engine after teardown, a report may stay in plaintext only where isolation, restricted access and cleanup are shown.
- **Consumer-side only, with no weaker arrangement.** At first only a trusted publisher on the Consumer's side is supported, inside the Consumer's own administrative trust boundary. The kit never falls back to a weaker arrangement. A setup for which the required isolation cannot be shown stays unsupported.

## 4. Recovery is the operator's, and it never reruns the audit

- **Read the Reporting destination first.** Before any repeated publish, the publisher checks the Reporting destination's actual state against the delivery identity. A matching complete delivery returns its existing receipt. A delivery with records missing is completed with only those records. A conflicting or ambiguous state stops writes.
- **An operator starts it, within a window.** Recovery is started by an operator within a bounded, configurable and protected window. This record names no value; the recovery work sets the default in versioned configuration. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** a delivery or a recovery inside the window goes on after the session or the approval that admitted the audit has ended or was withdrawn. A later release that has an approval of its own and holds the same public key may deliver a report that an earlier release admitted. That delivery never counts as a clean audit. The check of the installed package may hold a delivery until an approved package is there again. This is not built yet.
- **Original bytes, no model call.** Recovery republishes the original approved bytes through a verified, compatible publisher. It makes no model call and starts no paid rerun. Running a new paid audit to replace a lost or expired delivery needs a fresh human approval.
- **Unconfirmed stays pending.** An outcome that cannot be confirmed stays pending. After the window expires, after the head changes, or on conflicting evidence, a person decides again. A stale result is never applied to a new head.

## 5. Off by default

Confidential delivery is off unless a Consumer turns it on and is eligible for it. Unfinished parts of the path stay dormant in every intermediate build and release.

Until the path is qualified, a release may enable it only as a preview, for a bounded, authenticated qualification session tied to that exact release. Every other attempt to use it is refused. General opt-in needs independent verification of the published release and human acceptance.

**Amended 2026-12-23 by [ADR 0076](0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md):** a release is "tied to that exact release" only through an accepted Qualification record for it, and "independent verification of the published release" is an accepted Publication record. No rule of this record changes, and the first open mechanism below, the mechanism that proves a given release or preview is qualified, stays open.

**Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** a **Qualification session** is for trying the path, never for ordinary use, and no session qualifies a release. It counts only with the maintainer's signature. It names one version and its archive, one audit path, one source, one Reporting destination, and a time window of at most 14 days. It is tied to the exact release in one of two ways. After publication, it names a release that has a signed Release approval, which has not ended and is not withdrawn. Before publication, it names the release-prepared commit and its approved Candidate manifest.

Some facts that eligibility requires can only be shown by a run. A session may name such a fact as under test. It then admits only a fixed, made-up report, and never a model. A session with a model needs every fact shown. None of this is built yet.

This follows the pattern "off until earned by a recorded run" of [ADR 0028](0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md). ADR 0028 is proposed, and this record takes only the pattern from it, not its authority.

**Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** the code for general use may be in a build before general use is accepted. It stays closed until the maintainer, after the acceptance that this point asks for, signs a Release approval for that exact release that says so. Such an approval has an end and can be renewed. The maintainer's tool refuses an end more than 184 days ahead, and a run checks only that the end has not passed. Every later release needs its own. Before its first real audit, each Consumer shows, by a run with the made-up report in its own setup, the facts that only a run can show. That result counts for 30 days, and only for the same archive and the same approval. Without a valid one the approval admits only that run, with the made-up report and never a model. No session and no approval turns the path on for a Consumer whose policy does not ask for it. This is not built yet.

**Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** the facts about a Consumer's setup come from a **Reporting setup check** that a person starts from time to time. Its result is dated and counts for 30 days. It stops counting at once when the source, the Reporting destination, its owner or the publisher is no longer the one that the policy names. What GitHub does not let the check read is confirmed by a person, with a date. Nobody signs the result. It counts only at the trusted commit, or on a host in the place that only an administrator can change, and is as good as the review that took it in. Without a valid result no confidential audit starts. The publisher still checks the Reporting destination around every write, as point 2 says. This is not built yet.

The public key for sessions and approvals is part of each build, and no setting names another one. The maintainer keeps the private key out of reach of every agent and workflow. **When it is lost,** nothing new can be signed until a release holds another key. What was signed before stays valid until it ends. **When it is stolen,** every release that holds its public part accepts what the thief signs, until the Consumer updates to a release with another key.

A session or an approval can be withdrawn. A run asks no service whether something was withdrawn, so a withdrawal reaches a Consumer only once the Consumer takes it in. From then on no new audit starts under what was withdrawn. An audit that has started, and its delivery, go on (point 4).

## 6. Refuse before any provider use

When eligibility is missing, the run is refused before any model or provider is called, with no silent fallback. Eligibility is missing when:

- the path is dormant;
- the release is an unqualified preview and the run is not its authorised qualification session;
- trusted settings are absent or in conflict;
- a setting comes from untrusted input, such as audited content, a report or a pull request; or
- the combination is unsupported, which includes a Deep scan with Confidential delivery.

**Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** eligibility is also missing when neither a valid session nor a valid approval for general use admits the run, when a session for its path is there but is not valid, and when the setup check has no valid result for its path. An audit of the whole repository stays refused where Confidential delivery is in force, and nothing falls back to Private delivery for it. Nothing yet proves who started such an audit and for which commit, and no session or approval names it. A later record may change this.

A run refused here is not an audit execution under point 2; how a refusal is shown belongs to the Stage check authority work.

Settings resolve through the existing configuration rules: in the Caller ([ADR 0009](0009-stage-settings-resolve-in-the-caller.md)), and under the naming of the proposed [ADR 0022](0022-stage-settings-are-named-for-the-kit-not-the-harness.md), from which this record takes no authority. On a pull request event the Caller is the pull request's own copy ([ADR 0005](0005-review-responder-holds-no-write-credential.md)), so a setting that comes only from it is untrusted input under this rule. Trusted settings are read from the trusted base, as [ADR 0072](0072-consumers-control-ci-recovery-from-the-trusted-base.md) and [ADR 0074](0074-implementation-scope-mode-is-read-from-the-trusted-base-policy.md) read their own policies; those records are precedent here, not authority. The Deep scan is a mode of the audit under the proposed [ADR 0017](0017-deep-scan-is-a-security-audit-mode-not-its-own-skill.md), and keeps Private delivery there; refusing it with Confidential delivery is this record's rule, not ADR 0017's.

## 7. A switch alone never qualifies a release

No Kill switch, repository variable or configuration value can by itself turn on Confidential delivery or treat a release as qualified. That always also needs trusted eligibility evidence for the exact release.

## Open mechanisms (proposed)

These stay open. None is claimed as proven or decided, and nothing here claims that a platform enforces the isolation this record requires.

- The mechanism that proves a given release or preview is qualified, and how a run checks that proof without a central service. **Noted 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** point 5 now requires the maintainer's signature on each session and each approval, checked with the build's own public key. It shows that the maintainer approved it, not that the build is unchanged: whoever changes the code can remove the check. Nothing of it is built or shown, so this mechanism stays open.
- How a gate or reader confirms that a receipt came from the trusted publisher and not from another writer.
- Whether each engine's platform really enforces the required isolation for the publisher placements in point 3. On the Orchestrate engine this includes how the publisher receives the reporting credential while the engine, which runs the Dispatcher, never holds it.
- Safe serialisation and crash recovery when writes are concurrent or their outcome is ambiguous. Writes stay suspended in those cases until this is shown.
- Later options: publishing controlled by the Reporting destination with submit-only authority, fine-grained personal access tokens, and external key management.

**Noted 2026-12-29 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** for the Workflow engine, [Workflow publication](../design/workflow-publication.md) proposes an answer to two of these, in part. On the platform's isolation: one job of a separate workflow, in an environment limited to the default branch, holds the reporting credential, and no job that touches the pull request does. On confirming who published: a reader takes the result from GitHub's own record of the run and its jobs, though the receipt itself is not handed on yet. Neither has been shown on GitHub. No open mechanism is closed.

**Noted 2026-12-30 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** for the Orchestrate engine, [Local publication](../design/local-publication.md) proposes an answer to the same two, in part. On the platform's isolation: the publisher runs under an account of its own, which alone holds the reporting credential and the identities that open a report, and the engine hands it a sealed report only once nothing of the audit's sandbox is left. On confirming who published: the receipt lies in a folder that only the publisher's account can write. The engine's half is built, dormant; the publisher's is not. Neither has been shown on a real host. No open mechanism is closed.

**Noted 2026-12-31 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** the publisher's half is built too, dormant: the command that delivers a request with a token of its own and leaves the receipt, and a reader of the evidence ([design](../design/local-publication.md#the-publishers-command)). Nothing starts or calls either, and neither has been shown on a real host. No open mechanism is closed.

**Noted 2026-12-31 ([#1236](https://github.com/mnaimfaizy/agent-kit/issues/1236)):** for the Workflow engine the receipt's values are now handed on, in the name of a job of the confidential workflow, which the note of 2026-12-29 says they were not. One function reads the evidence of both engines, and no sweep or gate asks it yet ([design](../design/security-evidence.md)). Nothing of it has been shown on GitHub or on a real host. No open mechanism is closed.

## What stays as it is

- Run Records ([ADR 0021](0021-run-records-go-to-a-private-sink-and-raw-folders-only-to-an-expiring-bucket.md)) stay optional. A Sink failure never blocks delivery, and a Run Record carries no confidential reference.
- Factory metrics still come only from the tracker ([ADR 0044](0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)).
- The public output of an audit stays free of counts, severity and advisory IDs ([ADR 0059](0059-a-pr-audits-public-output-carries-no-count-or-severity.md)).
- For Consumers who do not opt in, Private delivery and every draft advisory that ADR 0055, [ADR 0059](0059-a-pr-audits-public-output-carries-no-count-or-severity.md) and [ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md) describe stay as they are. Where Confidential delivery is in force, the Reporting destination takes the place of each of those draft advisories, for Pre-existing and advised findings and for the failed-run draft, and of the full-report and transcript emails, and point 2's rules on email, the routine notice included, and on the Fix pass apply. Nothing else in those records changes. Each gains a dated note saying so from the work that owns it, the Stage check authority work for ADR 0035 and the human response authority work for ADR 0055 and ADR 0059, before the path is qualified. Stage check states stay with ADR 0035 and the Stage check authority work.
- [ADR 0016](0016-security-pocs-are-never-delivered-rather-than-never-produced.md), ADR 0017, ADR 0022, ADR 0025 and ADR 0028 stay proposed and unchanged.

## Considered Options

- **Widen Private delivery to cover the new path.** Rejected: it would change a term every Consumer already relies on, and Consumers who do not opt in would no longer know what their audit does.
- **Use Run Records and their Sink as the channel.** Rejected: a Run Record holds only fields that are safe to publish, Run Records are optional, and a Sink failure must never block anything. A confidential report needs the opposite on each count.
- **Fall back to a draft advisory or email when the Reporting destination fails.** Rejected: the report would leave the Consumer's approved boundary, and a failure in the Reporting destination would go unrepaired.
- **Count a successful write call as delivered.** Rejected: a call can succeed while the record lands somewhere else, is changed afterwards or cannot be read. Only reading it back from the Reporting destination shows that it is there.
- **Reuse the job token, the Orchestrate engine's token or ADR 0026's Consumer App.** Rejected: each is reachable from more code than publication, and one credential that both writes the report and writes status could hide a report and still pass the gate.
- **A central reporting service run by the kit.** Rejected: the kit would hold every Consumer's findings and become a party each Consumer must trust.
- **Recover by running the audit again.** Rejected: it costs money, and a new run can report different findings, so the original approved report would be lost.
- **Shared Reporting destinations from the start.** Deferred: the access boundary of a shared one is harder to show, so it waits until it is qualified.

## Consequences

- **The reporting App can do more than append.** Its write access to the Reporting destination is wider than append-only: it could change records already there. Application logic alone cannot make the Reporting destination append-only. Read-back shows only what the records held when it ran, so this record claims neither that a later change is prevented nor that it is always detected.
- **A Reporting destination outage stops progression.** Because there is no fallback, a Consumer whose Reporting destination cannot be written or read holds every audited change until delivery or recovery succeeds, or, once the recovery window has passed, until a person decides again.
- **Consumers carry more setup.** Opting in means creating a dedicated private repository, a dedicated GitHub App and keys managed apart from it.
- **Every execution leaves a record**, clean ones included, so the Reporting destination grows with every audit, not only with findings. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** but for the case that point 2 names.
