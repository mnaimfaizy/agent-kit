# `agent-kit upgrade` on a Factory

```bash
npx @mnaimfaizy/agent-kit upgrade --tag v1.0.0 [--from <tag>] [--yes] [--force]
```

`upgrade` refreshes what the Kit owns and never what the Consumer owns ([ADR 0043](../adr/0043-the-factory-sweep-runs-from-a-kit-owned-bundle-and-its-github-setup-is-a-separate-command.md)). The options and the Kit-owned step are those of `upgrade` everywhere; this page is what a Factory adds. A checkout with no Factory (no `.github/factory/` folder and no `factory-*.yml` Caller) is upgraded exactly as before, and the lines below are not printed.

## What it replaces

| What                                                  | How                                                                                                                                                               |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The bundle, `.github/agent-factory/`                  | It is a Kit-owned path, so it is deleted and copied fresh from the new tag, like every Kit-owned path.                                                            |
| The `uses:` pins of every Caller                      | Each Agent-kit `uses:` pin is moved to the new tag, as for any Caller.                                                                                            |
| The CLI pin of each `.github/workflows/factory-*.yml` | `@mnaimfaizy/agent-kit@<version>`, the version the Caller installs, is moved to the new tag's version. Only that version string changes, and only in those files. |

## What it prints and runs

