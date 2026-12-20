# `agent-kit factory report`

A maintainer judges the Factory from the tracker with their own `gh` login ([ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)). `factory report` reads the tracker and prints how the Factory is doing, which Rollout phase the config matches and whether the next bar is met. It **reads and never posts**: nothing goes to the control issue, a pull request or any other issue, and every `gh` call is a `GET` or a GraphQL query (a test fails on any `-X`, `--method`, `--input` or mutation). The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500) (Metrics, Rollout phases). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

```bash
agent-kit factory report [--repo owner/name] [--since 30d] [--json] [--gate]
                         [--recovery-records path] [--recovery-identity login]
```

| Option                | Does                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `--repo`              | The repository (default `GITHUB_REPOSITORY`, else `gh`'s choice for the current directory).                     |
| `--since`             | The window of tasks that reached a terminal state: any `<n>d`, a whole number of days (`30d` is the default).   |
| `--json`              | Print the [`factory-report/1`](#the---json-shape) object alone on stdout, with nothing before it.               |
| `--gate`              | Add the shadow-to-on bar per tier from the merge gate's comments (the `gate` key in `--json`).                  |
| `--recovery-records`  | A local file or folder of stored CI recovery records, read only ([CI recovery](#supplying-the-stored-records)). |
| `--recovery-identity` | The login that writes CI recovery's decision lines on pull requests; only its unedited lines count.             |

Exit codes: `0` reported, `1` a read failed (no numbers are printed), `2` usage error.

The engine's login is `github-actions[bot]` (the Workflow engine), or `AGENT_KIT_FACTORY_IDENTITY` when the Factory runs as another login. The report trusts Claims, release comments, plans and gate comments only when that login wrote them. On the Workflow engine it is not your own login; on the Orchestrate engine it is the user of the token `factory run` uses, which may be yours, and then the report also trusts any such marker you post by hand.

**On the Orchestrate engine, set `AGENT_KIT_FACTORY_IDENTITY` to the login of the engine's token** (the user `factory run` names in its first line, `... as <login> on <host>`), for example `AGENT_KIT_FACTORY_IDENTITY=factory-operator agent-kit factory report`. The report cannot tell that login from the tracker alone, and without it the report trusts none of the engine's Claims, releases, plans or gate comments: every task shows no Stage runs and no tokens. The report trusts one login at a time: a repository whose tasks ran on both engines counts each engine's runs only in the report run with that engine's login.

## What is counted

**Tasks.** A task is one Factory issue. The report counts those that reached a terminal state inside the window: the issue is closed, carries a `factory:*` state label and closed within `--since`. A pull request merged by anyone is **merged**; a task closed without one (withdrawn, or closed unmerged) is not. **A restart is the same task**: it is the same issue, so a task queued, escalated, answered and queued again is counted once, with its Stage runs, tokens and label moves together.

**Risk tier.** The highest of the engine's latest valid plan header, a person's `risk:<tier>` label and the engine's gate comment (`Risk tier:`). A task that never had a valid plan is in the `unplanned` bucket.

| Metric               | Definition                                                                                                                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merge rate           | Merged tasks over terminal tasks.                                                                                                                                                                                                                              |
| First-pass success   | Terminal tasks with exactly one build Stage run (one build Claim, a lost race not counted) and no `failure` Stage check by the engine (`factory/review`, `factory/qa`, `factory/security`) on any head of its pull requests, over terminal tasks.              |
| Lead time            | From the first evidence-backed `factory:queued` (a label the engine, or someone with write access, added) to the merge, over merged tasks. Median (the mean of the two middle values for an even count) and p90 (nearest rank), in seconds.                    |
| Escalation rate      | Terminal tasks that entered `factory:needs-decision` at least once (by the engine or a writer), over terminal tasks.                                                                                                                                           |
| Revert rate (7 days) | Merged tasks that a merged `Revert ...` pull request (or one whose body starts `Reverts `), or an issue labelled `regression`, named within 7 days of the merge, over merged tasks. `window_open` counts merges under 7 days old, whose revert may still come. |
| Tokens per merged PR | The sum, over every Stage run of the task, failed Attempts included, of the engine's release comments (see below); median and total over merged tasks.                                                                                                         |

**Tokens.** A Stage run is a Claim the engine wrote, whichever engine's it is (`engine=workflow` or `engine=orchestrate`), except one released `lost-race`, which ran nothing. Its tokens are those of the engine's release comment for that Claim's nonce ([limits](limits.md)). A run with **no release comment, an edited one, or `tokens=unknown`** is charged at the Stage's full cap from `limits.<stage>.tokens` (the factory config on the default branch, else the starting values; a build's by the plan's Task size), as the Daily cap does, except that the Daily cap counts a QA run 0 while QA runs no agent, and `factory report` still charges QA's cap ([ADR 0042](../adr/0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md)). A run the reusable or the engine refused before the Launcher started has a release that says `tokens=0` and a `Refused:` line ([#689](https://github.com/mnaimfaizy/agent-kit/issues/689)): it counts at 0, among the runs counted, and is not charged at the Stage's cap. `token_totals` says how many of the merged tasks' runs were counted, missing or edited.

**Merge path.** `gate` when the engine's gate comment on the merged pull request reads "merged at `<head>`" for that pull request's head; otherwise `person`. Revert rate and lead time are also shown by merge path.

Everything is by Risk tier as well as overall.

## Conflicts

How often a task's pull request conflicted with its base: the engine's [conflict notes](dispatcher.md#a-conflicted-pull-request-head) (`factory:note ... reason=conflict`) on the issue, one per head, over the same terminal tasks, overall and by Risk tier. A note someone else wrote or edited does not count. The text report prints one line, such as `Conflicts: 3, on 2 of 5 terminal tasks (low 2, high 1).`, and `--json` holds the same under `conflicts`: `total` conflicts, the `tasks` that had at least one, and both for each tier. A task that is still stalled on a conflict is not terminal, so it is not counted yet.

## Resolutions

How often a conflict was resolved: the successful [resolve Stage](resolve.md) runs of the same terminal tasks, overall and by Risk tier. One is a resolve Claim of the engine's released `done` (its pushed head passed CI), or one a pause released after it pushed a head that CI did not fail. It is the same count [`max_resolutions`](limits.md#max_resolutions) caps, except that the report counts a task's whole life. A failed or expired run, one paused before it pushed, and one that asked a person are not counted. The text report prints one line, such as `Resolutions: 2, on 1 of 5 terminal tasks (low 2).`, and `--json` holds the same under `resolutions`, in the shape of `conflicts`.

## Specs

How many [specs](split.md#a-spec-closes) the Factory took on, planned and finished, in the window. A spec parent holds `factory:spec` and no Factory state, so it is no task and none of the counts above include it: the report reads the issues carrying `factory:spec` (open or closed, touched since the window began) apart from the terminal tasks. The counts come from the engine's own markers on the parent, never from a comment someone else wrote or edited ([ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md)):

An issue is a spec here by the sweep's own rule (`isMarkedSpec()` or `isSpecPlan()`, and no parent of its own): a task a person labelled `factory:spec` after it had a state, and a sub-issue held as a nested spec, are no specs and are counted nowhere.

| Count      | Definition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entered    | Specs whose entry fell inside the window. A spec's entry is the first of: the engine's `spec-entered` list, a `split` list (the entry of a [Spec plan](split.md#a-spec-plan)'s breakdown), or the engine's first plan Claim on it. Only what the engine wrote once the issue was a spec counts: what it wrote up to the moment the last task's Factory state came off is not a spec's. A state is a task's when it came on with no `factory:spec` mark made with no state standing; a Spec plan's states came on under that mark and are the spec's. A spec counts once, however many of these it has. |
| Spec plans | The engine's plan Claims on a spec parent, written once it was a spec, inside the window, one per run, a lost race not counted. A Spec plan that failed and ran again counts twice.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Closed     | Specs with an entry (any time) that closed inside the window, by anyone. `closed_by_factory` counts those the engine closed itself, with its `split-done` note.                                                                                                                                                                                                                                                                                                                                                                                                                                        |

The text report prints one line, such as `Specs: 3 entered, 2 Spec plans run, 2 closed (1 by the Factory).`, and `--json` holds the same under `specs`. A spec that was never entered by the Factory (a label alone, or a list a person wrote) is not counted.

## The gate section (`--gate`)

The shadow-to-on bar from [the merge gate](merge-gate.md)'s comments, for `low` and `medium` (`high` never auto-merges). A pull request carries one gate comment, edited in place, so its last text is the gate's last word.

- A **decision** on a tier is a pull request whose gate comment reads `Would merge at <sha>` (the tier is in `auto_tiers`) or `Held: tier <t> only (would merge at <sha>)` (it is not). `would_merge` and `tier_only_holds` count each, per tier; both build that tier's record, which is how `medium` builds its own while the gate is `on` for `low`.
- A decision is **confirmed** when a person merged the pull request at the very head the comment judged. One a person closed unmerged, or merged at another head, is **diverged**. A pull request the gate merged itself is not a shadow decision.
- **Counting starts at the latest trip**: a revert, or a `regression` issue, within 7 days of a merge the gate made. Decisions confirmed on or before it are not counted; the report prints the trip's time.
- The bar is met when, since the trip: at least 20 decisions are confirmed, over at least 14 days, none diverged, and none reverted or fixed within 7 days. Each check is printed with its value.

The trip's marker on the control issue is the gate's own, written when it merges in `on` ([the trip](merge-gate.md#the-trip)). The gate checks its bar with the same function, `gateSection`, given the marker's time, so the report and the gate cannot disagree about the bar.

## The Rollout phase

The report reads the effective config (the factory config on the default branch, with the defaults the sweep uses) and the Kill switch (`AGENT_KIT_FACTORY_ENABLED` from the environment, else the repository variable), and names the phase whose row it matches.

| Phase                | Kill switch | `plan_approval` | `merge.mode` | `auto_tiers`    |
| -------------------- | ----------- | --------------- | ------------ | --------------- |
| 0 Installed          | off         | `low`           | `shadow`     | `[low]`         |
| 1 Staged             | on          | `low`           | `shadow`     | `[low]`         |
| 2 Unsupervised plans | on          | `high`          | `shadow`     | `[low]`         |
| 3 Auto-merge low     | on          | `high`          | `on`         | `[low]`         |
| 4 Auto-merge medium  | on          | `high`          | `on`         | `[low, medium]` |

The Daily cap is the Consumer's choice in every phase and is not compared. A config that matches no row says so, and so does one it cannot read: the phase is then `null` with the reasons in `problems`. When the Kill switch variable cannot be read, Phase 0 and Phase 1 are the same config, so `candidates` is `[0, 1]` and the phase is `null`.

The next bar:

- **0 to 1:** none. The owner turns the Kill switch on.
- **1 to 2:** over `low` and `medium` terminal tasks in the window, at least 10 over at least 7 days (first queued to last close), merge rate at least 70%, first-pass success at least 50%, escalation rate at most 30%, revert rate 0.
- **2 to 3:** the shadow bar on `low`, and a `low` revert rate of 0. Phase 1's shadow comments count.
- **3 to 4:** the same for `medium`, counted from tier-only holds.
- **4:** none.

The tracker does not say when Phase 1 began, so the window `--since` stands in for "since Phase 1 began": pass the days since it did. A Consumer may tighten the bars; the report uses the spec defaults. Phases are never moved by the report: people change autonomy, by a pull request. The path from Phase 0 to 3 is in [Rollout phases](rollout.md).

## The `--json` shape

`schema` is `factory-report/1`. A key may be added within `/1`; a key is removed or changes meaning only with a new schema version. A reader of `/1` can rely on every key below. A rate with nothing under it is `null`, never `0`. Times are ISO 8601 UTC; durations are whole seconds.

```json
{
  "schema": "factory-report/1",
  "repo": "owner/name",
  "generated_at": "2026-12-03T00:00:00Z",
  "window": { "since": "2026-11-03T00:00:00Z", "until": "2026-12-03T00:00:00Z", "days": 30 },
  "overall": {
    "terminal": 5,
    "merged": 4,
    "not_merged": 1,
    "merge_rate": 0.8,
    "first_pass": { "tasks": 2, "rate": 0.4 },
    "lead_time_seconds": { "tasks": 4, "unknown": 0, "median": 64800, "p90": 86400 },
    "escalation": { "tasks": 2, "rate": 0.4 },
    "revert": { "merged": 4, "reverted": 1, "rate": 0.25, "window_open": 3 },
    "tokens": { "merged_tasks": 4, "median": 1200, "total": 3003800 }
  },
  "tiers": { "low": {}, "medium": {}, "high": {}, "unplanned": {} },
  "merge_paths": {
    "person": { "merged": 3, "lead_time_seconds": {}, "revert": {} },
    "gate": { "merged": 1, "lead_time_seconds": {}, "revert": {} }
  },
  "token_totals": { "stage_runs": 12, "counted": 10, "missing": 1, "edited": 1 },
  "conflicts": {
    "total": 3,
    "tasks": 2,
    "tiers": { "low": { "total": 2, "tasks": 1 }, "medium": {}, "high": {}, "unplanned": {} }
  },
  "resolutions": {
    "total": 2,
    "tasks": 1,
    "tiers": { "low": { "total": 2, "tasks": 1 }, "medium": {}, "high": {}, "unplanned": {} }
  },
  "specs": { "entered": 3, "spec_plans": 2, "closed": 2, "closed_by_factory": 1 },
  "rollout": {
    "phase": 1,
    "name": "Staged",
    "candidates": [1],
    "effective": {
      "kill_switch": "true",
      "plan_approval": "low",
      "merge_mode": "shadow",
      "auto_tiers": ["low"]
    },
    "next": {
      "phase": 2,
      "bar": "10 terminal tasks over 7 days on low and medium; merge rate 70%, first-pass 50%, escalation 30%, revert 0",
      "met": false,
      "checks": [{ "name": "terminal tasks", "value": 4, "met": false, "want": "at least 10" }]
    },
    "problems": []
  },
  "gate": {
    "bar": { "decisions": 20, "days": 14, "revert_days": 7 },
    "latest_trip": null,
    "tiers": {
      "low": {
        "would_merge": 0,
        "tier_only_holds": 0,
        "confirmed": 0,
        "pending": 0,
        "diverged": 0,
        "reverted": 0,
        "days": 0,
        "met": false,
        "checks": [{ "name": "at least 20 decisions", "value": 0, "met": false }]
      },
      "medium": {}
    }
  },
  "warnings": []
}
```

Each `tiers.<tier>` holds the same keys as `overall`. `gate` is present only with `--gate`. `ci_recovery` is present only when there is something to show ([CI recovery](#ci-recovery)). `rollout.next` is `null` when there is no next phase or the phase is unknown; `met` is `null` for 0 to 1. `warnings` lists what the report could not read (a page cut at the search limit, a thread of more than 100 comments, a pull request's checks, who has write access, the config): a number printed beside a warning may be low.

## CI recovery

When the tracker holds a CI repair note, or you supply stored recovery records (below), the report adds a CI recovery section after the Rollout phase. In `--json` it is the optional `ci_recovery` key, added before `warnings`. The report also reads the open tasks, for the holds a task is under now; a failed read leaves the holds unknown with its reason.

The CI recovery views are **read only**: nothing in them starts, retries, publishes, posts or changes anything, and a record they cannot read is shown as unknown and never starts a repair. They are part of [spec #1006](https://github.com/mnaimfaizy/agent-kit/issues/1006) and follow [ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md): the figures come from the tracker and from records you supply, never from the Sink. The dashboard's [CI recovery panel](dashboard.md#ci-recovery) draws the same rows.

Nothing changes until there is something to show. With no repair note on the tracker and no records supplied, `factory report` prints, and the dashboard draws, exactly what they did before.

### Three kinds of figure

Every figure is one of three things, and the text, the JSON and the dashboard say which.

| Kind          | Means                                                                                                | Shown as                                      |
| ------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **Known**     | Counted from a record that was read. Zero is a real answer here.                                     | `2 of 5 (40%)`, `0 of 0 (no rate)`            |
| **Unknown**   | No record was supplied, or it could not be read, or a later version wrote it. The reason is printed. | `unknown (the incident ledger is unreadable)` |
| **Estimated** | A price worked out from a list price and measured tokens. Informational: nothing enforces or saves.  | `about $1.50 (...; priced 1 of 3 runs)`       |

A rate always carries the count and the denominator it came from. With a denominator of 0 there is no rate: the figure reads `0 of 0 (no rate)`, never `0%`. Measured tokens and an estimated price are separate lines. A run whose token total never came back is counted as unmeasured and charged at its reservation; it is not added to the measured figure. The views claim no saving.

### What is shown, and from where

| Figure                                                                       | Comes from                                                                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Active holds, and how many are past the escalation time                      | The engine's inherited-failure notes on open tasks, read with the sweep's own rule and `inherited_holds` setting |
| Repair runs, and per category how each ended (the outcomes are listed below) | The engine's repair notes on the tasks read                                                                      |
| Time from the failure note to the repair's push                              | The failure note and the repair's push note                                                                      |
| Incidents, and how many are resolved                                         | The incident ledger you supply                                                                                   |
| Recovery time                                                                | The incident ledger: first failure to resolution, for an incident that never reopened                            |
| Tokens (measured), refused runs, estimated price                             | The budget ledger, audit records and price estimates you supply                                                  |
| Proposals accepted                                                           | The proposal records you supply, and the recovery identity's decision lines on pull requests                     |
| Monitoring health                                                            | The incident ledger, delivery history and, if given, the controls and last observation you supply                |

How a repair run can end:

<!-- generated:ci-recovery-outcomes -->

| Outcome            | Means                                                                |
| ------------------ | -------------------------------------------------------------------- |
| `transient`        | Classified as transient, so there was nothing to repair.             |
| `pushed`           | A repair was pushed.                                                 |
| `pushed-still-red` | A repair was pushed and a later note says CI was still red.          |
| `push-unknown`     | The repair could not tell whether its push reached the pull request. |
| `nothing-pushed`   | The repair failed with nothing pushed.                               |
| `unfinished`       | Classified, and no note says more yet.                               |

<!-- /generated:ci-recovery-outcomes -->

A note counts only when the engine, or the recovery identity you name, wrote it and nobody else edited it afterwards. A note anyone else wrote, or that an untrusted login edited, counts for nothing.

The escalation time is the sweep's `inherited_holds.escalate_after_hours`, read from the same config the sweep reads. When that config cannot be read, the holds are still listed, and none is called past the escalation time.

### What no record can prove yet

These are shown as unknown, with the reason, and never as zero:

- **Corrected in one round.** No tracker note or stored record says CI passed after a repair. Only "pushed" and "still red after a push" are counted.
- **Recovery time of a reopened incident.** The ledger does not say which failure began the current cycle, so such an incident is counted as having no provable start. It is never measured from the first time it opened.
- **CI recovery's own failure categories.** No stored incident or budget record carries one. The categories shown are the Factory repair notes'.
- **Every figure from the stored records**, until you supply them. No store for them is chosen yet, so nothing supplies them for you.
- **Repair runs and the push time, when the open tasks cannot be read.** A run on a task that is still open is missing then, so no count, rate or time over the closed tasks alone is shown: the figures read unknown with the reason. The holds are unknown for the same reason.
- **Active holds in `factory report`, when the open tasks cannot be read.** The report reads them with one extra read; a failure or a cut-short page is shown as unknown, with its reason, and is not a warning when no CI recovery note exists anywhere.

### Supplying the stored records

```bash
agent-kit factory report --recovery-records ./recovery --recovery-identity ci-recovery-bot[bot]
agent-kit factory dashboard --recovery-records ./recovery
```

`--recovery-records <path>` names a file or a folder. A file is one JSON object. A folder holds one `<name>.json` per record. The names are the report's own:

<!-- generated:ci-recovery-records -->

| Record               | Is                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `incidents`          | The CI incident ledger.                                                                          |
| `budget`             | The CI recovery token budget ledger.                                                             |
| `history`            | The notification delivery history.                                                               |
| `controls`           | The acknowledgements, snoozes and maintenance windows.                                           |
| `proposals`          | A list of stored proposals (version 2: a record that still holds `patch` is counted unreadable). |
| `audits`             | A list of audit records.                                                                         |
| `estimates`          | A list of price estimates, as the audit module computes them.                                    |
| `lastObservation`    | `{ "at": <milliseconds> }`, when monitoring last saw a result.                                   |
| `permissionProblems` | A list of permission problems monitoring found.                                                  |

<!-- /generated:ci-recovery-records -->

Each record is optional. One that is missing is unknown. One that is damaged, over the size limit, not a plain file or written by a later version is unknown too, with that reason, and the rest of the report is still printed. A path that names nothing, or a link, is refused with a usage error before anything is read. The command only reads the files: it never writes, and it follows no link.

`--recovery-identity <login>` names the login that writes CI recovery's decision lines on pull requests. The notes and decision lines it wrote count like the engine's, when nobody edited them afterwards. Without it no decision line is read, and acceptance comes from the `proposals` record alone, or is unknown. On the dashboard the records are read again on every poll, so a copy you refresh shows up without a restart.

Every other `factory` command refuses these flags.

### Public and private

The default output holds no branch, workflow or check name. The counts are enough to read it, and a name from a failure can carry text an agent might later read. The model keeps the names apart as a drill-down, through the evidence sanitiser, and no command prints it.

### JSON

The report's JSON stays [`factory-report/1`](#the---json-shape). One key is added, `ci_recovery`, before `warnings`, and only when there is something to show. It has two parts: `tracker` (read from the tracker) and `records` (from the records you supplied, or one unknown figure that says none were). Each figure in them has a `state` of `known`, `unknown` or `estimated`. The text and the dashboard draw the same rows from the same model, so they cannot disagree.

## Known limits

- **Only issues the tracker still shows.** The read is a search for closed issues by state label, 500 at most per label, and the first 100 comments and timeline events of each. A longer task is flagged in `warnings`.
- **The Phase 1 start is not on the tracker**, so `--since` stands in for it (above).
- **Older evidence is invisible.** Shadow decisions and trips closed before the window are not read, so a 20-decision, 14-day bar needs a `--since` of at least 14 days (the default 30 usually does). A trip older than the window is missed.
- **"Fixed" is not detected.** The bar's "reverted or fixed within 7 days" sees reverts and `regression` issues only.
- **An empty tier meets no revert bar:** "revert rate 0" needs at least one merged task.
- **A raised Task size is not read:** a missing total is charged at the plan's size's cap, which a person's `size:` answer could have raised.
- **A Stage check that was rewritten** is read as its newest status per head, so a `failure` replaced by a `success` on the same head is not seen. The engine writes one per head.
- **The report does not read the trip marker.** The marker on the control issue is read by the gate ([the merge gate](merge-gate.md#the-trip)); the report counts from the latest revert or regression it sees. The [Daily cap](budget.md) is not compared when matching a rollout phase.

## Where it lives

| Part                                          | File                                                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| One task's facts, from the tracker's evidence | `cli/src/factory/report/facts.mjs`                                                                                           |
| The six metrics, by tier and merge path       | `cli/src/factory/report/metrics.mjs`                                                                                         |
| The shadow-to-on bar                          | `cli/src/factory/report/gate-section.mjs`                                                                                    |
| The phases and the next bar                   | `cli/src/factory/report/rollout.mjs`                                                                                         |
| The report object                             | `cli/src/factory/report/build.mjs`                                                                                           |
| The `gh` reads                                | `cli/src/factory/report/reads.mjs`                                                                                           |
| Text, JSON and the command                    | `cli/src/factory/report/render.mjs`, `command.mjs`; routed in `cli/src/cli.mjs`                                              |
| CI recovery section                           | `cli/src/factory/report/recovery-*.mjs`, `cli/src/ci-recovery/report.mjs`                                                    |
| Tests                                         | `scripts/factory-report.static.test.mjs`, `scripts/factory-cli.int.test.mjs`, fixtures in `scripts/fixtures/factory/report/` |
