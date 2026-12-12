# The Factory's review Stage

The review Stage judges every new head of a task's pull request, and its result becomes the `factory/review` commit status, the first **Stage check**. The Dispatcher moves `factory:reviewing` to `factory:checking` on a `success`, or, on a `failure`, to `factory:review-responding` on an engine that runs the [review-respond Stage](review-respond.md) and back to `factory:building` on one that does not. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0011](../adr/0011-every-review-finding-is-a-thread.md), [0026](../adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md), [0034](../adr/0034-stages-never-move-a-factory-label.md) and [0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md). The Dispatcher is in [dispatcher.md](dispatcher.md), the build Stage in [build.md](build.md); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

**The review Stage runs on both engines.** On the Orchestrate engine ([the engine](engine.md)) the engine builds the review brief, runs the reviewer through the Launcher with no GitHub token in the sandbox, and publishes the Review report and its threads in its own process, then writes `factory/review` as the Workflow engine does.

## How a head is reviewed

1. The build Stage's verified head moves the task to `factory:reviewing` and releases the build Claim. The next sweep finds no review Claim, writes one (`stage=review`), reads it back and starts the `factory-review` Caller with `issue`, `attempt` and `claim`. The task keeps its slot: `reviewing` is a running state.
2. The Caller has four jobs:
   - **`target`** finds the open pull request of the task's newest build Attempt (`factory/<issue>/attempt-<n>`, from this repository) and its head and base.
   - **`start`** writes `factory/review` as `pending` on that head.
   - **`review`** wraps today's review reusable, `agent-review-reusable.yml`, with `factory: true`. The reviewer runs in a Launcher sandbox with no GitHub token, and the publish job, where no agent ran, posts its findings as threads and the Review report.
   - **`check`** runs whatever `review` did. It reads the report this run posted, written by the engine's identity, and writes the Stage check from its strict header.
3. Every new head starts with no Stage check, because a status belongs to one commit. A fix push is reviewed again, and so is a head that moved while a review ran: the sweep reads the status of the pull request's current head, which has none. A head the [security Stage pushed](security.md#when-the-audit-writes-a-fix), and any later head on top of it, is reviewed again too: the task stays in `factory:checking`, the review runs there beside QA and security, and a `failure` sends it back to `factory:building`.

The jobs that write the status hold `statuses: write` and run no agent. The reusable gains no permission, so a Caller that does not use the Factory grants nothing new.

## The strict header

Every Review report the publish job writes carries one line under its title ([ADR 0054](../adr/0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md)); with `factory: true` the job runs `review-threads.mjs publish --factory`, which changes only what the report says happens next:

```
<!-- agent-kit-review v=1 result=pass|fail head=<40 hex> blocking=<n> -->
```

`head` is the commit reviewed. `blocking` counts the open Blocking findings on the pull request: this result's entries rated `blocking`, and the reviewer's unresolved threads that no entry names and that this review's brief did not list (a listed thread no entry names is one the reviewer judged fixed or settled, by its re-review rules), less a thread with a Verdict (`fixed`, `addressed` or `declined`) that the reviewer left silent, since its silence means it agrees ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md) said this of `declined`; [ADR 0054](../adr/0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md) extends it to every Verdict). With `--factory`, a Blocking thread whose latest Verdict is `declined` is the exception to that silence rule: see [Held declined threads](#held-declined-threads). `result` is `fail` while `blocking` is above 0. The report states the same result in words under the header ("Changes requested" or "No blocking findings"), lists those unnamed threads under `## Still open from earlier reviews` so the count adds up, and on a factory pull request says that the merge gate decides.

## Held declined threads

With `--factory`, the publish step does not let the reviewer's silence settle a declined Blocking finding ([ADR 0057](../adr/0057-in-the-factory-a-failed-review-is-answered-in-its-pull-request-and-a-declined-blocking-finding-holds.md), which amends [ADR 0054](../adr/0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md) here). A thread is **held** when all of these are true:

- the reviewer's unresolved thread is Blocking (its severity as it stands after this result);
- its latest Verdict, read as above from the responder's marked reply, is `declined`;
- no entry of this result and no still-open line already counts it (so it is counted once);
- no person with write access has commented on the thread after that Verdict.

Each held thread counts once in the header's `blocking`, so the result is `fail` and `factory/review` reads "changes requested". The report lists each under `## Held declined threads`, counts it in the footer's `blocking` and its `Also counted` line, and its headline says the responder does not answer them again, and that each holds until a person with write access replies on it or resolves it. A held thread stops counting at the next review of a head after such a reply, or after it is resolved. `fixed`, `addressed` and a declined Nit keep the silence rule.

**Write access** is the repository's collaborator permission, read the way the Factory reads it for Decision Request answers (`GET repos/{r}/collaborators/{login}/permission`: `admin` and `write` count; a 404 is not a writer). Only comments after the latest Verdict are looked at, and only those by a `User` account: a Bot's comment never counts, since its GraphQL login would be read as the User of the same name. The reviewer's own marked replies (its Verdicts and disagreements) are not comments of a person. When the reviewer's identity is itself a User (`AGENT_KIT_REVIEWER_TYPE=User`), an unmarked comment from that account is a person's, and counts if that person has write access. The publish job reads the permission of each such login with its job token. A read that fails counts that login as no writer: a flaky read can keep a thread held, never release it.

