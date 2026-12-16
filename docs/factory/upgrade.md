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
- The same file and pin checks as `doctor --ci`, and the Factory's [file checks](doctor.md#file-checks): the config schema, the caps, `auto_tiers`, the risk rules over the Guarded paths, and the Callers. A failing check makes the exit code `1`; it never undoes the upgrade. A warning, such as risk rules that leave a trust-anchor Guarded path below `high` (an upgrade from before the trust anchors were guarded shows it until you copy the blueprint's `trust-anchors` rule), is printed and exits `0`.

## What it never touches

| The Consumer's                                                                | Why it is out of reach                                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/factory/config.json`, `risk-rules.json` and `ruleset.json`           | They are no Kit-owned path. The parser of `kit-owned-paths.txt` accepts a short list of path shapes for deletion, so a tag that listed one is refused before anything is written, and nothing is changed. |
| `CODEOWNERS`, `.github/CODEOWNERS`                                            | The same: never a Kit-owned path, and `upgrade` writes only the paths it lists plus the pins of workflow files.                                                                                           |
| The Callers' other lines                                                      | Only the pins change; every other byte of a Caller, line endings included, stays.                                                                                                                         |
| The control issue, the App, the secrets, the variables, the ruleset on GitHub | `upgrade` writes local files only and makes no `gh` call at all. [`factory setup`](setup.md) is the one command that writes GitHub, and it is safe to run again.                                          |

The contract tests that show each row are in `scripts/factory-upgrade.int.test.mjs`.
