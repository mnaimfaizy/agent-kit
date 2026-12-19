# The Factory's build Stage

The build Stage turns a claimed `factory:planned` task into a pull request that closes its issue and has CI running, and the Dispatcher moves a verified head to `factory:reviewing`. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0005](../adr/0005-review-responder-holds-no-write-credential.md), [0026](../adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md) and [0034](../adr/0034-stages-never-move-a-factory-label.md). The Dispatcher is in [dispatcher.md](dispatcher.md), the plan Stage in [plan.md](plan.md); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

## How a task is built

1. The Dispatcher finds a `factory:planned` task with a valid plan and a free slot, writes a Claim (`stage=build`, `attempt=<n>`), moves it to `factory:building` and starts the `factory-build` Caller with `issue`, `attempt` and `claim`.
2. The Caller wraps today's implement reusable, `agent-implement-reusable.yml`, with `factory: true`. The reusable gains steps and **no job**. Its `prepare` job refuses the run unless the App is set, `verify_commands` is empty and the Caller names the branch `factory/{{entityNumber}}/attempt-<attempt>`.
3. The `launch` job reads the latest plan comment and its Allowed paths with the Kit-owned bundle (`node .github/agent-factory/sweep.mjs build-plan`), uploads the Allowed paths as their own artifact (`agent-kit-factory-plan`) **before the agent starts**, and runs the builder in the Launcher sandbox, with no GitHub token, on a brief that lists the Allowed paths and the Factory's build rules (`.github/agent-factory/builder-prompt.md`).
4. The `publish` job downloads both artifacts and runs `build-check` first, before any token exists. It reads the builder's bundle **as git objects, never as a checkout**, and runs [the Allowed paths check](#the-allowed-paths-check) on every path every commit changes. One path outside is one failed Attempt: nothing is pushed or minted, and the check leaves a note for the Claim (`<!-- factory:build-failed claim=<nonce> -->`) that says which paths. It reads and writes no GitHub state.
5. The same job mints the App token, validates the bundle as today's implement flow does (ADR 0005's rules, no workflow file), pushes `factory/<issue>/attempt-<n>` and opens the pull request with `node .github/agent-factory/sweep.mjs build-pr`.
6. The `report` job, on `GITHUB_TOKEN`, posts the note the check left (or, for a Stage that left nothing, a failure note of its own).
7. The pull request's CI starts with no approval, because its author is the App. When it is green, the next sweep moves the task to `factory:reviewing` and releases the Claim `done`.

A non-factory implement run is unchanged: `factory` is off by default, the three new inputs (`factory`, `factory_claim`, `factory_attempt`) do nothing then, and the reusable's existing contract suites pass untouched.

## On the Orchestrate engine

