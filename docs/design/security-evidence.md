# Security evidence

**Built, and the sweep asks it; the merge gate does not yet.** `cli/src/factory/security/evidence.mjs` is the one function that says what the evidence of one security result is, where Confidential delivery is in force ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md), point 9; [#1236](https://github.com/mnaimfaizy/agent-kit/issues/1236)). The [sweep](#who-asks) calls it, so what the sweep moves, holds and releases depends on it; the merge gate still decides from the status. **No confidential audit can pass:** [Execution authority](execution-authority.md) holds no profile as shown, this build refuses every confidential run ([Reporting eligibility](reporting-eligibility.md)), and no [Release approval](release-approval.md) exists. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

The module alone calls the [run reader](workflow-publication.md#the-run-reader) and Execution authority, and a static test holds that. The sweep's bundle holds it. The [host reader](local-publication.md#the-evidence) is not in the bundle: the Orchestrate engine hands it in.

## Who asks

The sweep of both engines plans first and names the tasks whose next step depends on a security run's evidence; the shell then reads, and the sweep plans again with the answers. One sweep reads for at most five tasks, and one judgement of a workflow run takes ten requests or more. A task that was not reached counts as `wait`, not reached. Without a confidential policy, such a Claim or a Host run record, nothing is read. Before a security Stage starts under such a policy, the sweep first looks for an older result that the new audit would repeat: older comments of a task with more than 100, a Claim of the other engine on the head, and a head that the merge gate's comment shows as carried. What the sweep does with an answer is on the [pause page](../factory/pause.md#under-confidential-delivery).

## When the evidence is needed

A security result needs evidence when **one** of these says that Confidential delivery is in force for it:

- the reporting policy at the default branch's current commit is confidential;
- the Claim's comment carries the [third line](#the-claims-third-line), which says so;
- the engine has a Host run record for the Claim.

So a policy that is removed or made private later does not turn a held result into a pass. A policy that cannot be read is no "no". With none of the three the answer is `not-in-force`, and a reader judges the result as before, by the status's creator.

## The Claim's third line

A security Claim that a sweep writes under a confidential policy has this as its third line, on both engines:

```text
<!-- factory:claim-delivery v=1 confidential base=<full commit> -->
```

`base` is the pull request's base commit as the sweep has just read it, and the audit is started on exactly that commit. A queued Claim that has the line is never resumed, under any policy. The sweep adds the line right before it writes the Claim. The sentence for a person moves to the fourth line, and a release keeps the third. Who starts such an audit, and when none starts, is on the [Dispatcher's](../factory/dispatcher.md#when-no-security-stage-starts) and the [Orchestrate engine's](../factory/orchestrate.md#the-security-stage-under-a-confidential-policy) pages.

## The function

`securityEvidence(deps, input)` is synchronous and only reads: GitHub with `GET`, and, through the host reader, local files. It sends no request to the Reporting destination, holds no reporting credential and reads no report.

| `deps`  | What it is                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh`    | the caller's own `gh`                                                                                                                                   |
| `wait`  | the pause between two tries of a read                                                                                                                   |
| `reads` | the [reads of the policy and the approval at a commit](#the-reads-over-the-api), one set for one sweep                                                  |
| `now`   | the time, in milliseconds                                                                                                                               |
| `log`   | takes one line                                                                                                                                          |
| `host`  | the Orchestrate engine alone: `read` (the host reader), `recorded(claim)` and `running(claim)`, the engine's state folder `stateDir` and its `settings` |

| `input`      | What it is                                                                                                                    | Where it comes from            |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `repository` | `owner/name`                                                                                                                  | the caller's own repository    |
| `source`     | the repository's numeric id                                                                                                   | GitHub                         |
| `branch`     | the default branch's name                                                                                                     | GitHub                         |
| `issue`      | the task's number                                                                                                             | the tracker                    |
| `claim`      | the Claim as `claimsOf` reads it, or `null`                                                                                   | the engine's own Claim comment |
| `body`       | that comment's text: line 2 gives the head, line 3 the base                                                                   | the same                       |
| `head`       | the head that is judged                                                                                                       | the pull request               |
| `status`     | the engine's newest security status on it, or `null`                                                                          | the commit statuses            |
| `policy`     | the policy at the default branch: `{ state }`                                                                                 | the reads                      |
| `carry`      | what a carry-over needs, in [Execution authority's form](execution-authority.md#1-the-input-and-who-may-supply-it), or `null` | the merge gate                 |

The base comes from the Claim's line, never from the pull request, whose base can have moved since.

It gives one of these, and nothing else:

- `{ state: "not-in-force" }`;
- `{ state: "wait", running, reached, overdue }`: the evidence may still come. `reached` is `false` when this caller did not or could not ask. `overdue` is `true` only where a read failed (rows 7 and 11) more than two hours after the run's end, or after the Claim's `expires` when no end is known;
- `{ state: "judged", authority, delivery, completed, executed, result, reason }`. `result` is `pass`, `held` or `no-pass`. `completed` is `null` when nothing shows it. `executed` is `false` only where nothing ran: on the Workflow engine the run was found, ended, with its `publish` job skipped; on the Orchestrate engine there is no Host run record and the engine does not run the Claim. On the Workflow engine it is `true` where that is not shown, and `null` when no run was found or it has not ended; on the Orchestrate engine it is `true` as soon as there is a record or the engine runs the Claim. `reason` is one fixed id for the log, never for a person, and a delivered audit gets the same id whether it was held or not.

**A pass needs two answers:** `progress` from Execution authority and `pass` from the run reader. A status, a label or a comment never gives one of them. `createSecurityEvidence({ judge })` gives the same function over another Execution authority, for the suites alone.

## The answers

The first row that fits counts. **Final** means `judged`, unattributed, `unconfirmed` and `no-pass`, with `completed` that of the item a reader found, and `null` only without one.

| Row | What it finds                                                                                                   | Answer                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | the current policy cannot be read                                                                               | `wait`, not reached, whatever the Claim says                                     |
| 2   | none of the [three sources](#when-the-evidence-is-needed)                                                       | `not-in-force`                                                                   |
| 2a  | an Orchestrate Claim that is not void, with a `host` that neither records nor runs it                           | final, with `executed` `false`; neither the reader nor the settings are needed   |
| 3   | no Claim, a void one, or one without a second or third line in its form                                         | final, and no reader is called                                                   |
| 4   | a Claim of another engine, or an Orchestrate Claim and no `host`                                                | `wait`, not reached, also after its `expires`                                    |
| 5   | a Claim whose values the reader's input form refuses, or whose times are no times                               | final, and no reader is called                                                   |
| 6   | the engine still runs that Claim (Orchestrate)                                                                  | `wait`, `running`, until [the end of the wait](#the-end-of-the-wait); then final |
| 7   | the reader gives `unread`, its reads of the approval at a run's own commit included                             | `wait`, without an end                                                           |
| 8   | a run that is found and has not ended                                                                           | `wait`, `running`, until the end of the wait; then final                         |
| 9   | `start-record` or `teardown`                                                                                    | `wait`, until the end of the wait; then final                                    |
| 10  | any other `held` reason of a reader but `implementation-unproven`                                               | final                                                                            |
| 11  | a Workflow Claim, and the default branch's approval, or the approval or policy at the run's commit, is `unread` | `wait`, without an end                                                           |
| 12  | a Workflow Claim, and the policy at the run's commit is not confidential                                        | final                                                                            |
| 13  | a completed audit without a receipt, or on the Orchestrate engine with `implementation-unproven`                | `wait`, until the end of the wait; then row 14                                   |
| 14  | everything else                                                                                                 | `judged`, with Execution authority's two facts and the run's `completed`         |

In row 14:

- **The destination** is that of the policy at the audit run's own commit, and on the Orchestrate engine the one in the Host run record.
- **The expected implementation** of a Workflow run is the commit approved at the audit run's own commit, so an audit from before an update still counts. When the default branch has no approval that counts, it is the word `none`, so the result is unattributed and a report that arrived is not shown as missing. On the Orchestrate engine it is the one that the item names, so for an item with a digest the comparison can no longer fail: what proves the version is the [package proof](local-publication.md#what-the-package-proves) of its reader. An item that names no digest is asked for `none`, and never gets `progress`.
- **`result`** is `pass` only with `progress` and the reader's `pass`, and `held` only with the reader's `held`. Otherwise it is `no-pass`.
- **The attempt** is the run's first: both readers hold a repeated run.

## The end of the wait

Two hours after the run's end when it has ended, otherwise two hours after the Claim's `expires`. After it, what still waits in rows 6, 8 and 9 is final, and row 13 is judged with what is there. The two hours do not start again at a delivery: on the Orchestrate engine, an answer asked for after them, between a receipt and [its package note](local-publication.md#around-a-delivery), is final and gives no pass. Rows 7 and 11, a read that fails, and row 4 have no end here.

**The times come from different clocks,** nothing corrects for that, and no bound on how far they differ is known: a run's end is GitHub's time, on the Orchestrate engine the end in the Host run record is that computer's, a Claim's `expires` is the clock of the sweep that wrote it, and the reader compares them with its own. A clock that is off by some amount ends the wait that much earlier or later.

**A Claim's `expires`** has to cover the whole run, because an item that ends after it is refused. A security Claim written under a confidential policy lasts the security limit (at least the default, 45 minutes) plus the usual 15 minutes plus 120: 180 minutes with the defaults, on both engines. The confidential workflow's jobs make 100 minutes; the rest is for a Caller's own jobs and for waiting: GitHub promises no limit for the wait for a job's machine, and a wait for a required reviewer of the environment counts too. An audit that ends after `expires` is held. The scan's own limit is unchanged.

## The reads over the API

The Dispatcher reads the policy from Git objects at its checkout. A sweep by hand and the Orchestrate engine read it over the API. The function takes the policy from its caller.

A sweep by hand, the Orchestrate engine and this function read the reporting policy and the Release approval over GitHub's API, through `cli/src/factory/security/trusted-reads.mjs`. It lists the folder at a commit or branch and then reads the one file by its id, since GitHub follows a link that is read by its path. The policy is `absent`, `private`, `confidential` with the destination's id, `unreadable`, or `unread` when no answer came in three tries. The approval is its `release_commit` when the file is in the approval tool's form, `approved` and its verifier commit is not the release's; otherwise none, or `unread`. So each read is one request where the folder or the file is not there, and two where the file is, each tried up to three times. Without a ref GitHub reads the default branch, so the current policy and approval are asked for without one: a tag can carry the branch's name.

Over the API, a `.github` that is a plain file answers as a folder that is not there, so the policy is `absent`, while the read from Git objects calls it `unreadable`. GitHub's documentation does not say what the listing answers for a folder that is a link to a folder, nor how a file's Base64 is broken into lines.

## The limits

- **Attribution on the real platform is unshown,** and no confidential audit passes.
- **A Host run record lies on one computer.** A reader without a `host` cannot see that source. For an Orchestrate Claim without the third line, under a private policy, it answers `not-in-force`, because waiting there would change behaviour without a confidential policy.
- **A Claim does not say which computer ran it.** An engine on a second computer finds no record and calls the Claim final.
- **A withdrawn older version** is not seen after the Consumer has taken in a newer one, because the approval is read at the run's own commit.
- **Missing rights read as `absent`.** GitHub answers 404 to a token that may not read the repository's contents, as it does for a folder that is not there.
- **An edited third line** takes a source away. Edited last by anyone but the engine's login, the Claim is void: it is not resumed, and the task is [held](../factory/pause.md#a-security-hold). Edited by that login itself, with line 3 removed or out of form, under a private or no policy, the Claim is resumed as an ordinary one. In both cases, without a valid line 3, the function answers `not-in-force` for it, unless a Host run record says otherwise.
- **A failed package check on the Orchestrate engine looks like one that is not there yet.** A completed audit whose package is [not proven](local-publication.md#what-the-package-proves) waits until the end of the wait, whether its check failed or the publisher's note has not come.

## What was seen on GitHub

Two observations. In the first, a chain of stand-in scripts, without a model, showed how a reader gets from a Claim to its run, and that a repeated and a second run are held. The second was made with a retention time of one day: after it GitHub had deleted the runs, their jobs and the commit statuses, while commits, issues and comments were still there. A commit that had results then looks like one that never had any.

So the design never reads a missing status as "not audited yet" and never keeps a copy that could pass for the proof.

## The tests

`scripts/factory-security-evidence-answers.static.test.mjs` (each row alone, the order, the end of the wait, and that the production export never gives a pass), `scripts/factory-security-evidence.static.test.mjs` (who calls what), `scripts/factory-security-evidence-bundle.int.test.mjs` (the built bundle, against a stand-in for GitHub), `scripts/factory-trusted-reads.static.test.mjs` and `scripts/factory-trusted-reads-approval.int.test.mjs` (the reads, and one table through the reader and `release-approval.mjs check`). Every value in them is made up.
