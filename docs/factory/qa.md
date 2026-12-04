# The Factory's QA Stage

The QA Stage checks QA's verdict on the head of a task's pull request, and its result becomes the `factory/qa` commit status, the second **Stage check**. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0033](../adr/0033-qa-report-summary-is-the-post-with-a-strict-header.md), [0034](../adr/0034-stages-never-move-a-factory-label.md) and [0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md). The review Stage, whose pattern this follows, is in [review.md](review.md); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

## What is built, and what is not

**No task passes `checking` yet.** The sweep starts this Stage, but nothing in it can pass. There is no QA reusable workflow: today QA is the `qa-plan` and `manual-qa` skills, which a person (or an orchestrate Delegation) runs in an agent session, and the QA Report is posted on the person's yes, so no Factory job runs QA or posts the report as the engine. Until that reusable exists, the `factory-qa` Caller's `check` job finds no QA Report written by the engine's identity and writes `factory/qa` as `error` ("no valid qa result") on every head. The reusable is a follow-up ticket; it will be a fourth job of the Caller, between `start` and `check`, and the check, the commands and the Caller's contract stay as they are.

What is built: the check, the trusted steps and the Caller.

## How a head is checked

1. The Caller has three jobs, and no agent runs in any of them:
   - **`target`** finds the open pull request of the task's newest build Attempt (`factory/<issue>/attempt-<n>`, from this repository) and its head.
   - **`start`** writes `factory/qa` as `pending` on that head.
   - **`check`** runs whatever came before it. It reads the newest comment on the pull request whose first line is `<!-- qa-report -->` and whose author is the engine's identity, and writes the Stage check from its strict header. It matches no run link: the QA Report carries none.
2. Every new head starts with no Stage check, because a status belongs to one commit. A fix push is checked again.

The jobs that write the status hold `statuses: write` and run no agent.

## The strict header

The QA Report comment is the one `manual-qa` posts ([ADR 0033](../adr/0033-qa-report-summary-is-the-post-with-a-strict-header.md)). After the marker line, its header is one of two fixed forms:

```
QA Report: result=passed|failed; commit=<full sha>; left-for-person=<n>; deferred=<n>
QA Report: no manual QA needed; commit=<full sha>
```

The header must be the first non-blank line after the marker and the only line of the comment that starts `QA Report:`. `cli/src/factory/checks/qa.mjs` reads the same two forms as `report.mjs` in the `manual-qa` skill, and a test holds the two readers to each other, so the bundle needs no skill. It does not read the skill's optional `**Stale:**` line: a report `qa-plan` marked stale after a plan revision is `error` here, the safe side.

## Report to Stage check

`qaStageCheck` is a pure function: the QA Report comment and the head in, `{ context, state, description }` out. Its fixtures are `scripts/fixtures/factory/qa/`.

| Input                                                                                   | `factory/qa`                               |
| --------------------------------------------------------------------------------------- | ------------------------------------------ |
| the Stage has started                                                                   | `pending`, "qa started"                    |
| `result=passed` for this head, `left-for-person=0` (any `deferred`)                     | `success`, "passed"                        |
| `result=passed` for this head, `left-for-person=<n>` above 0                            | `success`, "passed; held <n>"              |
| `no manual QA needed` for this head                                                     | `success`, "passed"                        |
| `result=failed` for this head, whatever else it says                                    | `failure`, "failed"                        |
| no comment, no marker, no header, two headers, a short sha, a malformed or loose header | `error`, "no valid qa result"              |
| a valid header for another commit                                                       | `error`, "qa result is for another commit" |

The description is exactly `passed` or `passed; held <n>` on a `success`. Items held for a person are not a failure: a `failure` would block the human merge those items ask for ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md)), so the gate reads the held count from the status alone. Deferred items (a Place that never holds) are not counted.

## The creator check

`check` reads only comments whose author is the engine's identity (`github-actions[bot]` on the Workflow engine, or `AGENT_KIT_FACTORY_IDENTITY`). Anyone can type a header, so the comment of anyone else is never read. The newest such report is the one read; a newer report for an older head reads as another commit. The status is written through the shared writer in `cli/src/factory/checks/stage-check.mjs`, which refuses anything but a valid check. As in [the review Stage](review.md#what-the-sweep-does-now), on this engine the creator alone cannot tell the trusted step from another workflow of the Consumer's own that holds `statuses: write` (ADR 0035, Consequences).

## What the sweep does

The sweep reads the `factory/qa` check as it reads the others: the `checking` to `ready-to-merge` move waits on it and on [the security check](security.md), and [the merge gate](merge-gate.md) reads both for the exact head ([the Dispatcher](dispatcher.md)). The sweep starts QA from `checking`, with a Claim of its own, as it starts the review and security Stages (below).

## How the sweep starts QA

In `factory:checking`, for the pull request of the task's newest build Attempt, the sweep writes a `qa` Claim and starts `factory-qa` (`workflow_dispatch` with `issue`, `attempt` and `claim`) unless a live Claim for QA already stands or the engine's `factory/qa` on the current head has answered (`success` or `failure`). A new head, which has no check, starts QA again. The Claim follows the same rules as the review Stage's ([attempts](attempts.md)):

- It lasts `limits.qa.minutes` plus the grace; an expired Claim is cancelled by its nonce and released `expired`, and QA starts again.
- An `error` check newer than the live Claim releases it `error` and starts QA again: free the first time in a row, one failed Attempt for each `error` after it.
- QA that has run `max_attempts` times without a result sends the task to `factory:needs-decision` with a Decision Request.
- A `failure` is not an Attempt of the QA Stage: it keeps the move back to `factory:building`, as before.

The task holds one slot for both Stages, the Daily cap admits each Stage's cap, and `factory:paused` cancels the Claims. **Until [#646](https://github.com/mnaimfaizy/agent-kit/issues/646) lands, QA always ends `error`** (no QA Report), so its Attempts run out and the task goes to `factory:needs-decision`.

## Known limits of this slice

- No QA runs in the Factory yet (above). The Caller has not run on GitHub: the contract suite and the bundle test hold its shape.
- The Launcher run, with its limits and token total, lands with the QA reusable ticket. Until then the Caller reads and checks `limits.qa`, runs no agent, and writes the Claim's release comment with `tokens=0` and the check's outcome ([limits](limits.md#qa-in-shape-only)).
- An `error` check stays on the head until the next run writes `pending`.
- The status description is not a place for findings; the QA Report comment is.

## Where it lives

| Part                             | File                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| The Stage check, from the report | `cli/src/factory/checks/qa.mjs`                                                                                            |
| The shared writer and reader     | `cli/src/factory/checks/stage-check.mjs`                                                                                   |
| The trusted steps                | `cli/src/factory/qa/command.mjs`, bundled into `.github/agent-factory/sweep.mjs`                                           |
| The Callers                      | `examples/factory/factory-qa.yml`, `.github/workflows/factory-qa.yml`                                                      |
| Tests                            | `scripts/factory-check-qa.test.mjs`, `scripts/factory-qa-command.test.mjs`, `scripts/factory-qa-workflow-contract.test.py` |

After you change a module, rebuild the bundle (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
