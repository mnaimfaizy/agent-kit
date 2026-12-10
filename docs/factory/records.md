# Run Records from Workflow engine Stages

Every Factory Stage run on the Workflow engine leaves one `run-record/2` in the Sink. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500) (Run Records) and [ADR 0036](../adr/0036-a-stages-run-record-counts-only-what-the-kit-runs.md): a Stage record's numbers come only from what the kit runs, never from the transcript, and it has no cost field. It builds on the Run Records, Sinks and dashboard of the orchestrate skill (`/orchestrate --dashboard`); a `run-record/1` record, its upload and its page are unchanged.

## The record

```json
{
  "schema": "run-record/2",
  "run": {
    "id": "gha-9001-1",
    "repo": "github.com/acme/widgets",
    "kind": "stage",
    "engine": "workflow",
    "stage": "review",
    "task": 517,
    "head_sha": "0123456789abcdef0123456789abcdef01234567",
    "attempt": 2,
    "parent_run_id": null,
    "stage_check": "success",
    "recorded_at": "2026-12-03T10:00:00Z",
    "exit": "completed",
    "tokens": 1500
  }
}
```

| Field                                                          | Comes from                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `repo`                                                   | the Actions run: `gha-<run_id>-<run_attempt>` and the repository                                                                                                                                                                                                          |
| `stage`, `task`, `attempt`                                     | the Caller's inputs (`task` is the issue number)                                                                                                                                                                                                                          |
| `head_sha`                                                     | the trusted `target` job's head (review, QA, security, resolve: the head it set out to resolve); the commit the run started on (plan); none for a build, whose reusable exposes no head                                                                                   |
| `stage_check`                                                  | the newest `factory/<stage>` commit status on the head that the engine's own identity (`github-actions[bot]`) wrote; none for plan, build and resolve, which have no Stage check ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md)) |
| `exit`                                                         | the Launcher's exit code and usage: `completed`, `turn-cap`, `wall-clock`, `token-cap`, `crashed`, or `no-result` when the Launcher never ran. QA has no agent: its exit comes from its check                                                                             |
| `tokens`                                                       | the model proxy's count from the Launcher's usage file (`agent-kit stage --usage`). Absent, not zero, when there is none                                                                                                                                                  |
| `parent_run_id`                                                | the run that started this one. The Dispatcher passes no run id in its dispatch inputs, so it is `null` until it does; on the Orchestrate engine, a Delegation's record names its build run                                                                                |
| `raw_upload` (optional)                                        | the Orchestrate engine only: whether `--upload-raw` was given at engine start                                                                                                                                                                                             |
| `model_requests`, `denials`, `duration_seconds` (all optional) | the Launcher's and Guards' own counts. The schema takes them; no Launcher writes them yet, so they are absent                                                                                                                                                             |

The safe-field check (`checkRecord` in `skills/orchestrate/records.mjs`) takes exactly these fields and refuses any other: a cost, a tool-call count, a transcript or any text. A `run-record/2` record is checked against the Stage schema; every other record against `run-record/1`, as before.

## The `conflict` Run Event

