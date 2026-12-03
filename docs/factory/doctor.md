# `agent-kit doctor` on a Factory

`doctor` finds Factory misconfiguration before it bites. It is read-only, as it always was: it changes nothing, and every `gh` call is a `GET`, except the one GraphQL query that reads the pinned issues (there is no REST endpoint for them; `factory setup` makes the same query). The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500) and ticket #520. Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

```bash
agent-kit doctor [--ci] [--strict] [--repo owner/name]
```

The Factory's checks are added to `doctor`'s own (pins, Kit-owned paths, secrets, rulesets, and the rest). **A checkout with no Factory is checked exactly as before:** no Factory check runs and none is listed. A checkout has a Factory when it has a `.github/factory/` folder or any `.github/workflows/factory-*.yml` Caller. The bundle `.github/agent-factory/` does not count: it is a Kit-owned path, copied for every Consumer.

There are two kinds of check.

- **File checks** read the checkout alone. They run in `--ci` mode (and in `agent-kit upgrade`, which runs them after it writes).
- **Local checks** read GitHub with an admin `gh` login. In CI mode they are listed as **skipped**, never as passed.

The engine decides which checks apply. A checkout with `factory-*.yml` Callers is the Workflow engine. One with `.github/factory/` and no Caller is the Orchestrate engine, which runs from the CLI with a PAT: it has no Callers, App, environment or client ID, so those checks are skipped and say why.

## File checks

| Check id             | Passes when                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory-config`     | `.github/factory/config.json` exists and is a valid factory config: no key the sweep does not read, whole-number `max_running` and `max_attempts`, a `plan_approval` that is `none`, `low`, `medium` or `high`, `limits` rows of whole `turns`, `minutes` and `tokens` (`build` keyed `s`, `m`, `l`), a valid `budget`, and a valid `merge` (`mode`, `auto_tiers`, `method`). |
| `factory-caps`       | Every per-Stage `tokens` cap (the build's by every size) is at most `budget.daily_tokens`. A Stage that could not fit under the Daily cap would never be claimed. Skipped when the config is not valid; passes when there is no `daily_tokens`.                                                                                                                               |
| `factory-auto-tiers` | `merge.auto_tiers` does not list `high`. The gate drops it silently ([ADR 0041](../adr/0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)); `doctor` names it.                                                                                                                                                                                              |
| `factory-risk-rules` | `.github/factory/risk-rules.json` exists, parses as risk rules, and makes every Guarded path (`.github/factory/**`, `.github/workflows/**`, `.github/agent-factory/**`) `high`, judged by the same rules the plan Stage applies.                                                                                                                                              |
| `factory-callers`    | All seven blueprint Callers are in `.github/workflows/` (`factory-dispatcher`, `-plan`, `-build`, `-review`, `-qa`, `-security`, `-merge`), every Kit reusable-workflow `uses:` pin names the one pinned tag, and every `@mnaimfaizy/agent-kit@<version>` CLI pin is that tag's version.                                                                                      |

`factory-callers` is skipped when the pins name more than one tag (the `pins` check fails then and says which).

## Local checks

| Check id                   | Passes when                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory-labels`           | The labels `factory setup` creates exist: the nine `factory:*` states, `factory:paused`, the three `risk:` tiers, `regression`, `ready-for-agent`.                                                                                                                                                               |
| `factory-control`          | An open issue carries the control marker and is pinned. A live [Engine lease](engine.md) is shown (its host and expiry), or "No live Engine lease".                                                                                                                                                              |
| `factory-app`              | The App named by `AGENT_KIT_APP_ID` is installed on selected repositories, not all, with exactly `contents: write` and `pull_requests: write` (Workflows stays off). Needs an organization: GitHub does not show a personal account's installations to a `gh` login, so there it is skipped.                     |
| `factory-environment`      | The `factory-publish` environment exists with `AGENT_KIT_APP_PRIVATE_KEY` in it, or the key is a repository secret (the private Free plan case). An environment open to every branch is a warning.                                                                                                               |
| `factory-client-id`        | The repository variable `AGENT_KIT_APP_ID` is set.                                                                                                                                                                                                                                                               |
| `factory-ruleset`          | An active ruleset covers the default branch and no GitHub App (an `Integration`) is among its bypass actors. A bypass list this login cannot see is a warning.                                                                                                                                                   |
| `factory-required-context` | No active ruleset and no branch protection requires a `factory/*` status check. The merge gate checks the Stage checks itself, by creator; a required context would block every pull request that is not a factory one ([ADR 0041](../adr/0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)). |

**gh cannot list which repositories an App installed on "selected" repositories covers.** `factory-app` passes on the permissions and the selection, and its detail line says to check by hand that only this repository is selected.

## Reports, never failures

Two local checks describe deliberate state. They always pass (they fail only if the variable cannot be read at all):

| Check id               | Reports                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `factory-kill-switch`  | `AGENT_KIT_FACTORY_ENABLED`: `true` means the Factory is on; anything else, or unset, means it is drained (off). See [pausing](pause.md). |
| `factory-cap-override` | `AGENT_KIT_FACTORY_DAILY_TOKENS`: the owner's override of `budget.daily_tokens`, or that it is not set. See [the Daily cap](budget.md).   |

## Exit code

`0` when no check failed; `1` when one did. A warning does not fail, unless `--strict` turns warnings into failures. A skipped check is not a pass.

Fix lines that start with `$` are for you to run: `doctor` ran none of them.
