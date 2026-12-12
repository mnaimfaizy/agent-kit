# The review-respond Stage

When the review fails, the Factory answers it in the pull request: a **Response round** works the review's open threads on the pull request's own branch and pushes a new head, and the review judges that head again. The task is not rebuilt. The design is [ADR 0057](../adr/0057-in-the-factory-a-failed-review-is-answered-in-its-pull-request-and-a-declined-blocking-finding-holds.md); what a round does to the threads is in [Review response](../review-response.md#factory-mode).

The Stage runs on the Workflow engine, in the `factory-review-respond` Caller, which the sweep starts by `workflow_dispatch` with `issue`, `attempt` and `claim` as it does every Stage. An engine that does not run it (the Orchestrate engine lists its Stages) keeps the rebuild: a failed review goes back to `factory:building`.

## When it starts

The state is `factory:review-responding`. It is a running state: its task holds a [Slot](slots.md), and its Allowed paths keep an overlapping task from building.

| The task                                                                                                                                      | The sweep                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory:reviewing`, the engine's `factory/review` is `failure` on the head                                                                   | Releases the review Claim `failed`, writes a `review-respond` Claim, moves to `factory:review-responding` and starts `factory-review-respond`. It leaves no findings note: the round reads the open threads.                 |
| `factory:checking`, the review failed alone on a head the [security Stage pushed](security.md#when-the-audit-writes-a-fix) or a resolved head | Notes the failed head (one Attempt, as a failed check always is), ends the Stages on the head, and starts the round the same way. A QA or security failure beside it keeps the rebuild: a round answers review threads only. |
| `factory:review-responding`, the head still carries the failed review                                                                         | Waits while the round's Claim is live. Once it ended without a head (below), starts another round while Attempts last.                                                                                                       |
| `factory:review-responding`, the head no longer carries it                                                                                    | The head moved. Releases the round's Claim and moves back to `factory:reviewing`, where the review starts as on any head with no check.                                                                                      |

**A response head.** The Caller's `settle` job leaves a note on the task's issue before it pushes: `<!-- factory:review-response v=1 head=<failed head> next=<new head> -->` ([markers](markers.md)). The sweep knows a head is the round's by that note alone, and releases the Claim `done`. A head with no note, pushed by someone else while the round ran, is **a stranger's push**: the round's run is cancelled by its nonce, its Claim is released `stopped` (no Attempt), and the new head is reviewed all the same.

## Attempts

Rounds share `max_attempts` with the builds and reviews of the task ([Attempts](attempts.md)). A failed review is one Attempt, whichever way it is answered, so each round counts one. A round that then ends without a head counts one more:

- its Claim expires: the run is cancelled by its nonce and the Claim is released `expired`;
- its release comment says `failed` or a stopped limit: the Claim is released `failed`;
- its release comment says `error`: the first one in a row is free, the Claim is released `error`, and a later one counts.

A round ended this way starts again on the same head. When the Attempts are used up, no round starts: the sweep posts the `attempts` Decision Request and moves the task to `factory:needs-decision`. A round whose release comment carries a `Refused:` line of the closed list (a Stage refused before its Launcher started) pauses the task as every Stage does: one comment, `factory:paused`, the Claim released `paused`, no Attempt ([pausing](pause.md#a-stage-refused-before-it-starts)).

## Known limits

- The sweep reads how a round ended from the engine's release comment for its Claim, as it reads a refusal. The Caller writes no release comment yet, so until it does an ended round is seen only by its Claim expiring.
- A round that cannot run at all (no open pull request, the App missing, the head moved before the push) is not answered here. A review held by declined Blocking threads is not told apart yet: the sweep reads no `held` until [#882](https://github.com/mnaimfaizy/agent-kit/issues/882), so it starts rounds like any other failed review.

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