**The signal.** When the held threads are all that fails the review (`blocking` equals the number held, so no new finding, no still-open thread and no Ruling not held counts), the report carries one more line right under the header:

```text
<!-- factory:review-held v=1 count=<n> -->
```

`count` equals `blocking`. The line is absent in every other case, and without `--factory`.

The form is an engine-written marker line, not a new key of the header, for one reason: the header's pattern is strict, and an older reader of `v=1` rejects a header with a key it does not know, so the check would fail with "no valid review result". The marker's name does not contain `agent-kit-review`, so an older reader neither trips on it nor counts it as a second header, and it reads the report as before. `parseReviewHeader` (`cli/src/factory/checks/review.mjs`) adds `held: <n>` to its result only when the line is valid: exactly one, alone on its line, with `count` equal to `blocking`. Any other form leaves `held` out, so a reader asks `parsed.held > 0`. Nothing reads it yet: the sweep reads it in a later slice of #875 (#882). Contract cases: `scripts/review-publish.test.mjs` and `scripts/factory-check-review.test.mjs`.

**Severity.** Every entry of the Stage result carries `severity`, `blocking` or `nit`; the reviewer's word is all there is to judge it by, as it is for whether a finding exists at all. The publish job writes it on the thread: a hidden `<!-- agent-kit-severity=… -->` first line and a **Blocking** or **Nit** label. When a re-review gives an existing entry another severity, the job replies on the thread with the new mark, and the latest one wins. A thread posted before severity marks is a nit when its first line starts `nit:` (after the kit's own "moved here" note, any case), and blocking otherwise. Nits stay threads, as [ADR 0011](../adr/0011-every-review-finding-is-a-thread.md) says.

## Rulings in the pull request body

A pull request the Orchestrate engine's Chief of Staff built carries a trusted **Rulings block** after `Closes #<issue>` ([orchestrate.md](orchestrate.md#rulings)): each Ruling it made without a person, with the evidence it cites. The review Stage holds each Ruling against that evidence, which must be something GitHub still shows (`path:line@SHA`, a tracker permalink, a check or run link, or an earlier Ruling's id). A Ruling that cites anything else, or nothing, is a Finding above nit. With `--factory`, the publish step (`review-threads.mjs`) reads the pull request body as GitHub has it, and its `unheldRulings` counts each such Ruling once in the header's `blocking`. The report opens with "Changes requested" and the count ("1 Ruling not held"), and lists each Ruling with its reason under `## Rulings not held`, so the report and `factory/review` read one number. A Ruling not held has no thread, so the Review responder cannot clear it, and the headline says so: the Chief of Staff must make the Ruling again with evidence GitHub shows, after which the engine rebuilds the block and the next review reads it. `## Rulings not held` is the one part of the report that is not an index of threads ([ADR 0054](../adr/0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md)). The script imports nothing from the repository, so it carries a copy of `evidenceForm` and `rulingFindings` (`cli/src/factory/outbox/rulings.mjs`); `scripts/factory-outbox-rulings.test.mjs` holds the two equal over the same fixtures. A pull request with no block has none to check.

## Stage result to Stage check

`cli/src/factory/checks/review.mjs` is a pure function: the Review report and the head in, `{ context, state, description }` out. Its fixtures are `scripts/fixtures/factory/review/`.

| Input                                                                   | `factory/review`                                             |
| ----------------------------------------------------------------------- | ------------------------------------------------------------ |
| the Stage has started                                                   | `pending`, "review started"                                  |
| a valid header for this head, `pass`, `blocking=0`                      | `success`, "passed"                                          |
| a valid header, `fail`, or any `blocking` above 0 (even under `pass`)   | `failure`, "changes requested: <n> open findings…"           |
| no report, no header, two headers, an unknown version, a malformed line | `error`, "no valid review result"                            |
| a valid header for another commit                                       | `error`, "review result is for another commit"               |
| the reusable's `refused` output is a value of the closed list           | `error`, "needs secret <name>" or "harness <name> not wired" |

`cli/src/factory/checks/stage-check.mjs` is the shared, plain part QA and security reuse: the three contexts, the four states, a writer (`POST repos/{r}/statuses/{sha}`) that refuses anything but a valid check, and the reader the sweep uses.

## What the sweep does now