The Orchestrate engine builds differently: one **Chief of Staff** per build Stage run, in a sandbox, reading a Snapshot and writing an Outbox the engine checks, with Delegations as sibling sandboxes ([orchestrate.md](orchestrate.md)). The ends are the same ones the sweep reads above: a verified head (the engine's own `pull request closes the issue, CI green, re-gate passed` check, then the release comment), a **failure note** (one failed Attempt), or a **questions** Decision Request tied to the Claim (`<!-- factory:build-questions claim=<nonce> -->`), which the sweep moves to `factory:needs-decision` and releases `question`, never an Attempt. The pull request text is `build-pr`'s, plus the engine's trusted **Rulings block** under `## Decisions`.

The engine writes the build run's `run-record/2` itself, and one for each Delegation with `parent_run_id` set to the build run's id, so the Chief of Staff's run is the parent of its Delegations; each Delegation's folder and transcript are kept under its own run id. See [engine.md](engine.md#run-folders-and-run-records).

## The Allowed paths check

`cli/src/factory/checks/allowed-paths.mjs` is a pure function: the plan's Allowed paths and the changed paths in, `{ ok, outside }` out. Its fixtures are `scripts/fixtures/factory/allowed-paths/`.

- An Allowed path is a glob, read as the plan header and the risk rules read it: `*` and `?` stay in one path segment, `**` crosses folders, matching is case-sensitive, and `*` matches a dotfile.
- One with no wildcard may be a folder, so `docs/factory` covers `docs/factory/build.md` but not `docs/factory-notes.md`.
- A changed path that is absolute, holds `..`, an empty segment, a backslash or a control character is outside whatever matches it.
- Renames are off, so a moved file lists both ends. An empty list of Allowed paths allows nothing.
- It does not read the [scope mode](../plan-implement-review.md#scope-modes): a Factory build stays restricted for sensitive paths in every mode, because it carries no grant to publication, and `publish` refuses a workflow, instruction file, skill or runtime path from it. Secrets, `.git` and what runs on checkout are outside whatever an Allowed path covers.
- It checks the plan's paths as the launch job read them, the latest plan when the build started. A diff of no file at all (an empty build) is a failed Attempt too: there is nothing to open a pull request for.

## The wider-paths ending

The implement Stage needs one commit, and a request for wider paths is the legacy `{ title, body }` result: a version 1 Stage result cannot carry one. A builder that cannot finish inside the Allowed paths therefore ends like this, as its brief says:

- one empty commit, and a result whose title starts `wider-paths:` and whose body holds exactly one fenced `agent-kit-wider-paths` block of JSON: `{ "paths": [...], "reason": "..." }` (one to 20 relative paths, no `..`, backslash or backtick);
- the check turns that into a Decision Request for the Claim (`<!-- factory:decision-request kind=wider-paths claim=<nonce> -->`) with the request as Q1 and the builder's reason as untrusted, quoted text, and the report job posts it; nothing is pushed;
- the next sweep moves the task to `factory:needs-decision` and releases the Claim `question`, with no Attempt counted.

A request that cannot be read (no block, two blocks, bad JSON, a path with `..`) is one failed Attempt, not a request. It is rendered by the shared Decision Request renderer and answered with `A<n>:` lines ([Decision Requests](decisions.md)), so a person widens the paths by answering, or by getting a new plan and setting `factory:planned` again.

## The App

The Factory's App is the optional Consumer App of [#469](https://github.com/mnaimfaizy/agent-kit/issues/469), not a second one: the same `AGENT_KIT_APP_ID` variable and `AGENT_KIT_APP_PRIVATE_KEY` secret, with Contents and Pull requests write only and Workflows off.

- **One job holds the token.** `publish` mints it with `actions/create-github-app-token`, with no `owner` and no `repositories` (so this repository alone), the two permissions, and no `workflows` permission. The step is the one right before the push. An installation token lasts one hour at most, and is revoked when the job ends.
- **Its uses are the push and the pull request.** The token is the push step's `GH_TOKEN` (the one step that names it); the same step then runs `build-pr`, which makes three calls: read the branch, list pull requests for it, then open one, or update the one already open for the branch. It writes no comment.
- **Everything else is `GITHUB_TOKEN`.** The Allowed paths note, the Decision Request and the "Stage left nothing" note are posted by the `report` job, which holds only `issues: write` and never sees the key. The check step runs with no credential at all. `scripts/factory-build-workflow-contract.test.py` holds all of this.
- **The key:** `agent-kit factory setup` stores it as the `factory-publish` environment secret (a repository secret on a private Free plan). The implement reusable's publish job declares that environment in a Factory run, and the `factory-build` Caller passes `AGENT_KIT_APP_PRIVATE_KEY` by name, since a Caller job that `uses:` a reusable cannot set an `environment`. The `factory-security` Caller's own `publish` job declares it too, and mints a token with Contents write alone to push a [security fix](security.md#when-the-audit-writes-a-fix). The first Factory run creates the environment when it does not exist, open to every branch: limit it to the default branch ([setup](setup.md), [doctor](doctor.md)).

## The pull request

`build-pr` writes the text and opens it through the Kit-owned runner ([ADR 0050](../adr/0050-pull-requests-go-through-one-kit-owned-runner.md)), which first checks the body's sections and the `--merge-base` it was given against git's. The text comes from the builder's Stage result, rendered by the same code every pull request goes through ([ADR 0063](../adr/0063-pull-requests-show-change-specific-risk-and-evidence.md)): `## Why`, `## Summary`, `## Changes`, `## Evidence` (with `### Before` and `### After`), `## Issues`, `## Decisions` when there is one, `## Test plan` and `## Merge risk`, in that order.

The Stage result has an outcome: `complete`, `partial`, `blocked` or `failed`. Only `complete` puts `Closes #<issue>` under `## Issues`, so merging the pull request closes the task's issue. Any other outcome puts `Related to #<issue>` there and lists what is outstanding, so merging it closes nothing. `build-check` reads either shape: a version 1 Stage result is checked against its schema (a result the schema refuses is one failed Attempt, and none of its text is quoted), and a result that is only a title and a body counts as complete. A `blocked` or `failed` result is one failed Attempt and pushes nothing, because there is no work to show. The builder's own words are untrusted text: capped, with mentions, issue references and closing keywords of its own made inert, `<!--` defused, and every part quoted, so none can add a section or swallow one. The kit's own lines say who opened the pull request and what agent-kit checked, apart from what the builder only claims. The `**Reversible:**` line says `no — not assessed`. A `complete` pull request is opened **ready for review**: the Factory's later Stages and the merge gate act on it, and a draft cannot be merged. A `partial` one is opened as a **draft** and stays one: when a pull request for the branch is already ready for review, `build-pr` refuses to rewrite it to say less than it is. After it opens, `build-pr` names the open pull requests of the task's earlier Attempts (`earlier=<numbers>`, from `priorAttemptBranches` in `cli/src/factory/build/attempt-branch.mjs`), which the sweep closes as superseded. The Factory names each Attempt's branch itself, so it adds to no earlier Attempt's branch; the issue keeps one open pull request through that close.

The same renderer opens the normal workflow's draft, and a local or Orchestrate pull request given `--result-file`, so a body that reads one way in one path reads that way in the rest. A body from before the Evidence section, with no such heading, is still accepted.

### Evidence and risk in the body

Given the pushed `head`, the renderer adds two **managed blocks** and one **state line** to the body. The `### Revision evidence` block, under `## Evidence`, shows the kit's own records for that head ([QA's revision evidence](qa.md#revision-evidence)): each comparison's status, revisions, storage, and what is still owed and unmet. The kit's Merge risk, the last thing under `## Merge risk`, is the Risk tier and reasons the shared runner reassessed from the diff against the base branch's rules ([risk](risk.md)), ending in the `**Reversible:**` line. The state line, one HTML comment inside the evidence block, holds the head, the outcome, the tier, the evidence kinds owed and the validated records themselves, so a later refresh and [the merge gate](merge-gate.md#what-the-pull-request-says) read the same facts.

`agent-kit pr open --result-file` takes the records from `--evidence-file`, a JSON file `{ "records": [...], "required": ["cli-output"] }`, and `factoryPullRequestText` takes the same two things (`revisionEvidence` and `requiredEvidence`). The Factory's build route passes the pushed `head` but no records yet, because nothing stores a head's records outside the body once a run ends, so a Factory pull request shows what is owed and no record until `--evidence-file` or a later refresh supplies them. A record kept local (`local-only` storage) is carried in the state line without its output, only a digest of it, so the body never publishes what the record says stays on the machine. A record the schema refuses stops the text, so a body never claims evidence it cannot show. Without records, a kind the change owes shows as "no record" and the gate holds the merge.

### Refreshing the text

After a push, a QA result or a conflict resolution the head has moved, and records taken on the old head are outdated. The kit writes the two blocks again for the new head, and only those: after a review-response push and a conflict resolution on both engines, after a CI repair push (only the Workflow engine runs that Stage), after QA's check, and on request with `agent-kit pr open --refresh-pr <number>`. The refresh reads the pull request, reassesses the tier on the diff it has now (a tier recorded is never lowered by a refresh), marks each record outdated for the new head, and writes nothing when nothing changed.

A person's words are not the kit's to replace:

- Text written **beside** a block, in any section, stays where it is. Text a person left after the Merge risk block moves above it, because the `**Reversible:**` line must end that section.
- Text written **inside** a block is replaced by the fresh block and kept whole in a `<details>` beside it, headed "Your edit to the ... block, kept by agent-kit", so a collision shows both versions.
- A `##` heading a person added becomes a bold line, because the body has one fixed list of sections.
- A body with no readable state line (not written by the kit, or its line edited) is refused, and nothing is written.

Updating a pull request the kit wrote through `pr open` follows the same rule: the new text's managed blocks replace the old, and everything else of the old text stays. `--replace-body` sends the new text whole instead. A refresh that fails (a token that cannot edit the pull request, a refused body) leaves the text for the old head, which [the merge gate](merge-gate.md#what-the-pull-request-says) holds on until someone refreshes it.

## What the sweep does now

| The issue                                                                       | The sweep                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory:planned`, a valid plan, a free slot                                    | Writes a build Claim, reads it back, moves to `factory:building`, starts `factory-build`.                                                                                                                                                                                    |
| `factory:planned` with no valid plan of the engine's                            | Left alone, with a notice.                                                                                                                                                                                                                                                   |
| `factory:planned` after `max_attempts` failed builds                            | Posts a Decision Request, then moves to `factory:needs-decision`.                                                                                                                                                                                                            |
| `factory:planned` with a live build Claim (a sweep ended after the Claim)       | Carries on with that Claim: moves to `factory:building` and starts the Stage.                                                                                                                                                                                                |
| `factory:building`, an open pull request on this Attempt's branch, CI `SUCCESS` | Moves to `factory:reviewing`, then releases the Claim `done`.                                                                                                                                                                                                                |
| the same, CI `FAILURE` or `ERROR`                                               | Posts a [`ci-failed` note](#the-note-red-ci-leaves), releases the Claim `failed`, back to `factory:planned`: one failed Attempt. With [`ci_repair` on and supported](attempts.md#handing-a-red-head-to-a-repair) the note is posted and the head goes to one repair instead. |
| the same, CI `PENDING`, or no checks yet                                        | Waits. The Claim's expiry bounds the wait.                                                                                                                                                                                                                                   |
| `factory:building` with a failure note for its Claim                            | The same as red CI.                                                                                                                                                                                                                                                          |
| `factory:building` with a wider-paths Decision Request for its Claim            | Moves to `factory:needs-decision`, releases the Claim `question`.                                                                                                                                                                                                            |
| `factory:building` whose Claim expired                                          | Releases it `expired`, back to `factory:planned`. A late pull request does not rescue the Attempt.                                                                                                                                                                           |
| `factory:building` with no Claim of this engine                                 | Left alone, with a notice.                                                                                                                                                                                                                                                   |

Failed Attempts are counted per Stage: a failed plan does not count against the build. The build Stage's Claim lasts the minutes of its Task size's row (`limits.build.<s|m|l>.minutes`, 60, 90 or 120 by default) plus the 15-minute grace, which covers the implementer and the wait for CI.

**What "verified head" means here.** The pull request is on `factory/<issue>/attempt-<n>`, is open, and the head commit's checks and statuses together (`statusCheckRollup`) are `SUCCESS`. The re-gate is not the Dispatcher's to run: on the Workflow engine CI is the check, and on the Orchestrate engine the Chief of Staff attests it and the engine re-reads GitHub ([orchestrate](orchestrate.md)). The Stage checks that follow are [review](review.md), [QA](qa.md) and [security](security.md).

## The note red CI leaves

When red CI fails a build Attempt, the sweep posts one note on the task's issue before it releases the Claim and moves the task, so the issue says why it went `building -> planned`:

```
<!-- factory:ci-failed v=1 head=<sha> -->
CI failed on pull request #<n>, so this build Attempt failed. The failed checks: `test`, `ci/external`.
Its checks: <pull request URL>/checks
```

- **Names only.** The note names the failed check runs and statuses, never what they printed: no log line, test output, annotation or check summary. A check is a status's context, or a check run's name within its check suite: a re-run replaces its earlier run, and another workflow's job of the same name is a check of its own. Each name is defused and cut, and the list is capped (`CI_FAILED_NAME_CAP` and `CI_FAILED_NAMES` in `cli/src/factory/sweep/sweep-core.mjs`). The whole note fits the brief's cut of one note (`FINDING_CAP` in `cli/src/factory/build/findings.mjs`): names are dropped from the end until it does, and the note counts them ("and N more"), so the link to the checks is never cut.
- **Where the names come from.** The main read carries only each pull request's rollup state. For the open pull request on the live build Claim's Attempt branch of a `factory:building` task, when its rollup is `FAILURE` or `ERROR`, the sweep's shell reads that head's checks by name (`readFailedChecks`, over the per-commit checks read) before the core runs. No other pull request is read.
- **Names unreadable.** If the names cannot be read (an error, no checks recorded, more than 100 checks, or none named failed), the note still posts, says the failed checks could not be read, and links the checks. The read never holds up the release or the move.
- **Once per head.** An engine `ci-failed` note for the head already on the issue means no second one.
- **The next Attempt sees it.** The build brief carries it under "Findings from earlier Attempts", with the same rules as the other notes ([Attempts](attempts.md)). A `ci-failed` marker typed by anyone but the engine is ignored.

The note costs nothing extra: red CI is one failed Attempt, as before.

## A rebuild closes the pull requests it replaced

A failed QA or security check and a red CI each start a new Attempt on its own branch and its own pull request, which also says `Closes #<issue>`. A failed review does the same only when no [Response round](review-respond.md) can answer it in its own pull request: on an engine that runs the Stage, the round pushes to the pull request's branch and no build starts. When the sweep moves the task `building -> reviewing` (`head-verified`), it also closes every other **open** pull request of the task on an earlier Attempt's branch (`factory/<issue>/attempt-<m>`, `m` lower than the newest Attempt), so one open pull request is left to close the task.

- Only a pull request that is provably the Factory's is closed: its head branch is `factory/<issue>/attempt-<m>` of this issue, its head repository is the base repository (not a fork), and it is open (not merged, not closed). Its comments must have been read. Anything else is left alone.
- Each one gets one comment, written by the engine from fixed text with no untrusted text in it: it was replaced by pull request #<new> (Attempt <n>), and its branch is kept. The comment carries the `factory:note` marker with the reason `superseded-by-<new>` ([markers](markers.md)).
- The close never blocks the move: it is planned after the move and the Claim's release, a failure is logged and does not skip them, and the next sweep retries it while the task is in `reviewing` or `checking`. A second sweep plans nothing more once the pull request is closed.
- A pull request a person reopens is not closed again for the same replacement: the engine's marker for that replacement is already on it. The branch is never deleted.
- Limits: the pull requests are the ones GitHub lists as closing the issue (`Closes #<issue>`, the first 10), so one that does not say so is not seen. The close is retried only while the task is in `building`, `reviewing` or `checking`. The pull request is closed, then commented; if the comment fails, its comments are read again: when it is there (the write landed before the error) the pull request stays closed, and otherwise (or when that read fails) it is opened again before the error is logged, so the next sweep retries both and a person's later reopen is never mistaken for a failed close. A replacement that is a fork closes nothing. Comments are read only while the task is in `reviewing`, `checking` or a verified `building`, and only for a pull request that could be closed.
- The Orchestrate engine runs the same sweep shell, so it closes the same way; nothing in this rule is specific to an engine.

## Known limits of this slice

- Its limits are the row of `limits.build` that the latest plan's Task size names, raised only by a person's `size: m|l` answer; a fired one is one failed Attempt, and its release comment carries the proxy's tokens: [limits](limits.md).
- A failed Attempt's pull request (red CI) stays open while the rebuild runs, and only the newest Attempt's pull request answers its Claim. Once that pull request is verified, the sweep closes the earlier Attempts' pull requests of the task ([a rebuild closes the pull requests it replaced](#a-rebuild-closes-the-pull-requests-it-replaced)); their branches are kept, deleting one is for a person.
- If the branch name of an Attempt is already taken (a re-run of the same Attempt), the reusable falls back to its default name; its pull request is then not matched, the Claim expires and the next Attempt runs.
- `verify_commands` are refused in a factory run: the pull request opens in the publish job, before a verify job could run, so CI is the Stage's check.
- The build reusable exposes the same trusted `refused` output as the others (a missing credential, a harness not wired: [a Stage refused before it starts](pause.md#a-stage-refused-before-it-starts)). The build Stage writes no Stage check, so the refusal travels in the engine's release comment instead ([dr16](pause.md#a-plan-or-build-stage-refused-before-it-starts)): the Caller's `release` job passes `--refused "$REFUSED"` to `stage-release`, which adds one `Refused: <value>` line to the release comment (and writes `tokens=0`: no Launcher ran). The sweep pauses a running build Stage whose live Claim has such a comment from the engine's identity: one comment, `factory:paused`, the Claim released `paused`, no Attempt. A value outside the closed list is dropped, and a release without the line keeps today's rule (one failed Attempt on expiry).
- A pull request that opens and then fails to start CI (no checks at all) waits until the Claim expires.
- The build slots and the overlap check are in [slots](slots.md), the Orchestrate engine in [engine](engine.md), Run Records in [records](records.md), and the review Stage and Stage checks in [review](review.md).
- Listed for after the integration branch merges: on Agent-kit, a real `low` issue reaching `reviewing` with CI started without approval needs the merged workflows on GitHub, so it is checked live then.

## Where it lives

| Part                                  | File                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The Allowed paths check               | `cli/src/factory/checks/allowed-paths.mjs`                                                              |
| The notes and the wider-paths request | `cli/src/factory/build/notes.mjs`                                                                       |
| The trusted steps                     | `cli/src/factory/build/command.mjs`, `pull-request.mjs`, bundled into `.github/agent-factory/sweep.mjs` |
| The builder's rules                   | `.github/agent-factory/builder-prompt.md`                                                               |
| The sweep's moves                     | `cli/src/factory/sweep/sweep-core.mjs`                                                                  |
| The Callers                           | `examples/factory/factory-build.yml`, `.github/workflows/factory-build.yml`                             |
| The reusable's Factory path           | `.github/workflows/agent-implement-reusable.yml` (`factory`, `factory_claim`, `factory_attempt`)        |

After you change a module, rebuild the bundle (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