- The `examples/` diff between the two tags, which holds the Factory blueprint (`examples/factory/`): the Callers, the config, the risk rules. Your blueprint is yours after the first copy: apply what you want by hand.
- A note that the blueprint and GitHub were left alone.
- The same file and pin checks as `doctor --ci`, the [contract checks](doctor.md#contract-checks) (plan version, implementation policy and scope mode, risk rules, pull request config, evidence policy), and the Factory's [file checks](doctor.md#file-checks): the config schema, the caps, `auto_tiers`, the risk rules over the Guarded paths, and the Callers. A failing check makes the exit code `1`; it never undoes the upgrade. A warning, such as risk rules that leave a trust-anchor Guarded path below `high` (an upgrade from before the trust anchors were guarded shows it until you copy the blueprint's `trust-anchors` rule), is printed and exits `0`.

## What it never touches

| The Consumer's                                                                | Why it is out of reach                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/factory/config.json`, `risk-rules.json` and `ruleset.json`           | They are no Kit-owned path. The parser of `kit-owned-paths.txt` accepts a short list of path shapes for deletion, so a tag that listed one is refused before anything is written, and nothing is changed.                                         |
| `CODEOWNERS`, `.github/CODEOWNERS`                                            | The same: never a Kit-owned path, and `upgrade` writes only the paths it lists plus the pins of workflow files.                                                                                                                                   |
| `ci-recovery.config.yml` and the CI recovery switches                         | The policy file is no Kit-owned path and no tag can list it (the manifest's deletion shapes exclude it), and the two switches are repository variables, which `upgrade` never reads or writes. See [CI recovery settings](#ci-recovery-settings). |
| The Callers' other lines                                                      | Only the pins change; every other byte of a Caller, line endings included, stays.                                                                                                                                                                 |
| The control issue, the App, the secrets, the variables, the ruleset on GitHub | `upgrade` writes local files only and makes no `gh` call at all. [`factory setup`](setup.md) is the one command that writes GitHub, and it is safe to run again.                                                                                  |

The contract tests that show each row are in `scripts/factory-upgrade.int.test.mjs`.

## CI recovery settings

A Consumer's CI recovery settings are theirs, with the Factory or without it (the rest of this page applies to a Factory; this section applies to every checkout). `upgrade` leaves `ci-recovery.config.yml` as it is, whatever it holds: the workflows and branches it selects, its modes, its protected paths and its limits. It writes no policy file for a checkout that has none, copies no preset, and sets no repository variable, so `AGENT_KIT_CI_MONITORING_ENABLED` and `AGENT_KIT_CI_RECOVERY_ENABLED` stay as they were, unset included, and each is judged on its own. Harness, model and effort choices (`AGENT_KIT_CI_RECOVERY_*` and the Factory's own) are variables and config keys, so they stay too. Moving a Caller's pins changes no `permissions:` block, input or switch in it.

This release runs no CI recovery repair and no monitoring workflow: the one automated repair is the Factory's [`ci-repair` Stage](ci-repair.md), which stays off until `ci_repair.enabled` is `true`. The one addition is a report job in the implement workflow, skipped unless the repository variable `AGENT_KIT_CI_RECOVERY_ENABLED` is `true`: it comments what recovery would do after a failed `verify`, runs no agent and pushes nothing, and it asks the Caller for no new input, secret or permission. A Consumer upgrading from a tag without these files therefore has the same behaviour after the upgrade unless they set that variable, and a later release that connects a recovery workflow asks for the opt-in in its own notes.

To see this on real files, `scripts/factory-upgrade-ci-recovery.int.test.mjs` upgrades a pinned Consumer with and without the Factory and a customised policy, then rolls it back.

## Restricted upgrades, mixed versions and rollback

- **Restricted:** `upgrade` refuses before it writes anything when a Kit-owned path has uncommitted changes (`--force` discards them), when a tag makes an existing path Kit-owned, or when a workflow file is not UTF-8. Without `--yes` and a terminal it stops at the prompt and changes nothing. None of these touches `.github/agent-kit/implementation.json`, the risk rules or `pull-request.yml`: a policy that is not valid is reported by `contract-implementation-policy` (exit `1`) and left as it is.
- **Mixed versions:** every Agent-kit `uses:` pin must name one tag. A checkout whose Callers name two is refused with `upgrade needs every Agent-kit uses: pin to name the same Release-line tag`, and nothing is changed; `doctor` names it as `uses: pins agree`. Make the pins agree, then upgrade.
- **Rollback to the prior pin:** `upgrade` prints the way back (`agent-kit upgrade --tag <old-tag>`). It is the same command in the other direction: it replaces the Kit-owned paths with the old tag's, moves every `uses:` and CLI pin in your Callers back and prints `Note: <old-tag> is older`. It leaves your policy, risk rules, config and pull request config as they are, and the checks run afterwards. A rollback leaves `ci-recovery.config.yml` and both CI recovery variables exactly where they are, and so it cannot turn either off: to stop CI recovery, set the variable to anything but `true` or delete it. To undo an uncommitted upgrade by hand, restore the Kit-owned paths **and** the Caller workflows listed under `Rewrite uses: pins` (or the whole working tree): the pins live in the Callers, which are not Kit-owned paths. Nothing on GitHub changed, so nothing there needs undoing.

## Migration examples

From a Consumer pinned at `v1.0.0-beta.14` to `v1.0.0-beta.15`:

```bash
npx @mnaimfaizy/agent-kit upgrade --tag v1.0.0-beta.15 --yes
```

The output ends with the contract lines, for a Consumer with a `custom` policy and one irreversible case:

```text
PASS  Plan header version is one this tag reads: This tag reads plan_version 1; a plan with no plan_version is read as legacy version 1.
PASS  Implementation policy is valid: .github/agent-kit/implementation.json is valid: mode custom; scope src/**, docs/**.
PASS  Pull request config is valid: .github/agent-kit/pull-request.yml is valid: 1 label(s), 1 irreversible case(s).
To roll back, run `agent-kit upgrade --tag v1.0.0-beta.14`: ...
```

A policy with `"mode": "everything"` shows instead:

```text
FAIL  Implementation policy is valid: .github/agent-kit/implementation.json is not a valid policy.
      mode must be one of restricted, supervised, custom.
      Fix it on the default branch, or delete it to return to the restricted mode.
```

Historical plans need no migration: a plan with no header, or a header with no `plan_version`, is read as legacy version 1, and a legacy plan that declared no scope is replanned. The pinned Consumer fixture, `scripts/fixtures/consumer/pinned/`, is upgraded end to end in `scripts/factory-upgrade-migration.int.test.mjs`, which shows every row above.