| The issue                                                                                                                             | The sweep                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory:reviewing`, a head with no review Claim, a `pending` check, or no check                                                      | Starts the review (a review Claim, then `start-stage`), or waits while its Claim is live.                                                                                                                                                                                                                                                                                                                                                                           |
| the engine's `factory/review` is `success` on the pull request's head                                                                 | Moves to `factory:checking`, then releases the review Claim `done`.                                                                                                                                                                                                                                                                                                                                                                                                 |
| the engine's `factory/review` is `failure`                                                                                            | Releases the Claim `failed`, writes a `review-respond` Claim, moves to `factory:review-responding` and starts `factory-review-respond`: [the review-respond Stage](review-respond.md). On an engine without that Stage, or a task whose Caller was found missing, it comments, writes a build Claim and moves to `factory:building`. A round that cannot run falls back to the same rebuild ([when a round cannot run](review-respond.md#when-a-round-cannot-run)). |
| the same, with the Attempts used up (`max_attempts`)                                                                                  | Comments, then moves to `factory:needs-decision`.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `factory:reviewing` whose Claim expired, or an `error` check                                                                          | Cancels the run, releases the Claim `expired` (or `error`, free the first time in a row) and starts another review, up to `max_attempts`, then a Decision Request and `factory:needs-decision`.                                                                                                                                                                                                                                                                     |
| `factory:reviewing`, the engine's `error` check is a refusal (`needs secret ...`, `harness ... not wired`), newer than the live Claim | Posts one comment naming the refusal and the fix, adds `factory:paused`, releases the Claim `paused`: no Attempt, no retry ([a Stage refused before it starts](pause.md#a-stage-refused-before-it-starts)).                                                                                                                                                                                                                                                         |
| `factory:reviewing` with no open pull request on the newest build Attempt's branch                                                    | Left alone, with a notice.                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**The creator check.** The sweep reads a Stage check only when its creator is the engine's identity (`github-actions[bot]` on the Workflow engine). A status of the same context from anyone else is ignored, as if it were not there. The tracker reads every status of the head, newest first, so a status someone else writes after the engine's does not hide it. On this engine the creator alone cannot tell the trusted step from another workflow of the Consumer's own that holds `statuses: write` ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md), Consequences).

**Attempts.** A failed review is one failed Attempt of the task, counted with the failed builds and the [Response rounds](review-respond.md#attempts) against `max_attempts`. Each build Attempt has its own branch, so the next one takes the number after the highest build Claim, never a branch already taken.

## Known limits of this slice

- Its limits (`limits.review`) come from the `target` job as `factory_flags`, a fired one is one failed Attempt, and its release comment carries the proxy's tokens: [limits](limits.md).
- The review runs on the Launcher, as every review does (`claude-code`'s Support Level for review is `verified`, and `codex`'s is `tried`), and the workflow refuses a harness not wired for review before the agent starts. The Caller's harness defaults to `claude-code`, like plan and build; set `AGENT_KIT_REVIEW_HARNESS` (or `AGENT_KIT_HARNESS`) to `codex`, `gemini` or `antigravity` to change it ([which harness runs each Stage](../harnesses.md#which-harness-runs-each-stage)); `cursor` is refused, the model proxy cannot front it.
- An `error` check newer than the live review Claim retries once at no cost, and a second in a row counts ([Attempts](attempts.md)); that is the rule for a review that left no valid report. A review the reusable refused before the Launcher started (the credential of the harness not passed, a harness with no Launcher path) is not retried: its `error` check carries the refusal, and the task is paused instead. One older than the Claim is a leftover of an earlier run and is waited past.
- The findings reach a Response round as the open review threads on the same pull request, whose branch the round pushes to ([the review-respond Stage](review-respond.md)). They reach a next build Attempt only when the round cannot run (an engine without the Stage, or one of [the four cases](review-respond.md#when-a-round-cannot-run)), as the open threads on the old pull request, which stays open while the rebuild runs; once the new Attempt's pull request is verified the sweep closes the old one and keeps its branch ([build](build.md#a-rebuild-closes-the-pull-requests-it-replaced)). That brief carries the engine's note about them, not the thread text ([Attempts](attempts.md)).
- A head that comes back to `reviewing` with an old `failure` on it would be failed again at once. It cannot happen in the normal flow: each build Attempt pushes its own branch and opens its own pull request, and a round's head is a new commit, so each has no Stage check.
- The status description is not a place for findings, and carries none: they are the threads.
- `blocking` is read when the report is posted. A thread resolved after that changes nothing until the next head; [the merge gate](merge-gate.md) reads the status, never the threads.
- The `factory-review` Caller has not run on GitHub: the Callers' contract suite and the bundle test hold its shape, and a real task reaching `checking` is checked live once the integration branch merges.

## Where it lives

| Part                             | File                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| The Stage check, from the report | `cli/src/factory/checks/review.mjs`                                                  |
| The shared writer and reader     | `cli/src/factory/checks/stage-check.mjs`                                             |
| The trusted steps                | `cli/src/factory/review/command.mjs`, bundled into `.github/agent-factory/sweep.mjs` |
| The sweep's moves                | `cli/src/factory/sweep/sweep-core.mjs`                                               |
| The report's header              | `.github/agent-runtime/review-threads.mjs` (`publish --factory`)                     |
| The Callers                      | `examples/factory/factory-review.yml`, `.github/workflows/factory-review.yml`        |
| The reusable's Factory path      | `.github/workflows/agent-review-reusable.yml` (`factory`)                            |

After you change a module, rebuild the bundle (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
