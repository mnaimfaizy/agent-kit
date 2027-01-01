# `agent-kit factory dashboard`

The **Factory dashboard** is a read-only page on your own machine that shows what one repository's Factory is doing. It reads the tracker with a read-only token, serves a page on `127.0.0.1` and pushes each change to it. It posts nothing and the page has no control that writes. The design is [spec #705](https://github.com/mnaimfaizy/agent-kit/issues/705); the research is [the live Factory dashboard note](../research/live-factory-dashboard.md). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

```bash
agent-kit factory dashboard [--repo owner/name] [--port n] [--interval 2m] [--once] [--recovery-records <path>] [--recovery-identity <login>]
```

<!-- generated:factory-dashboard-options -->

| Option                | Does                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `--repo`              | The repository (default `GITHUB_REPOSITORY`, else `gh`'s choice for the current directory).                                           |
| `--port`              | The port on `127.0.0.1` (default `7705`; `0` picks a free one).                                                                       |
| `--interval`          | How often the tracker is read: `90s`, `2m` (default `2m`, at least `10s`).                                                            |
| `--once`              | Read once, write one self-contained `factory-dashboard.html` in the current directory (owner-only) and exit `0`.                      |
| `--recovery-records`  | A file or folder of stored CI recovery records, read again on every poll (see [CI recovery](report.md#supplying-the-stored-records)). |
| `--recovery-identity` | The login whose CI recovery notes and decision lines count like the engine's.                                                         |

<!-- /generated:factory-dashboard-options -->

`--recovery-records <path>` and `--recovery-identity <login>` supply stored CI recovery records, as for [`factory report`](report.md); see [CI recovery](#ci-recovery).

Exit codes: `0` stopped with Ctrl-C (or the file written), `1` the read failed with `--once` or the port could not be bound (taken, or not allowed; `--port 0` picks a free one), `2` usage error. It works for both engines: the Workflow engine's Claims are written by `github-actions[bot]`, the Orchestrate engine's by the login of its token (`AGENT_KIT_FACTORY_IDENTITY`, else your own `gh` login).

## The token

The dashboard reads with `AGENT_KIT_DASHBOARD_TOKEN`, a fine-grained token that can only read, and falls back to your own `gh` login. It **never uses the engine's token**: `GH_TOKEN` and `GITHUB_TOKEN` are blanked for every `gh` call it makes, so a token exported for `factory run` is not used by accident. The token goes to `gh` through its environment only. It is never in a page, an event, a log line or an error message, and the server accepts none from the page.

Give the token these read permissions:

| Permission      | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Issues          | The Factory's tasks, their labels and Claim comments, and the control issue.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Pull requests   | A task's pull request, so its pending Stage checks can be found; the report also reads each pull request's statuses and comments.                                                                                                                                                                                                                                                                                                                                              |
| Commit statuses | The `factory/qa` and `factory/security` checks on a pull request's head.                                                                                                                                                                                                                                                                                                                                                                                                       |
| Contents        | The factory config on the default branch (the Stages' `minutes`).                                                                                                                                                                                                                                                                                                                                                                                                              |
| Variables       | The Kill switch, `AGENT_KIT_FACTORY_ENABLED`, and the owner's `AGENT_KIT_FACTORY_DAILY_TOKENS`.                                                                                                                                                                                                                                                                                                                                                                                |
| Actions (read)  | The Workflow engine's run links and statuses only; without it they show "unknown".                                                                                                                                                                                                                                                                                                                                                                                             |
| Metadata (read) | The report's collaborator-permission read (`GET /repos/{owner}/{repo}/collaborators/{username}/permission`), which decides whose label moves count. GitHub lists Metadata (read) as the permission this endpoint needs on a fine-grained token ([REST docs: Get repository permissions for a user](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user)); GitHub grants it to every fine-grained token, so nothing needs adding. |

**On the Orchestrate engine, set `AGENT_KIT_FACTORY_IDENTITY`** to the login of the engine's token (the login `factory run` names in its first line). Without it the dashboard assumes the login it reads with, which is not the engine's when you use a separate dashboard token, and then no Orchestrate Claim or Engine lease is shown. When the engine's login cannot be found at all, the Analytics panel leaves the Orchestrate engine out (the Workflow engine's figures still show).

## The server

It listens on `127.0.0.1` only, answers `GET` and `HEAD` only, sends no CORS header and refuses a request whose `Host` is not `127.0.0.1` or `localhost` on its own port (so a page on another origin cannot reach it by pointing a name at the loopback). The page comes from `/`, the latest state from `/state.json`, and each change is pushed over Server-Sent Events from `/events`.

The tracker is read every `--interval`, **one read at a time**: the next read starts only an interval after the last one ended. A read that fails does not stop the server. The page keeps the last good data, marks it stale and shows the error, and the next poll tries again. The default of 2 minutes keeps a day's polling within the rate limit of a token ([the research note](../research/live-factory-dashboard.md)).

The data comes from the tracker alone, never the Sink ([ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)), and is keyed by repository.

## The page

The page uses the shared dashboard theme, [`theme.css`](../design/dashboard-foundation/README.md), the same file as the Orchestrate pages. It follows the system's light or dark mode unless you pick one with the **System / Light / Dark** toggle in the header (kept in this browser). Every status is a word with a shape as well as a colour.

- **The header** names the repository and when it was read, and says what the page shows now: **Live** (with the interval), **Stale** (the last read failed; severe once the last good read is three intervals old), **Retrying** (the first read failed), or **Snapshot** for a `--once` file. **Pause** stops the page drawing pushed changes until you resume; it is kept for this tab only and changes nothing on the server.
- **The summary strip** answers the first questions before any table: what is overdue (and the oldest), what is running on each engine, whether a new Claim can start (and what waits), each engine's share of its Daily cap spent and held with the day's [Estimated cost](prices.md) beside it, and a **Price list** tile that names the date the prices were last checked.
- **At most one banner**: a stale read, or the parts of the read that are missing or use defaults.
- **Times** are relative within a day ("4m ago", "in 30m") and the short UTC form after that ("1 Dec 18:05"); the exact time is on hover. Ages are measured from the read, not from your clock.

Overdue Claims and Stage checks are listed first, oldest first.

## What's running now

The first panel. Everything in it is computed by the code the sweep itself runs, so it cannot disagree with the sweep:

- **Claims.** Each live Claim, by task and Stage: its Attempt, its engine, when it was claimed and when it expires. They come from `liveClaimsOf()`. A Claim is **overdue** when it has run longer than its Stage's `limits.<stage>.minutes` and has not been released; a security Claim started for a confidential audit has its own, longer time and is never shown as overdue: past its expiry it leaves the list. The dashboard only reports that and never releases anything.
- **Stage checks pending.** A Stage check (`qa` or `security`) still `pending` on a task in `factory:checking`; the check of a confidential audit is overdue when its Claim's expiry has passed.
- **Actions run (Workflow engine).** Each Workflow-engine Claim shows its Stage's Actions run status, found as `factory stop` and the sweep's `cancelStage()` find it: in the Stage's Caller (`factory-<stage>.yml`), the run whose title ends with exactly ` claim=<nonce>`. The Caller's latest 100 runs are read, so on a very busy Caller an old Claim's run can fall off the list. The status is a word: passed, failed, in progress, queued, cancelled. A Claim with no such run shows "no run found". The link is shown only when it points at `github.com`.
- **Engine lease (Orchestrate engine).** The host, and when the lease expires, if one stands.
- **Kill switch (Workflow engine).** Whether `AGENT_KIT_FACTORY_ENABLED` is exactly `true`. The variable is read from the repository, never from your shell.

Issue titles come from the tracker and reach the page only as text.

## Specs

The second panel lists each open [spec](split.md#entering-a-spec-that-has-sub-issues) parent, one row per spec, with how many of its sub-issues are in each state:

| Column  | Counts                                                                                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queued  | Open sub-issues in `factory:queued`.                                                                                                                                  |
| Running | Open sub-issues in a state that holds a Stage (`RUNNING_STATES` in `cli/src/factory/sweep/states.mjs`).                                                               |
| Merged  | Closed sub-issues that carry `factory:merged`.                                                                                                                        |
| Closed  | Closed sub-issues with no merge: withdrawn, or closed by a person. A spec stays open (`spec-incomplete`) when one of these carried a Factory state or is on its list. |
| Other   | Open sub-issues with no Factory state yet, or between Stages (`planned`, `ready-to-merge`) or waiting on a person (`needs-decision`).                                 |

A spec parent is an open issue marked `factory:spec` that holds no Factory state, or one in its [Spec plan](split.md#a-spec-plan) (no sub-issues yet, so every count is 0). A task that merely carries the label is no spec: the sweep leaves it running, so it is not listed. The parents come from the tracker read the other panels hold; the sub-issues are one extra read per spec, the sweep's own `readSplitParent()`, inside the same one-at-a-time poll, and the page only counts what that read says. A spec whose sub-issues cannot be read (more than 100, or a failed read) shows its counts as unknown with the reason on hover, never as zeros, and the other specs still show. With no open spec the panel says so.

## Today against the Daily cap

The third panel shows the [Daily cap](../adr/0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md) the way the sweep sees it, for the repository since 00:00 UTC, one block per engine:

- **Spent, held and the cap.** Tokens spent today, tokens the running Stages still hold, the cap and its source (`budget.daily_tokens`, or the owner's `AGENT_KIT_FACTORY_DAILY_TOKENS` variable, which wins). They are `budgetOf()`'s own output, the function the sweep calls, over the same tracker read: the dashboard decides none of them. The cap and the variable are read from the repository (the variable with the dashboard's token, never your shell's environment). The cap bar is split by the kind of token (input, cache write, cache read, output) that the day's runs spent, with what no run split in a quiet colour and what is held hatched.
- **The run ledger.** One table of the day's runs, newest first. Each finished run has its status, when it ended, the task, the Stage, the answering models, what paid for it (an API key or a subscription), its four kinds of token across all models, its total and its **Estimated cost**. Each Stage still running follows, with what it holds and "no split until it ends". A Stage you cannot see on the tracker holds nothing. The foot rows are **Spent** (each kind's total, spent, and the day's estimate), **No split** (charged at its total, or at its cap where the total is unknown), **Held** and **Free** (of the cap): the kinds and the no-split row add up to spent. A run's total is what the Daily cap charged it, never the sum of its kinds, and its split is read only from the unedited release comment of the engine (the `factory:usage` line):
  - A release with no usage line (an older Caller) shows its total and "no split".
  - An edited release counts at its Stage's full cap, shows "no total: charged at its cap", and its usage line is ignored.
  - A usage line whose kinds do not add up to the total shows "unreliable": its total stands and none of its kinds are counted.
  - A run with no total (`unknown`) shows "no total: charged at its cap"; a run that left no release comment shows "no release: charged at its cap"; a QA run shows "no agent ran".
- **The answer.** For each token-spending Stage, the panel shows whether a new Claim of it can start, or why it waits: the cap is **spent**, the Stage **does not fit** (spent + reserved + the Stage's own cap is over the cap), or the cap or the spend is **blocked** with its reason. `TOKEN_STAGES` in `cli/src/factory/limits/limits.mjs` filters `FACTORY_STAGES` with `stageSpendsTokens`. The answer and its wording are `admissionOf()`'s, the one exported, pure function the sweep's `admit()` also calls, so the page cannot word a wait differently from the sweep and decides nothing of its own. A new build is judged at the largest Task size's cap, as the sweep does for a plan it cannot read.

It never shows zeros for what it could not read. With **no cap configured** it says so. A cap that cannot be read (a wrong `budget`, an override that is not a whole number, the variable or the config unreadable) and a **spend that cannot be read** each show their reason and "no new Claim until it can be read", as the sweep does, and the spent and held numbers, and the ledger, are left out. The spend read (the day's release comments) is one extra read through the same token, inside the same one-at-a-time poll, and only when a cap can be read. The ledger adds no read: the model and the split of a run come from the usage line of the release comments that read already returns ([ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)). Only the Daily cap, in tokens, starts or stops work: the estimate is shown and never read by the sweep.

- **Estimated cost.** The last column of the ledger, worked out from the run's split, its model and the [Price list](prices.md), for runs paid by an API key. A run paid by a subscription says "not billed per token"; a run whose model is not in the Price list says "no price for this model"; a run with no split (an older release, an edited one, an unreliable one, a QA run) and every running Stage show no figure, since held tokens are a worst case and not a price. The Spent foot row and each engine's Budget tile carry the day's estimate (the sum of the runs that have one). The **Price list** tile names the date the prices were last checked, the oldest of the providers'; more than 45 days after it, the tile, the foot row and the Budget tile say "prices may be out of date".
- **Per-run caps against typical use.** Once for the section, below the engines, a table with one row per token-spending Stage, and per Task size (`s`, `m`, `l`) for builds. Each row has the Stage's **cap** (`limits.<stage>.tokens` of the factory config), its **typical use**, the **runs** behind it, typical use as a **share of the cap** and the cap as a **share of the Daily cap**. Typical use is the median total of the Stage's finished runs over the last 30 days. A Stage with **fewer than 3** such runs says "too few runs" instead of a median. A run charged at its cap for an unknown total (no total, an edited release, no release) is counted apart ("3 + 1 at cap"): it is not in the median and not in the run count, so it neither inflates the median nor disappears. A build's Task size is its plan's, as `factory report` reads it; a build with no readable plan is in no size and the panel says how many.
  - **Where the runs come from.** From the Analytics panel's one read, not from a read of their own: `readTracker()`'s closed Factory issues of the last 30 days, with their comments. A run's total is the one the report's token figure counts (the engine's unedited release comment, `stageRunsOf()` in `cli/src/factory/report/facts.mjs`), and the median is the report's own `median`. So the runs are those of tasks closed in the window: a finished run of a task still open, and today's runs, are in the ledger above and not in typical use. The read follows the Analytics cadence (the first poll, then every 5th), and a read that failed keeps the last runs, marked as possibly old. With no Analytics read (the first poll failed), the table says why it is not shown.
  - **The warning.** One warning for the section, not one per engine, when one size-m task's caps (plan, build `m`, review, security) take half the Daily cap or more. It reads `taskCapShare()` from `cli/src/factory/doctor/task-caps.mjs`, the function [`doctor`](doctor.md) warns with, but judges against the effective Daily cap (the one in force, the owner's `AGENT_KIT_FACTORY_DAILY_TOKENS` variable included; both engines read the same one) where `doctor` reads `budget.daily_tokens`. So the two can differ while the variable is set. It says what the caps hold, the share of the Daily cap, what such a task typically uses when all four Stages have a median, and suggests raising `budget.daily_tokens` or lowering the per-run caps toward typical use. This repository's own caps (8M for one size-m task) take all of an 8M Daily cap and so warn; under a 40M one they do not.

## Recent pauses, refusals and escalations

The fourth panel is a newest-first feed of what stopped or needs a person, from the tracker read the other panels already hold (no extra read, so it adds no failure of its own: if the control issue cannot be read, the existing warning shows and the feed has no Daily cap notices or gate trips). It is one exported, pure function, `feedOf()` in `cli/src/factory/sweep/feed.mjs`, which reads each marker with the parser that already reads it. Each item has a time, the task, a kind, a short reason and a link to the comment (or the task). The kinds:

<!-- generated:factory-feed-kinds -->

| Kind               | What it is                                                                                                                    | Read with                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `paused`           | A task holding `factory:paused`, with the refusal its release comment names, if any                                           | label, `parseReleaseComment` |
| `released-paused`  | A Claim released `paused`                                                                                                     | `parseClaim`                 |
| `refused`          | A release comment with a `Refused:` line                                                                                      | `parseReleaseComment`        |
| `stopped`          | A release whose outcome is `stopped:<limit>`                                                                                  | `parseReleaseComment`        |
| `decision-request` | The newest Decision Request on a task in `factory:needs-decision` (not a Wider-paths request from the build or resolve Stage) | `parseDecisionRequest`       |
| `budget-notice`    | A Daily cap notice on the control issue                                                                                       | `parseBudgetNotice`          |
| `gate-trip`        | A gate trip on the control issue, while it says `tripped`                                                                     | `parseTripComment`           |

<!-- /generated:factory-feed-kinds -->

Only comments written by an engine identity count, and a comment edited by anyone else counts for nothing; a trip a person edited to `cleared` is not listed. The time of a Claim or a release is its comment's creation time, since the read does not say when a Claim was edited. **The bound:**

<!-- generated:factory-feed-bound -->

- Age: items from the last 7 days only.
- Count: at most the newest 50.

<!-- /generated:factory-feed-bound -->

A refused Stage can show as two items, its `refused` release and the `paused` task. A task with `factory:paused` is listed whoever added the label (a label is not a marker, and this is the accepted behaviour: the panel shows that the task is paused, and the refusal only when the engine's release comment names one); one whose label time is not in the read is shown last, with an unknown time. The panel only shows the feed: it resumes nothing and answers nothing.

## Analytics

The fifth panel shows what [`factory report`](report.md) computes, for the last 30 days (the report's default window) and for each engine: the merge rate, first-pass success, lead time (median and p90), escalation rate, reverts and tokens per merged pull request, and the report's [spec counts](report.md#specs) (specs entered, Spec plans run and specs closed), as one row for all tasks and one per Risk tier (`low`, `medium`, `high`, `unplanned`). The figures are `buildReport()`'s own output over `readTracker()`'s read, passed through untouched: the dashboard sums, divides and averages nothing for this panel (the page only formats a ratio as a percentage and a number with separators). A rate with no task under it reads —, never 0%.

The report trusts one login at a time, so the panel builds the report once for the Workflow engine (`github-actions[bot]`) and once for the Orchestrate engine (its login, the same one the other panels use), from one read. A login that is not the engine's is trusted for nothing, so an engine with no Stage runs under its login shows no tokens.

**How often.** The report's reads are many (a search per state label and one for specs, with their pages, a status query per pull request, a collaborator-permission read per person who moved a label), so they run in the same one-at-a-time poll and with the dashboard's own token, on this schedule:

<!-- generated:factory-analytics-cadence -->

- Report reads: on the first poll, then on every 5th poll after it.
- At the default `--interval 2m`: every 10 minutes.

<!-- /generated:factory-analytics-cadence -->

Between those polls the panel carries the last figures and the time of the read. The multiple is fixed (there is no flag for it; `--once` reads once). A read that fails keeps the last good figures, marked stale with the error, on this panel alone; the other panels and the poll go on, and the next scheduled report read tries again.

**Cost.** Measured on 2026-12-07 against `mnaimfaizy/agent-kit` with a `gh` login, as the `remaining` of `gh api graphql -f query='{ rateLimit { cost remaining } }'` before and after one run, each run being one full read (every poll is one read). `agent-kit factory dashboard --once --repo mnaimfaizy/agent-kit` (the four panels it had then, before the Specs panel) took the remaining from 4998 to 4764, 233 points once the measuring query's own point is taken off. The same read without this panel (`readModel()` with no analytics reader) took it from 4764 to 4620, 143 points. So the report's reads cost about 90 GraphQL points, and are spent once per scheduled report read. These figures do not include the Specs panel: it adds one `readSplitParent()` GraphQL query per open spec that has sub-issues to every poll, and was not measured. The counts grow with the closed Factory issues of the window, so measure again on a busy repository.

## CI recovery

A sixth panel, present only when the tracker holds a CI repair note or you supply [stored recovery records](report.md#supplying-the-stored-records), shows the report's CI recovery rows, drawn from the open tasks only (the report also reads tasks that reached a terminal state, and the decision lines on pull requests, which the dashboard does not read, so there acceptance comes from the `proposals` record alone): active holds (late by the sweep's own `inherited_holds` escalation time, and by none when the config cannot be read), repair runs by category and outcome, recovery time, tokens measured apart from the estimated price, proposal acceptance and monitoring health. A figure that is unknown reads `unknown`, with its reason on hover; an estimate carries an `estimated` label; a rate shows its count and its denominator. The panel reads the open tasks the other panels already read and the records file, if you pass `--recovery-records <path>` (and `--recovery-identity <login>`, whose notes then count like the engine's), again on every poll. It writes nothing and starts nothing. Details: [CI recovery in the report and dashboard](report.md#ci-recovery).

## Adding a panel

The model has one key per panel under `panels`, and the page has one entry per panel in its `PANELS` list. Another panel adds a key in `cli/src/factory/dashboard/model.mjs` and an entry in `page.mjs`, and restructures nothing.

To see every state of the page, run `npm run demo:dashboards` in this repository: it renders each fixture scenario (busy, quiet, the cap reached, failed reads, and the server's stale and failed states) through the real read, model and page ([The dashboard demo](../../CONTRIBUTING.md#the-dashboard-demo)). A new panel, or a new state of one, gets a fixture there.
