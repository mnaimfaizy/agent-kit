# Rollout phases: from installed to auto-merge

A Consumer walks the Factory in steps, each entered only once a measured bar is met. A **Rollout phase** is never a config key: it is a documented set of config values, and [`agent-kit factory report`](report.md#the-rollout-phase) reads the effective config and names the phase whose row it matches. People, not metrics, change autonomy: a phase is entered by a pull request that a Guarded-path approver makes or approves. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500) (Rollout phases). Agent-kit's own rollout is the worked case: [Agent-kit's rollout](rollout-agent-kit.md). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

## The phases

| Phase                | Kill switch | `plan_approval` | `merge.mode` | `auto_tiers`    |
| -------------------- | ----------- | --------------- | ------------ | --------------- |
| 0 Installed          | off         | `low`           | `shadow`     | `[low]`         |
| 1 Staged             | on          | `low`           | `shadow`     | `[low]`         |
| 2 Unsupervised plans | on          | `high`          | `shadow`     | `[low]`         |
| 3 Auto-merge low     | on          | `high`          | `on`         | `[low]`         |
| 4 Auto-merge medium  | on          | `high`          | `on`         | `[low, medium]` |

Phase 4 is optional. The Kill switch is `AGENT_KIT_FACTORY_ENABLED` (see [the Kill switch](setup.md#the-kill-switch)); `plan_approval`, `merge.mode` and `merge.auto_tiers` are keys of the factory config, `.github/factory/config.json`, a Guarded path. The Daily cap (`budget.daily_tokens`) is small in Phases 0 and 1 (`init` writes 40,000,000 tokens, five times the cap of one `l` build, so one task's caps stay under half of it) and the Consumer's choice after; it is not part of a phase and the report does not compare it.

`init --factory` writes the config with Phase 1's values and leaves the Kill switch off, which is Phase 0. Both Phase 0 and Phase 1 are the same config; only the Kill switch differs, so a report that cannot read the variable cannot tell them apart and names no phase.

What each phase does:

- **0 Installed.** Nothing runs. The Callers, bundle and config are in place and the setup is done.
- **1 Staged.** The Factory runs with a person approving every plan (`plan_approval: low` holds every plan, [Decision Requests](decisions.md)), and the merge gate comments "Would merge" without merging (`shadow`). People merge every pull request.
- **2 Unsupervised plans.** Only `high` plans wait for a person (`plan_approval: high`); the gate still only comments.
- **3 Auto-merge low.** The gate merges a `low` task whose every fact holds (`merge.mode: on`, `auto_tiers: [low]`). A bad merge trips it back to `shadow`.
- **4 Auto-merge medium.** The gate merges `medium` tasks as well. `high` never auto-merges, whatever the file says.

## The bar between phases

Each bar is a reading of `factory report --json` (see [the report](report.md)); the bar is met when every check on it is. A Consumer may tighten them. The report uses these defaults.

- **0 to 1:** none. The owner turns the Kill switch on; the report's `met` is `null` for this step.
- **1 to 2:** over `low` and `medium` terminal tasks since Phase 1 began, at least 10 terminal tasks over at least 7 days, merge rate at least 70%, first-pass success at least 50%, escalation rate at most 30%, revert rate 0.
- **2 to 3:** the shadow bar on `low`: at least 20 decisions confirmed by a person over at least 14 days, none diverged, none reverted or fixed within 7 days; plus a `low` revert rate of 0. Phase 1's shadow comments count.
- **3 to 4:** the same for `medium`: at least 20 decisions confirmed by a person over at least 14 days, none diverged, none reverted or fixed within 7 days, and a `medium` revert rate of 0, counted from tier-only holds (`Held: tier medium only`).
- **4:** none.

[The report](report.md#the-rollout-phase) explains that the tracker does not say when Phase 1 began, so `--since` stands in for it: pass the days since it did, as a number of days such as `7d`, `30d` or `90d`. The shadow bar is [`factory report --gate`](report.md#the-gate-section---gate); the merge gate checks it with the same function ([the trip](merge-gate.md#the-trip)).

## Who moves a phase

- **A Guarded-path approver** makes or approves the pull request that changes the config (`plan_approval`, `merge.mode`, `merge.auto_tiers`) once the previous bar is met. Put the report's `--json` output, or a link to it, in that pull request.
- **The owner** turns the Kill switch on, with `gh variable set AGENT_KIT_FACTORY_ENABLED --body true`. Neither `init` nor `setup` runs it.
- **The report never moves a phase.**

## What sends a phase back

Only the trip demotes by itself: a revert, or a `regression` issue, within 7 days of a merge the gate made trips the gate to `shadow`, which is Phase 2's config in effect while the file still says Phase 3 or 4. A person leaves the trip by editing its marker, and the gate returns to `on` only when the shadow bar is met again, counted from the trip ([the trip](merge-gate.md#the-trip)).

Anything else is a person's pull request, moving one phase back, when a trailing 30-day report falls below a bar.

These are not demotions: the Kill switch, the Daily cap and [`factory:paused`](pause.md). They stop work without changing a phase.

To watch a phase while it runs, [`factory dashboard`](dashboard.md) is a read-only local page with five panels (and a sixth, CI recovery, when the tracker or records you supply hold some: [CI recovery in the report and dashboard](report.md#ci-recovery)): what the Factory is running now (live and overdue Claims, pending Stage checks, the Engine lease and the Kill switch), the open specs with their sub-issues counted by state, today against the Daily cap, recent pauses, refusals and escalations, and the report's analytics.

## Where the values live

The guide is held to the code by `scripts/factory-rollout-contract.static.test.mjs`, which reads this page and fails if a phase value or a bar number drifts from:

| Fact                                  | Held in                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The phase rows                        | `PHASES` in `cli/src/factory/report/rollout.mjs`                                                       |
| The 1 to 2 bar                        | `STAGED_BAR` in the same file                                                                          |
| The shadow bar                        | `SHADOW_BAR` in `cli/src/factory/report/gate-section.mjs`                                              |
| Phase 1's config, as `init` writes it | `examples/factory/factory-config.json`, through `renderConfig` in `cli/src/factory/init/blueprint.mjs` |
