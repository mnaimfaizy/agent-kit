# The review-respond Stage

When the review fails, the Factory answers it in the pull request: a **Response round** works the review's open threads on the pull request's own branch and pushes a new head, and the review judges that head again. The task is not rebuilt. The design is [ADR 0057](../adr/0057-in-the-factory-a-failed-review-is-answered-in-its-pull-request-and-a-declined-blocking-finding-holds.md); what a round does to the threads is in [Review response](../review-response.md#factory-mode).

The Stage runs on the Workflow engine, in the `factory-review-respond` Caller, which the sweep starts by `workflow_dispatch` with `issue`, `attempt` and `claim` as it does every Stage. An engine that does not run it (the Orchestrate engine lists its Stages) keeps the rebuild: a failed review goes back to `factory:building`.

## When it starts

The state is `factory:review-responding`. It is a running state: its task holds a [Slot](slots.md), and its Allowed paths keep an overlapping task from building.

| The task                                                                                                                                       | The sweep                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory:reviewing`, the engine's `factory/review` is `failure` on the head, and the Review report says only declined Blocking threads fail it | Releases the review Claim `failed`, posts a `review-respond` request and moves to `factory:needs-decision`: no round starts ([when a person decides](#when-a-person-decides)).                                                                                                              |
| `factory:reviewing`, the engine's `factory/review` is `failure` on the head                                                                    | Releases the review Claim `failed`, writes a `review-respond` Claim, moves to `factory:review-responding` and starts `factory-review-respond`. It leaves no findings note: the round reads the open threads.                                                                                |
| `factory:checking`, the review failed alone on a head the [security Stage pushed](security.md#when-the-audit-writes-a-fix) or a resolved head  | Notes the failed head (one Attempt, as a failed check always is), ends the Stages on the head, and starts the round the same way. A QA or security failure beside it keeps the rebuild: a round answers review threads only. The same held review asks a person, as in `factory:reviewing`. |
| `factory:review-responding`, the head still carries the failed review                                                                          | Waits while the round's Claim is live. Once it ended without a head, asks a person ([below](#when-a-person-decides)), unless the end was the first `error` in a row, which is free and starts the round again.                                                                              |
| `factory:review-responding`, the head no longer carries it                                                                                     | The head moved. Releases the round's Claim and moves back to `factory:reviewing`, where the review starts as on any head with no check.                                                                                                                                                     |

**A response head.** The Caller's `settle` job leaves a note on the task's issue before it pushes: `<!-- factory:review-response v=1 head=<failed head> next=<new head> -->` ([markers](markers.md)). The sweep knows a head is the round's by that note alone, and releases the Claim `done`. A head with no note, pushed by someone else while the round ran, is **a stranger's push**: the round's run is cancelled by its nonce, its Claim is released `stopped` (no Attempt), and the new head is reviewed all the same.

## When a round cannot run

Four cases cannot be answered in the pull request. Each falls back to what a failed review did before the Stage existed: the round's Claim is released `stopped` and cancelled by its nonce, the findings note for the failed head is left once (when there is a head), and a build Attempt starts from `main` on a new branch, which later closes the earlier pull request as superseded ([build](build.md#a-rebuild-closes-the-pull-requests-it-replaced)). The failed review was counted as one Attempt when the round started, and the round ran nothing, so the fallback adds none: with the Attempts used up the task goes to `factory:needs-decision` instead, as it does for any failed review.

| The case                                                                        | How the sweep learns of it                                                                                                                  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| The newest Attempt's branch has **no open pull request** (closed, or none read) | The pull request read for that branch. A merged one is the task's result and is left alone, with a notice.                                  |
| The **branch is gone**                                                          | The pull request is read without a head, so there is nothing to push to.                                                                    |
| The responder's **gate refuses** the pull request                               | An engine-written note for the round's Claim, `factory:review-response-refused` ([markers](markers.md)), left by the Caller's `refuse` job. |
| The **`factory-review-respond` Caller is missing**                              | The dispatch answers 404. The shell leaves one notice, `factory:review-respond-caller-missing`, and the next sweep rebuilds.                |

The first two cases are found only for a task already in `factory:review-responding`: a task in `factory:reviewing` or `factory:checking` with no open pull request shows no failed review at all (the check is read by the pull request's head), so it is left alone with a notice, as before.

**Why the Caller tells the sweep about a refusal.** The reusable answers a refusal only with a comment on the pull request and a skipped publish, and its outputs are the same for a refusal, a round with nothing to answer and a failure, so neither the Caller nor the sweep can read it from there. The Caller's `target` job therefore runs the reusable's own protected-path check on the files the pull request changes before anything starts, and when it refuses, a `refuse` job leaves a note naming the round's Claim and the responder never starts. The alternatives were a release comment from the Caller (it writes none yet, so a refusal would wait out the Claim's expiry, 120 minutes by default) and reading the reusable's pull request comment (prose a sweep must not depend on). The check is the reusable's own function and reads the Caller's one list of extra protected paths (the same list the reusable's `extra_protected_paths` input gets), so the two agree as long as a Consumer keeps that list in one place, and the reusable keeps its gate as the authority. Only the protected-path refusal is known early: any other refusal (an unportable path, say) still ends in a round with no head, which the Claim's expiry counts as a failed round. A refusal is tied to the Claim it names, so the rebuilt pull request, which may change other paths, gets its own round.

**The missing Caller.** A Consumer who upgraded the bundle without the Caller keeps working. The first failed review dispatches the Stage, gets the 404 and leaves one notice on the issue that says the Caller is not installed and where the kit ships it. The sweep reads that notice by its marker: the round is rebuilt the next sweep, and the task is rebuilt from then on, until a Decision Request is answered and the task re-queued, without dispatching again, so the notice is posted once until the task is re-queued, and a task re-queued with the Caller still missing gets one more. Another task tries the Caller afresh.

## Attempts

Rounds share `max_attempts` with the builds and reviews of the task ([Attempts](attempts.md)). A failed review is one Attempt, whichever way it is answered, so each round counts one. A round that then ends without a head counts one more:

- its Claim expires: the run is cancelled by its nonce and the Claim is released `expired`;
- its release comment says `failed` or a stopped limit: the Claim is released `failed`;
- its release comment says `error`: the first one in a row is free, the Claim is released `error`, and a later one counts.

A round ended this way does not start again: a person decides ([below](#when-a-person-decides)). The exception is the first `error` in a row, which is free: it starts the round again on the same head. When the Attempts are used up, no request of this kind is asked: the sweep posts the `attempts` Decision Request and moves the task to `factory:needs-decision`. A round whose release comment carries a `Refused:` line of the closed list (a Stage refused before its Launcher started) pauses the task as every Stage does: one comment, `factory:paused`, the Claim released `paused`, no Attempt ([pausing](pause.md#a-stage-refused-before-it-starts)).

## When a person decides

Two cases send the task to `factory:needs-decision` with a [`review-respond` Decision Request](decisions.md#the-review-respond-request) instead of another round:

| The case                                                                                                                                         | What the sweep does                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The review is held.** The Review report says only declined Blocking threads fail it ([held declined threads](review.md#held-declined-threads)) | Releases the review Claim `failed` (the failed review is one Attempt), posts the request and moves the task. No round starts: the responder does not answer a declined Blocking thread again, so another round would answer nothing new. |
| **A round left no new head.** It ended with its Claim expired, or released `failed`, or a second `error` in a row                                | The round is the Attempt that counted, so the request follows it: the sweep cancels a run that is still going, posts the request and moves the task from `factory:review-responding`. The request says the round pushed nothing.         |

Nothing is asked when the Attempts are used up first: that is the `attempts` request, as for any failed review. A request is posted once: a sweep that ended after posting finds it again, newer than every Claim, and only moves the task.

**The answer.** The person replies with one of three options and swaps `factory:needs-decision` for `factory:queued`. The answer starts the Attempt count again, so rounds, reviews and failed checks before the request do not count after it.

| The answer                    | The sweep                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1, re-review**              | Writes a `review` Claim at Attempt 1, moves the task to `factory:reviewing` and starts the review on the pull request's current head, which is the same head when nobody pushed. The old failed check on that head is not read while the new review's Claim is live: the review writes its own check, and a held review that is still held asks again. |
| **2, another round**          | Moves the task to `factory:review-responding` under a new round Claim at Attempt 1. The person's replies on the threads reach the round as Maintainer guidance by the rule [Review response](../review-response.md#factory-mode) already has for write access: the sweep does nothing else for them.                                                   |
| **3, rebuild**                | The task is queued as before: the plan Stage runs again at Attempt 1, and the next build opens a new pull request, which closes this one as superseded ([build](build.md#a-rebuild-closes-the-pull-requests-it-replaced)).                                                                                                                             |
| anything that names no option | One comment says so, and the task goes back to `factory:needs-decision`. Nothing starts.                                                                                                                                                                                                                                                               |

A re-review or another round needs an open pull request on the newest Attempt's branch; without one the answer is a rebuild, and so is "another round" on an engine that runs no review-respond Stage or whose Caller was found missing. An answer is used once: after any Claim is written following the request, a later re-queue is read as an ordinary one. Both wait while `max_running` or the Daily cap leaves no room, staying `factory:queued`.

## Known limits

- The sweep reads how a round ended from the engine's release comment for its Claim, as it reads a refusal. The Caller writes no release comment yet, so until it does an ended round is seen only by its Claim expiring, and the request that follows waits for that expiry.
- A round that can run but pushes nothing (the App missing, the head moved before the push, nothing left to answer) is not told apart from a round that failed: its Claim expires, and the request says the round pushed nothing, whatever the reason.
- The request links the pull request, not each thread: the sweep does not read thread text or addresses, and the request quotes none. The held threads are listed in the Review report on the pull request.

## Limits and config

- `limits.review_respond` of the factory config sets two things only ([limits](limits.md)): its `minutes` plus 15 minutes is when the round's Claim expires, and its `tokens` is what the Daily cap reserves for it. The Caller enforces no limit, so `turns` changes nothing and `tokens` caps no spend. Without a row it is 80 turns, 120 minutes and 2,000,000 tokens; the 120 minutes outlast the longest run the Caller's workflows allow, and a test ties the two together.
- `review_respond.findings` is `blocking` (the default) or `all` (the Nits too). The `factory-review-respond` Caller reads it from the default branch's config when the round starts. The sweep reads it too, so that a value that is neither says why in its log and the round takes `blocking`; a missing key is `blocking`.

## Where it lives

| Part                 | File                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------- |
| The sweep's moves    | `cli/src/factory/sweep/sweep-core.mjs`, `cli/src/factory/sweep/review-response-notes.mjs` |
| The label's evidence | `cli/src/factory/labels/evidence.mjs`                                                     |
| The Caller           | `.github/workflows/factory-review-respond.yml`                                            |
| The head note        | `.github/agent-runtime/review-response-publish.mjs`                                       |
| Fixtures             | `scripts/fixtures/factory/sweep/review-respond-*.json`, `label-*review-respond*.json`     |
| The 404 and the note | `cli/src/factory/engine/workflow-engine.mjs`, `cli/src/factory/sweep/shell.mjs`           |
