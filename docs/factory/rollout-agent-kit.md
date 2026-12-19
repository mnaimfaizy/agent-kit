# Agent-kit's rollout, and the `fastapi_rbac` proving plan

Agent-kit is the first Factory, on the Workflow engine, and its rollout is the worked case for [Rollout phases](rollout.md). This page is **ready to fill**: the maintainer records each date and links each bar's output as the phase is reached. Nothing here is a result yet. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500) (Definition of done).

On Agent-kit the maintainer queues only issues expected to be `low`, two to three a week, with a Daily cap of one `l` build plus its review, QA and security caps.

## Agent-kit's QA path rule

The QA Stage posts "no manual QA needed" only when the plan says `qa: none` **and** the maintainers' path rule finds no app path in the pull request's diff ([qa](qa.md#how-qa-is-declared)). The rule is the `qa.app_paths` key of `.github/factory/config.json`, a list of path globs, read from the default branch. A missing rule fails closed, so every QA Report is held for a person. Agent-kit's own `.github/factory/config.json` carries this rule, which names the orchestrate pages as the app paths (the pages are what a person reads to run Orchestrate, so a change to one is the change QA would check by hand):

```json
"qa": {
  "app_paths": ["docs/orchestrate.md", "docs/factory/orchestrate.md"]
}
```

The two paths are the orchestrate pages as they stand today; both exist, and `docs/agents/docs-map.md` lists them against the orchestrate code. The blueprint's own value is `["**"]`, which holds every report, so a Consumer narrows it on purpose.

## The files, and the wizard for the live steps

`.github/factory/` (`config.json`, `risk-rules.json`, `ruleset.json`) and the two Guarded-path lines in `.github/CODEOWNERS` are in the repository: written from `main`'s blueprint (the Callers in `.github/workflows/` and the Kit-owned paths are Agent-kit's own and were left alone). What is not done is everything that touches GitHub live. `scripts/factory-live-run-wizard.sh` ([the script](../../scripts/factory-live-run-wizard.sh)) walks the maintainer through those steps of [#643](https://github.com/mnaimfaizy/agent-kit/issues/643) in order: a scratch repository first, then a **lock check** that checks whether the workflows' `GITHUB_TOKEN` can still comment on a locked control issue (run on the first scratch repository, before Agent-kit; the issue is locked and read back as `locked: true` first), and, on the Orchestrate scratch repository after, whether the engine's token can (post its lease comment, and renew and release it by editing; GitHub's documentation does not say, so the result is open: [#638](https://github.com/mnaimfaizy/agent-kit/issues/638); [setup](setup.md#the-first-live-run-a-guided-wizard)), then `factory setup` on Agent-kit, the `factory report --json` output for the 0 to 1 row below, and the parts only fakes have tested (the S3 raw-folder Sink and the systemd unit on a second scratch repository on the Orchestrate engine; the merge gate in `shadow`, read in Stage 15, or deferred at a tag before `v1.0.0-beta.17`, which has no QA reusable). Each write waits for a yes. `FACTORY_WIZARD_DRY_RUN=1 bash scripts/factory-live-run-wizard.sh` rehearses every stage and writes nothing.

`main` already has a branch ruleset (`main branch`), so importing `.github/factory/ruleset.json` adds a second one, `Agent-kit Factory: default branch`, unless the names are made to match: decide that before `factory setup` ([setup](setup.md#agent-kit-factory-setup)).

## The rollout table

One row per bar. Before a phase pull request, run the command in the row's second column, save its output where the pull request can link it, and fill the row. From 1 to 2 on, a bar is met only when `rollout.next.met` is `true` in the output; 0 to 1 has no bar, its `met` is `null`, and the row records the date the owner turned the Kill switch on. `--since` is the number of days since Phase 1 began, such as `30d`.

| Bar    | Command                                              | Date reached | `factory report --json` output | Pull request that moved the phase |
| ------ | ---------------------------------------------------- | ------------ | ------------------------------ | --------------------------------- |
| 0 to 1 | `agent-kit factory report --json`                    |              |                                |                                   |
| 1 to 2 | `agent-kit factory report --json --since 30d`        |              |                                |                                   |
| 2 to 3 | `agent-kit factory report --json --gate --since 30d` |              |                                |                                   |
| 3 to 4 | `agent-kit factory report --json --gate --since 30d` |              |                                |                                   |

Phase 3 on the Workflow engine is what makes v1 done. The 3 to 4 row is optional and may stay empty.

## Contract migration results

Before the rollout goes beyond Agent-kit, each phase records what the versioned contracts did there ([ticket #999](https://github.com/mnaimfaizy/agent-kit/issues/999)). Fill a row when its phase is reached; a blank row is a phase not reached yet, not a pass. The migration itself is checked before any phase by `scripts/factory-upgrade-migration.int.test.mjs`, which upgrades a pinned Consumer fixture and also covers a restricted upgrade, mixed versions and rollback to the prior pin.

| Phase | Implementation scope mode | Risk rules present | `agent-kit doctor --ci` contract checks | Recovery used, or none | Recorded on |
| ----- | ------------------------- | ------------------ | --------------------------------------- | ---------------------- | ----------- |
| 1     |                           |                    |                                         |                        |             |
| 2     |                           |                    |                                         |                        |             |
| 3     |                           |                    |                                         |                        |             |

Agent-kit's own Callers stay `restricted` until restricted mode has been exercised ([ADR 0074](../adr/0074-implementation-scope-mode-is-read-from-the-trusted-base-policy.md)); turning supervised permissions on by default is not part of this rollout.

## The `fastapi_rbac` proving plan

The Orchestrate engine ships as **preview** ([the engine](engine.md)). It is not yet proven on a second Consumer, `fastapi_rbac`, on Linux with [the host recipe](host.md), and it has not yet run a review there on `fastapi_rbac`'s own pull requests. Passing the plan below removes the preview marker: the `PREVIEW` constant and startup line in `cli/src/factory/run/command.mjs`, and the preview notes in [the engine](engine.md) and [the host recipe](host.md). The Windows and macOS recipes stay documented but unproven in v1.

`fastapi_rbac` must have:

1. **Reached Phase 3** on Linux, by [the same phases and bars](rollout.md), with **at least 5 gate merges** made with the PAT, none reverted within 7 days.
2. **Passed the seven drills** below, each with evidence on the tracker.
3. **Shown structural parity:** a schema-valid record for every Stage run, Delegations linked by `parent_run_id`, complete release comments, and `factory report` unchanged with zero missing or edited token totals (`token_totals` in the `--json` output).
4. **Run review on the engine.** The engine runs plan, build (the Launcher sets `factory` on sbx and on a Docker host alike: both run the build Stage's harness as a user that is not root, which that Stage checks), review (the reviewer through the Launcher, its report and threads published by the engine), security (the audit and its draft advisory), resolve (a [Conflict resolution](resolve.md) of a conflicted pull request) and QA (its declaration and check; [the engine](engine.md)). On `fastapi_rbac`, show a review it ran on a build Attempt's pull request move the task from `reviewing` to `checking`, and one that did not pass send it back to `building` with its findings. Review response is not run by this engine, so a thread is answered by a person.

| Result                                                                                          | Value |
| ----------------------------------------------------------------------------------------------- | ----- |
| Date Phase 3 was reached                                                                        |       |
| Gate merges with the PAT (at least 5; a gate merge is one whose gate comment reads "merged at") |       |
| Reverted within 7 days (none)                                                                   |       |
| Missing or edited token totals (zero)                                                           |       |
| Date the preview marker came off                                                                |       |

## The seven drills

Each drill is done on `fastapi_rbac`, on Linux, and its evidence is a link to the issue, comment, label history or Run Record that shows it. A drill whose evidence is only the host's log has not passed.

- [ ] **Drill 1: restart mid-build.** Stop the engine hard during a build (a second Ctrl-C, or `kill -9`) and start it again. Evidence: the dead run's Claim is released `engine-restart` and costs no Attempt; the build starts again at the same Attempt ([the engine](engine.md#starting-stopping-and-sleeping)).
- [ ] **Drill 2: sleep during a Claim.** Suspend the host while a Stage holds a Claim, then wake it. Evidence: the Claim expired or finished as the evidence says, with the right Attempt count, and nothing ran twice ([attempts](attempts.md)).
- [ ] **Drill 3: drain on stop.** Send the first Ctrl-C, or run `agent-kit factory stop`, with Stages running. Evidence: running Stages finished or were cancelled within `--drain`; their Claims are released `stopped` (never an Attempt) and their tasks moved back ([pause](pause.md)).
- [ ] **Drill 4: Engine lease refusal.** Start a second engine on the same repository. Evidence: it refuses, names the host that holds the lease, and the first engine carries on ([the Engine lease](engine.md#one-engine-per-repository)).
- [ ] **Drill 5: an answered Decision Request.** Let a plan ask, answer with `A<n>:` lines. Evidence: one Decision Request, the answer comment, and the task resumed from it ([Decision Requests](decisions.md)).
- [ ] **Drill 6: Kill switch drain.** Set `AGENT_KIT_FACTORY_ENABLED` to anything but `true` while Stages run. Evidence: nothing new started or moved, running Stages finished, and turning it back on resumed the work ([pause](pause.md)).
- [ ] **Drill 7: `factory:paused` cancel.** Add `factory:paused` to a task with a live Claim. Evidence: the Stage was cancelled, the Claim released `paused` with no Attempt used, and removing the label resumed the task ([pause](pause.md#factorypaused)).

When all four of the plan's parts hold, the maintainer removes the preview marker by pull request and records the date above.