A **Run Event** is one timestamped, structured entry for one step of a run, written as it happens by whoever did it ([glossary](../../GLOSSARY.md)). The sweep writes one kind: `conflict`, when it posts the [conflict note](dispatcher.md#a-conflicted-pull-request-head) for a pull request head. Both engines write it, to the sweep's output, as `run-event:` followed by the event:

```text
run-event: {"at":"2026-12-10T10:00:00Z","kind":"conflict","actor":"factory","task":7,"pr":9,"head":"<40-hex sha>","base":"<40-hex sha>"}
```

| Field   | Holds                                                |
| ------- | ---------------------------------------------------- |
| `at`    | when the note was posted, ISO 8601 UTC               |
| `kind`  | `conflict`                                           |
| `actor` | `factory`                                            |
| `task`  | the issue number                                     |
| `pr`    | the pull request number                              |
| `head`  | the pull request head that conflicts                 |
| `base`  | the base branch's tip when the conflict was detected |

It holds only these, never text from the tracker, and `checkRunEvent` (`cli/src/factory/records/event.mjs`) refuses anything else. A note that could not be posted writes no event. It is not sent to the Sink and is no part of a Run Record: it lasts as long as the Actions log or the engine's output. The record that lasts is the note on the issue, which [`factory report`](report.md#conflicts) counts ([ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)).

## The record job

Each Stage Caller (`factory-{plan,build,review,qa,security,resolve}.yml`, and its copy in `examples/factory/`) ends with a `record` job:

- **Its own job.** `if: always()` (with the Kill switch), so a failed or cancelled Stage still leaves a record. It calls no reusable, so no agent shares it; it checks no code out and uploads no artifact, so it runs no pull request code. It runs after the Stage and its Stage check.
- **One permission.** `statuses: read`, to read the head's Stage check. Every expression in it is one of the Launcher's outputs, the head the `target` job found, the Caller's inputs, `github.token`, or the two Sink settings: nothing a pull request's author can shape.
- **The secret is its alone.** `AGENT_KIT_RECORDS_TOKEN` (a fine-grained PAT with Contents write on the private sink repository) is read by the last step of this job only. The step before it, which installs the pinned CLI with `--ignore-scripts` (the pin the Launcher uses), has no secret. `AGENT_KIT_RECORDS_SINK` (a variable) is the sink repository, `owner/name`.
- **No record is said, not hidden.** With no secret or no sink the job summary says `no Run Record was kept`, naming which; so does a refused input, a sink that is not private, different bytes at the path, or a failed write. The job never fails the run. You do not have to wait for a run to find out: [`factory setup` and the live-run wizard offer both settings](setup.md#run-records-optional), and [`agent-kit doctor`](doctor.md#reports-never-failures) reports whether the Sink is set, private and complete.
- **No transcript.** Nothing in the job reads one, and no Caller uploads an artifact. A security transcript goes only where the audit sends it today; the record code has no raw-folder Sink.

Every secret and variable the Factory reads, with what sets or checks each, is in [one table](setup.md#secrets-and-variables).

The record is written create-only at `records/github.com/<owner>/<repo>/github-actions/gha-<run_id>-<run_attempt>.json`. The sink repository must be private: there is no override. Identical bytes already there count as written; different bytes stop the write.

## On the Orchestrate engine

The Orchestrate engine writes the same record itself at every Stage run's teardown ([engine.md](engine.md#run-folders-and-run-records)). It differs in these values only: `engine` is `orchestrate`; `id` is `orc-<Claim nonce>`; the Sink path is `records/github.com/<owner>/<repo>/<PAT's login>/<id>.json`; and **`raw_upload`** (an optional boolean, absent on the Workflow engine, which never uploads raw) says whether `--upload-raw` was given at engine start. A build run's Delegations each have a record with `stage: build` and `parent_run_id` the build run's id; `parent_run_id` is non-null for them alone. The Sink credential is held in memory only and goes only in an Authorization header. `scripts/factory-record-engine.test.mjs` holds the two engines' records for one Stage to the same fields and meaning.

## The dashboard

`/orchestrate --dashboard` reads both schema versions from the Sink. A repository's page gets a **Stage runs** panel: one table per task, grouped by `(repo, task)`, with each run's stage, attempt, exit, Stage check, tokens and head. It has no metric tiles, and Stage runs are in none of the v1 tiles, charts, people or spec pages. A repository that holds only Stage runs shows only that panel.

## Known limits of this slice

- **Needs a release and a pin bump.** The job runs `src/factory/records/main.mjs` from the published CLI the Callers pin, which has no such file until a release carries it. Until then the job's last step prints `no Run Record was kept` and the run is unharmed. The release and the bump are the Chief of Staff's, as for `--usage` ([limits](limits.md)).
- **The Workflow engine's record job has no S3 Sink.** It writes to a private GitHub repository with a PAT. The Orchestrate engine can also upload run folders to an S3 raw-folder Sink with `--upload-raw` ([the engine](engine.md#run-folders-and-run-records)).
- **Absent counts.** The Launcher's usage file holds `tokens` and `stopped` only. Per-model tokens, `model_requests`, `denials` and the duration need a Launcher change.
- **`parent_run_id` is `null`**, and a build record has no `head_sha`, for the reasons in the table.

## Where it lives

| Part                                           | File                                                                                                                                                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The record, its path and its check, pure       | `cli/src/factory/records/record.mjs`                                                                                                                                                                                         |
| The `conflict` Run Event and its check, pure   | `cli/src/factory/records/event.mjs`                                                                                                                                                                                          |
| The create-only Sink write                     | `cli/src/factory/records/sink.mjs`                                                                                                                                                                                           |
| The job's command and summary                  | `cli/src/factory/records/main.mjs`                                                                                                                                                                                           |
| The safe-field check and `run-record/2` schema | `skills/orchestrate/records.mjs`                                                                                                                                                                                             |
| The Stage runs panel                           | `skills/orchestrate/pages/dashboard.mjs`                                                                                                                                                                                     |
| Tests                                          | `scripts/factory-record.test.mjs`, `scripts/factory-record-event.test.mjs`, `scripts/factory-record-workflow-contract.test.py`, `tests/skills/orchestrate/records.test.mjs`, fixtures in `scripts/fixtures/factory/records/` |
