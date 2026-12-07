# Claim expiry, Attempts and retries

A hung, failed or flaky Stage never blocks a task forever and never loops. The sweep does this from the Claims on the tracker alone: any sweep, from any run, finds an expired Claim.

## The Claim carries the count

A Claim is `<!-- factory:claim v=1 engine=… claim=<nonce> stage=<s> attempt=<n> run=<id> expires=<ISO> -->`. The newest Claim comment holds the Attempt number `n`, and the Claims before it hold the outcome of each earlier try (`released=done | failed | expired | error | question | stopped | paused`). The sweep counts nothing anywhere else. A Decision Request that a person answered starts the count again: only Claims written after it count. So does a restart or an enter, a [Human move](labels.md): only Claims written after its `factory:restart` comment count. A Claim someone else edited is void and counts as an expired one. A Claim released `paused` or `stopped` counts for nothing: pausing a task is never an Attempt ([pausing](pause.md)).

`released=` is the sweep's view of the Claim: `done` means the Stage answered, a hold included (a security audit that held the pull request is `released=done`, and the failed check is what counts the Attempt). The release comment's `outcome=` is the run's own view ([limits](limits.md#the-claims-release-comment)): a held audit is `outcome=failed`. The two are separate records on purpose, written by different parties at different times, and they need not use the same word for the same run. A [refused Stage](pause.md#a-stage-refused-before-it-starts)'s release reads `refused before it started` and its Claim is `released=paused`: its marker keeps `outcome=failed` for older readers ([limits](limits.md#the-claims-release-comment)), and no Attempt is used.

A Claim expires the Stage job's timeout plus 15 minutes after it is written (`limits.<stage>.minutes` plus the grace).

## What each case does

| Case                                                                                                                                     | The sweep                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Claim expired (any Stage)                                                                                                              | Cancels the Stage run by its nonce (`cancel-stage`), releases the Claim `expired`, counts one failed Attempt, and moves the task back: `queued` for a plan, `planned` for a build. A review is started again under a new Claim, and so are QA and security: the task stays in `factory:checking`.                                              |
| A late result, whose nonce is not the live Claim's                                                                                       | Ignored. A plan comment, a failure note or a wider-paths request answers only the Claim whose nonce it carries; a build's pull request answers only the Attempt whose branch it is on. A late result cannot move a task or rescue an expired Attempt.                                                                                          |
| A failure with findings                                                                                                                  | One failed Attempt (Claim released `failed`). The next build Attempt gets the engine's own notes (the failed build, the review's findings, the failed check, the failed CI checks' names) appended to the plan file its brief reads, after a header. Only the engine's comments after the latest Decision Request count, each cut and defused. |
| The first `error` (no valid result)                                                                                                      | No cost. The Claim is released `error` and the Stage starts again under a new Claim with the same Attempt number.                                                                                                                                                                                                                              |
| An `error` that says a maintainer must fix something (a missing credential, a missing or unusable advisories token, a harness not wired) | Not an `error` Attempt. The Stage was refused before the Launcher started, so the task is [paused](pause.md) with one comment and the Claim is released `paused`: no retry, no Attempt. It runs again on the same head once a person resumes it.                                                                                               |
| A second `error` in a row                                                                                                                | Counts as one failed Attempt, and so does each `error` after it. Any other outcome (`failed`, `expired`, `done`) ends the run of errors.                                                                                                                                                                                                       |
| `max_attempts` (default 3) failed Attempts                                                                                               | Posts one Decision Request through the shared renderer (kind `attempts`) and moves the task to `needs-decision`. It is posted once. A person's answer and a re-queue start the Attempts again, and the plan Stage runs again: the answer never approves a plan.                                                                                |

## Cancelling by nonce

Each Stage's Caller names its run `factory-<stage> #<issue> attempt <n> claim=<nonce>`. The Workflow engine lists the Caller's queued and running runs and cancels the one whose name ends `claim=<nonce>` exactly (`claim=abc` never matches `claim=abcd`). No such run, or one that ended meanwhile (HTTP 409), is done. A cancel that fails is logged and does not hold the release: the Claim is still released, and whatever the run still posts is a late result.

## How `error` is told from a leftover

A Stage check has no nonce. The tracker therefore reads each status's `createdAt`, and an `error` is the live Claim's answer only if it is no older than that Claim's comment. An older one is a leftover of an earlier run and is waited past, as before. A status without a time is read as a leftover.

## Known limits

- The sweep starts the QA and security Stages from `checking` under their own Claims ([qa](qa.md), [security](security.md)), and handles their expiry and `error` as it does the review Stage's: each Stage has its own Attempt count, and a Stage that runs `max_attempts` times without a result sends the task to `needs-decision`. A `failure` check keeps the move back to `building`, counted with the failed builds and reviews. QA ends `error` only when its reusable could not post a report (a head that moved, a diff GitHub cut short).
- The review's findings are its open review threads on the old pull request. The brief's findings section carries the engine's note about them (the check's description), not the thread text.
- Red CI's note names the failed checks and statuses and links the pull request's checks; it carries no log line, test output, annotation or check summary. The next Attempt reads the logs itself if it needs them.
- A plan or build Stage that ends without any result and without a failure note has no check to say `error`: its Claim expires, which counts as a failed Attempt.

`liveClaimsOf()` reads what is running now from one tracker read: each live Claim (not released, not expired) and each pending QA or security check on a task in `factory:checking`. Each entry says whether it is overdue, that is, running longer than its Stage's `limits.<stage>.minutes`. Overdue is only a report: the sweep still releases a Claim only when it expires.

## Where it lives

| Part                                                                                         | File                                                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Expiry, counting, `error`, exhaustion                                                        | `cli/src/factory/sweep/sweep-core.mjs`                       |
| What is running now (`liveClaimsOf()`: live Claims, pending QA and security checks, overdue) | `cli/src/factory/sweep/sweep-core.mjs`                       |
| Cancel by nonce                                                                              | `cli/src/factory/engine/workflow-engine.mjs` (`cancelStage`) |
| Status times                                                                                 | `cli/src/factory/tracker/github.mjs`                         |
| The findings section                                                                         | `cli/src/factory/build/findings.mjs`                         |
| Fixtures                                                                                     | `scripts/fixtures/factory/sweep/`                            |
