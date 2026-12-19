# The Factory's QA Stage

The QA Stage checks QA's verdict on the head of a task's pull request, and its result becomes the `factory/qa` commit status, the second **Stage check**. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0033](../adr/0033-qa-report-summary-is-the-post-with-a-strict-header.md), [0048](../adr/0048-the-qa-stage-posts-the-report-as-the-engine-and-holds-what-it-did-not-run.md), [0034](../adr/0034-stages-never-move-a-factory-label.md) and [0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md). The review Stage, whose pattern this follows, is in [review.md](review.md); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

## What is built, and what is not

**QA declares; it does not run.** The `factory-qa` Caller calls a QA reusable workflow, `factory-qa-reusable.yml`, between `start` and `check`. It runs no agent and no Launcher: one trusted job decides, and a trusted step posts the QA Report as the engine ([ADR 0048](../adr/0048-the-qa-stage-posts-the-report-as-the-engine-and-holds-what-it-did-not-run.md)). So every head the Stage checks gets a report, `check` reads it, and a task can pass `checking`. What is **not** built is QA that runs: the headless `qa-plan` and `manual-qa` on a QA Stack are later slices ([the seam](#the-seam-for-a-later-qa-that-runs)). Today `qa-plan` and `manual-qa` are skills a person (or an orchestrate Delegation) runs in an agent session; their report is the person's.

What is built: the check, the trusted steps, the QA reusable and the Caller.

## How a head is checked

1. The Caller has four jobs, and no agent runs in any of them:
   - **`target`** finds the open pull request of the task's newest build Attempt (`factory/<issue>/attempt-<n>`, from this repository) and its head.
   - **`start`** writes `factory/qa` as `pending` on that head.
   - **`qa`** is the reusable ([below](#how-qa-is-declared)): it posts the QA Report as the engine.
   - **`check`** runs whatever came before it. It reads the newest comment on the pull request whose first line is `<!-- qa-report -->` and whose author is the engine's identity, and writes the Stage check from its strict header. It matches no run link: the QA Report carries none.
2. Every new head starts with no Stage check, because a status belongs to one commit. A fix push is checked again.

The jobs that write the status hold `statuses: write` and run no agent; the `qa` job holds `issues: read` and `pull-requests: write` (the plan comment, the report comment) and no `statuses`.

## The strict header

The QA Report comment is the one `manual-qa` posts, and the one the QA reusable posts ([ADR 0033](../adr/0033-qa-report-summary-is-the-post-with-a-strict-header.md)). After the marker line, its header is one of two fixed forms:

```
QA Report: result=passed|failed; commit=<full sha>; left-for-person=<n>; deferred=<n>
QA Report: no manual QA needed; commit=<full sha>
```

The header must be the first non-blank line after the marker and the only line of the comment that starts `QA Report:`. Each `<n>` is `0` or one to six digits with no leading zero; a count of seven digits or more makes the header unreadable to both readers. `cli/src/factory/checks/qa.mjs` reads the same two forms as `report.mjs` in the `manual-qa` skill, and a test holds the two readers to each other, so the bundle needs no skill. It does not read the skill's optional `**Stale:**` line: a report `qa-plan` marked stale after a plan revision is `error` here, the safe side.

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

Because each engine trusts only comments written by its own identity, trust fails closed across engines: a task planned by the Workflow engine whose QA runs on the Orchestrate engine (or the reverse) finds no valid plan comment and gets a held report, and a QA Report posted by one engine is invisible to the other's `qa-check`.

## How QA is declared

The reusable's one job checks out the default branch and runs `node .github/agent-factory/sweep.mjs qa-declare --issue <n> --pr <n> --sha <head>`. The step reads three things and decides:

1. **The plan.** The `qa` sentence of the latest valid plan comment: the highest `plan=<n>` among the comments the engine's identity wrote, whose header passes the plan check. A plan comment of anyone else is no plan. No valid plan means "held".
2. **The diff.** Every path of the pull request's final diff, a rename counting both names. The pull request's head must still be the `--sha` the Stage was started for, and a diff GitHub cut short is never judged: either way no report is posted, so `check` writes `error`.
3. **The path rule.** `qa.app_paths` in the factory config, a list of path globs, read from the default branch only (a Guarded path). A missing config file, an unreadable one, bad JSON or a missing or malformed `qa.app_paths` means "an app path was touched": it fails closed. An empty list is the maintainers' word that no path is an app path. The example config and `init`'s blueprint start with `["**"]`, so every task is held until the maintainers narrow it. Agent-kit's own rule is in [its rollout](rollout-agent-kit.md#agent-kits-qa-path-rule).

| The plan's `qa`             | An app path in the diff     | The report                                                                                                                |
| --------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `none` (or `none: why`)     | none, under a rule          | `QA Report: no manual QA needed; commit=<head>`                                                                           |
| `none`                      | one, or the rule is missing | held: `result=passed; commit=<head>; left-for-person=1; deferred=0`, one `[local]` item: the sentence and why it was held |
| a sentence that asks for QA | any                         | held, the item is the sentence                                                                                            |
| no valid plan comment       | any                         | held, the item says there was no plan to read                                                                             |

A **held report** is how QA asks for a person: its header says `passed` because no QA failed, with one item under `### Left for a person`, tagged with the Place `local` and written `Review, for a person: <the plan's qa sentence>`. `check` reads it as `success`, `passed; held 1`, so the task reaches `ready-to-merge` and [the merge gate](merge-gate.md) holds it for a human merge. The step never posts `failed`, and never `passed` with nothing left for a person, for QA it did not run. "No manual QA needed" is the engine's decision under the maintainers' rule, never an agent's word alone.

The step edits the engine's own report for this head in place when the text changed, and posts a new comment for a new head; it never edits anyone else's comment. A run that cannot decide (a head that moved, a diff cut short) turns the engine's earlier "no manual QA needed" for that head into a held report, so a stale one is never left standing. The plan's sentence is cut to one line, and cannot add a header, a marker, a second item or a mention.

### The seam for a later QA that runs

The code is four layers, and only the first two change when QA is run by something: `readQaInputs` (in `command.mjs`) gathers (plan sentence, changed paths, rule) and `decideQa` in `cli/src/factory/qa/decide.mjs` turns them into a **verdict** (`none-needed`, or `held` with its text); `renderQaReport` in `report.mjs` is the one writer of the header; `postQaReport` in `command.mjs` posts it. A later headless `qa-plan` (option B) or `manual-qa` on a QA Stack (option C) replaces the decision and returns a richer verdict. The report's header forms, the post, the reusable's inputs and the Caller stay as they are. A test holds the renderer's header to both readers of it, `checks/qa.mjs` and the `manual-qa` skill's `report.mjs`.

## What the sweep does

The sweep reads the `factory/qa` check as it reads the others: the `checking` to `ready-to-merge` move waits on it and on [the security check](security.md), and [the merge gate](merge-gate.md) reads both for the exact head ([the Dispatcher](dispatcher.md)). The sweep starts QA from `checking`, with a Claim of its own, as it starts the review and security Stages (below).

## How the sweep starts QA

In `factory:checking`, for the pull request of the task's newest build Attempt, the sweep writes a `qa` Claim and starts `factory-qa` (`workflow_dispatch` with `issue`, `attempt` and `claim`) unless a live Claim for QA already stands or the engine's `factory/qa` on the current head has answered (`success` or `failure`). A new head, which has no check, starts QA again. The Claim follows the same rules as the review Stage's ([attempts](attempts.md)):

- It stands after the read-back only if it is the oldest live Claim of that Stage: the security Claim made in the same sweep does not compete with it, and both Stages start.
- It lasts `limits.qa.minutes` plus the grace; an expired Claim is cancelled by its nonce and released `expired`, and QA starts again.
- An `error` check newer than the live Claim — or, on the Orchestrate engine, `qa()` releasing the live Claim `error` at once when `stage-limits --stage qa` refuses (with no `factory/qa` check written) — leaves the Claim `error` and starts QA again: free the first time in a row, one failed Attempt for each `error` after it.
- QA that has run `max_attempts` times without a result sends the task to `factory:needs-decision` with a Decision Request.
- A `failure` is not an Attempt of the QA Stage: it keeps the move back to `factory:building`, as before.

The task holds one slot for both Stages, the Daily cap admits security's cap (QA counts 0 while it runs no agent), and `factory:paused` cancels the Claims. A head's QA ends `error` when the declaration step could not post a report (a diff GitHub cut short, a head that moved, a failed write) or, on the Orchestrate engine, when `stage-limits --stage qa` refuses and `qa()` releases the live Claim `error` at once without writing a check; both count as above (first free, each later `error` one Attempt).

## Revision evidence

A pull request's **Evidence** section can carry evidence the kit recorded itself, beside the agent's own Before and After text ([ADR 0063](../adr/0063-pull-requests-show-change-specific-risk-and-evidence.md)). The records and their rules are `cli/src/evidence/`; the shared renderer, `renderStageResult` in `cli/src/pull-request/structured.mjs`, shows them under `### Revision evidence`. Nothing in them decides a merge: what a gap holds is the merge policy's, which this does not change.

**One record, one comparison.** A record has a `kind` (`cli-output`, `web-still` or `mobile-still`), the full revision each side was taken on (`base` and `head`), a `status`, and its `storage`: where it is, who can open it (`access`) and how long it lasts (`retention`). The statuses are the Stage result's five:

| Status         | What it means                                                             | Needs                        |
| -------------- | ------------------------------------------------------------------------- | ---------------------------- |
| `verified`     | both sides were observed and compared                                     | both observations            |
| `partial`      | one side was observed                                                     | one observation and a reason |
| `pending`      | nothing has been taken yet                                                | a reason                     |
| `unavailable`  | it could not be taken, usually because a tool is missing (`missingTools`) | a reason                     |
| `inapplicable` | this kind of evidence does not apply to the change                        | a reason, no observation     |

`parseEvidenceRecord` refuses anything else, with the reason, and never throws. The comparison is by kind and is worked out when read, so it cannot disagree with the observations: CLI output differs by command, exit code and output (colour codes, CRLF and trailing blanks do not count); a still differs by the hash of its bytes. A missing tool is an answer, not a failure: `observeCli` returns `{ missingTool }`, and the record says `unavailable` and names it.

**Stills come from Manual QA.** `pairQaStills` pairs the files [`manual-qa`](../qa.md) already writes, by its own names: `s<n>.png` beside `s<n>-before.png`, and `s<n>-<session>.png` beside `s<n>-before-<session>.png`. A failure still, a Storyboard or a step still is no side of a pair.

**Storage defaults to local-only.** The Consumer's `evidence:` policy (read by the caller from the trusted base, checked by `parseEvidencePolicy`) names one of four stores:

| `storage`    | Where                                                                                          | Access and retention                                     |
| ------------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `local-only` | the working folder; the default                                                                | only this machine, until the folder is cleaned           |
| `github`     | Manual QA's approved release asset                                                             | by the repository's visibility, until someone deletes it |
| `artifact`   | a workflow artifact; needs `artifact.retention_days` (1–90)                                    | people with access to the repository, for that many days |
| `consumer`   | the Consumer's own host; needs `consumer.hosts`, `access`, and `retention_days` or `retention` | as the policy says, on a listed host only                |

Nothing leaves the machine unless Manual QA's own upload check accepted every file of the record. `decideStorage` restates none of that check's rules: it reads the verdict of `evidenceUpload` (`report.mjs evidence`), and a test runs the real check. A refused file, no verdict, an upload that is `none`, a policy store left incomplete or a location that is not an https URL (on the listed hosts, for Consumer storage) keeps the whole record local-only and says why; a comparison half stored would show one side. Manual QA never uploads a lone Before still, so a still pair's upload unit is its Storyboard, which shows Before beside After. CLI output is shown in the pull request body only when its record is stored outside the machine; otherwise the body gives the command and exit code and says the output is kept local.

An example policy, which keeps CLI output local, stores stills in a workflow artifact for 30 days and asks a docs change for nothing:

```yaml
evidence:
  storage: artifact
  artifact:
    retention_days: 30
  require:
    cli: [cli-output]
    web: [web-still]
    docs: []
```

**Requirements are configurable.** `evidence.require` maps a change type (`cli`, `web`, `mobile`, `docs`, `other`) to the kinds it owes; the defaults are `cli-output`, `web-still`, `mobile-still` and nothing for `docs` and `other`. `evaluateRequirements` names each kind that is unmet and why (no record, pending, partial, unavailable, inapplicable, or outdated). Only a verified record on the current head meets one. The body lists them under "Required and not yet met".

**A push makes evidence outdated.** Each record names the head it was taken on. When the pull request's head is another, the renderer marks it `outdated` with both heads. After a review fix, `refreshEvidence` retakes each outdated record on the new head through the caller's `recapture`: a retaken record leaves its old storage (the new file has not been uploaded), and one that cannot be retaken keeps its old head, so it stays outdated, with its Before (which is still valid) and the reason, and leaves its storage too; a later retake makes it `verified` again. Refreshing the same head twice changes nothing.

**Where a pull request gets them.** `agent-kit pr open --result-file` takes records from `--evidence-file`, and the Factory's build route passes the pushed head, with no records of its own yet ([the body](build.md#evidence-and-risk-in-the-body)). They live in the body's managed block and its state line, so every refresh reads them back, marks each outdated for the new head and names what is owed. `qa-declare` and `qa-check` refresh the text once QA has a result ([refreshing](build.md#refreshing-the-text)), and [the merge gate](merge-gate.md#what-the-pull-request-says) holds a pull request whose required evidence is not verified on its head. The agent's own `evidence` text in the Stage result is unchanged, and still "as the agent reports it".

## Known limits of this slice

- No QA runs in the Factory: the Stage declares it ([above](#how-qa-is-declared)), on both the Workflow engine (`factory-qa-reusable.yml`) and the Orchestrate engine (which runs `qa-declare` in-process, with no Launcher), and a person clears every held report. The Caller and the reusable have not run on GitHub: the contract suites and the bundle test hold their shape ([the engine](engine.md)).
- The Launcher run, with its limits and token total, lands with a later QA that runs an agent. Until then both engines read and check `limits.qa` (`stage-limits --stage qa`, no harness), run no agent, and write the Claim's release comment with `tokens=0` and the check's outcome; the Orchestrate engine also releases the Claim `error` at once when `stage-limits` refuses ([limits](limits.md#qa-in-shape-only)).
- An `error` check stays on the head until the next run writes `pending`.
- The status description is not a place for findings; the QA Report comment is.

## Where it lives

| Part                               | File                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Stage check, from the report   | `cli/src/factory/checks/qa.mjs`                                                                                                                                                 |
| The shared writer and reader       | `cli/src/factory/checks/stage-check.mjs`                                                                                                                                        |
| The trusted steps                  | `cli/src/factory/qa/command.mjs`, bundled into `.github/agent-factory/sweep.mjs`                                                                                                |
| The decision, the report, the rule | `cli/src/factory/qa/decide.mjs`, `cli/src/factory/qa/report.mjs`                                                                                                                |
| The QA reusable                    | `.github/workflows/factory-qa-reusable.yml`                                                                                                                                     |
| The Callers                        | `examples/factory/factory-qa.yml`, `.github/workflows/factory-qa.yml`                                                                                                           |
| Revision evidence                  | `cli/src/evidence/` (records, comparison, collection, storage, policy, freshness, rendering); fixtures `scripts/fixtures/evidence/`; tests `scripts/evidence-*.test.mjs`        |
| Tests                              | `scripts/factory-check-qa.static.test.mjs`, `scripts/factory-qa-command.test.mjs`, `scripts/factory-qa-declare.static.test.mjs`, `scripts/factory-qa-workflow-contract.test.py` |

After you change a module, rebuild the bundle (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
