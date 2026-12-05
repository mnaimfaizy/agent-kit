# Adopting the Factory: `init --factory` and `factory setup`

Two commands adopt the Factory, and a third step you take by hand. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500) and [ADR 0043](../adr/0043-the-factory-sweep-runs-from-a-kit-owned-bundle-and-its-github-setup-is-a-separate-command.md). Vocabulary: the Factory section of the [glossary](../../GLOSSARY.md).

| Step | Command                                                 | Writes                                      |
| ---- | ------------------------------------------------------- | ------------------------------------------- |
| 1    | `agent-kit init --factory`                              | local files only: a diff you review         |
| 2    | `agent-kit factory setup`                               | GitHub: labels, control issue, App, ruleset |
| 3    | `gh variable set AGENT_KIT_FACTORY_ENABLED --body true` | the Kill switch, by hand, last              |

No agent-kit command sets the Kill switch. Until it is exactly `true` the Factory drains: it reads nothing and moves nothing.

## `agent-kit init --factory`

```bash
npx @mnaimfaizy/agent-kit init --factory --tag v1.0.0 --codeowners @you --ci-checks test,lint
```

It writes only local files, from the tag you name. It asks for `--tag`, `--codeowners` and `--ci-checks` on a terminal, and needs all three as flags with `--yes` when there is none. `--engine workflow` is the default. It does not take the flow flags (`--flows`, `--actors`, `--verify`, `--preset`, `--harness`, `--threat-pack-dir`).

| File                                   | What it is                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/factory-*.yml`      | The blueprint Callers, every `examples/factory/factory-*.yml` the tag ships, each `uses:` pinned to the tag. Yours after the first copy. Workflow engine only.                                                                                                                                                                                                               |
| `.github/factory/config.json`          | The factory config with Phase 1's values (`plan_approval: low`, `merge.mode: shadow`, `auto_tiers: [low]`, a small daily cap, and `qa.app_paths: ["**"]`, which holds every QA Report for a person until the maintainers narrow it: [qa](qa.md#how-qa-is-declared)), from `examples/factory/factory-config.json`. `budget.notify` is `--codeowners`' people. A Guarded path. |
| `.github/factory/risk-rules.json`      | The blueprint risk rules, as [the plan Stage](plan.md) reads them from the base branch.                                                                                                                                                                                                                                                                                      |
| `.github/factory/ruleset.json`         | The default-branch ruleset: pull requests and your CI checks (`--ci-checks`) required, force-push and deletion blocked, **no bypass actors**, and never a `factory/*` context (the merge gate checks those itself, ADR 0041).                                                                                                                                                |
| `.github/CODEOWNERS` (or `CODEOWNERS`) | One line each for `/.github/workflows/`, `/.github/factory/` and `/.github/agent-factory/`, owned by `--codeowners`. Added to the file you have; a path that already has a line is left, and no line is changed.                                                                                                                                                             |
| Kit-owned paths                        | Copied whole from the tag, as `init` does, `.github/agent-factory/` (the sweep, bundled) among them. Both engines get the whole folder: the Orchestrate engine runs the sweep from the CLI, but reads the prompt files in `.github/agent-factory/` (the planner's header prompt) from the default branch's remote head.                                                      |

The config is written with the Kill switch off, which is Phase 0 of the [rollout](rollout.md). A file that already exists stops the command and nothing is written, unless you pass `--force`; Kit-owned paths that already match the tag are left as they are. `upgrade` later replaces only the bundle and the Callers' pins.

`init --factory --engine orchestrate` writes the same files without the Callers and nothing for the App; the whole `.github/agent-factory/` folder is written, as on the Workflow engine, so a freshly adopted Consumer can plan. Its printed steps name the PAT and link [the host recipe](host.md).

Then it prints the next steps: review and push, `factory setup`, and last the Kill switch command.

## `agent-kit factory setup`

```bash
npx @mnaimfaizy/agent-kit factory setup [--engine workflow|orchestrate] [--repo owner/name]
```

It needs a terminal and an admin `gh` login, refuses in CI (`CI`, `GITHUB_ACTIONS` and the other usual variables), shows what it will write and asks before each write, and can be run again: what is already there is left as it is, and a rerun with everything set asks nothing. Declining a write skips only that write, and the run says what it skipped.

On the Workflow engine, in this order:

1. **Labels.** The nine `factory:*` states, `factory:paused`, `risk:low`, `risk:medium`, `risk:high`, `regression` and `ready-for-agent`: only the missing ones.
2. **The control issue.** An open issue titled "Factory control", found again by its marker `<!-- factory:control v=1 -->`, then **locked** to collaborators (`PUT /repos/{owner}/{repo}/issues/{n}/lock`, no reason) and pinned. It holds the Engine lease, the gate's trip marker and the cap notices. On a public repository anyone can comment on an open issue and flood it; locked, only people with write access can. Setup locks the issue when it creates it, and on a rerun when it finds the issue unlocked (so an older setup is fixed by running it again); an issue already locked is left as it is. The lock is a step like the others: shown, asked, and counted as failed when GitHub refuses it (it needs the admin login setup already requires). `doctor` warns while the issue is unlocked.
3. **The App, by the manifest flow.** It serves one page on `127.0.0.1` that sends GitHub the App manifest (**Contents** and **Pull requests** write, **Workflows** off, no webhook, private), and you click **Create** there. GitHub redirects back with a one-time code that the command trades for the App's client ID and key. It then prints the installation page, where you install the App on this repository only. All four confirmations (the environment, the key, the variable and the flow itself) are asked before the App exists, because the key is shown once and cannot be fetched again.
4. **The key** goes into the `factory-publish` environment secret `AGENT_KIT_APP_PRIVATE_KEY`, the environment limited to your default branch. On a private repository of a Free plan, where environment secrets are not offered, it asks to store a repository secret instead. The build's publish job declares the `factory-publish` environment in a Factory run, so it finds the key in either place (the environment's value wins if both exist). If the environment does not exist, the first Factory run creates it, open to every branch and with no secrets: limit its deployment branches to your default branch (`factory doctor` warns until you do). The key travels on `gh`'s standard input, and is never printed or put in an argument.
5. **The client ID** goes into the repository variable `AGENT_KIT_APP_ID`, which the build's publish job already reads. **The bot's user ID** goes into the repository variable `AGENT_KIT_APP_BOT_ID`, read from the public `GET /users/<slug>[bot]` (so the setup finds it without a key). The Dispatcher reads it to recognise the App's own merge and wake at once, instead of waiting up to 15 minutes for the schedule: its sender check proceeds only for a `Bot` with exactly that ID ([the Dispatcher](dispatcher.md)). If GitHub gives no ID, or the App already exists and the variable is missing, setup prints the two commands to set it by hand (`gh api users/<slug>%5Bbot%5D --jq .id`, then `gh variable set AGENT_KIT_APP_BOT_ID --repo <owner>/<repo> --body <id>`) and never guesses it. A Caller made before this variable needs one new line under the dispatcher job's `with:`, `app_bot_id: ${{ vars.AGENT_KIT_APP_BOT_ID }}`; without the line or the variable the App's merge waits for the schedule, as before.
6. **The ruleset** is imported from `.github/factory/ruleset.json`. It refuses a file with a bypass actor or a `factory/*` context. A ruleset of the same name is left as it is.

An App that is half set (the variable without the key, or the key without the variable) is left alone with a note; delete what is there or finish it by hand, then run it again.

On the Orchestrate engine it writes the labels, the control issue and the ruleset, in that order, and creates no App, no environment, no variable and no secret. It prints the PAT's steps instead:

1. Create a fine-grained token at `github.com/settings/personal-access-tokens/new`.
2. Repository access: **Only select repositories**, this one alone. The engine refuses a token that reaches more.
3. Repository permissions, and nothing else: [the table below](#the-pats-permissions).
4. Give it to `factory run` as `AGENT_KIT_GITHUB_TOKEN`: the token itself, or an `op://` reference read with `op read`. Never `gh auth token`.
5. Run the engine unattended from [the host recipe](host.md): a Linux systemd unit and timer, with Windows and macOS documented but unproven.

### The PAT's permissions

The engine's fine-grained token holds these repository permissions and no others. The security audit files its draft advisory with the advisories permission; `agent-kit doctor` reads each of them ([doctor](doctor.md)).

<!-- generated:factory-pat-permissions -->

| Permission                         | Access         |
| ---------------------------------- | -------------- |
| **Contents**                       | Read and write |
| **Issues**                         | Read and write |
| **Pull requests**                  | Read and write |
| **Commit statuses**                | Read and write |
| **Variables**                      | Read-only      |
| **Repository security advisories** | Read and write |

<!-- /generated:factory-pat-permissions -->

The engine itself is [`factory run`](engine.md). `agent-kit doctor` checks the token's reach and what it can read, where it can see it ([doctor](doctor.md)).

## The Kill switch

Last, after you have reviewed and pushed the Callers and the setup is done:

```bash
gh variable set AGENT_KIT_FACTORY_ENABLED --body true
```

Both commands print that line as their last step, and neither runs it. The GitHub facts the flow rests on (a `localhost` redirect in the manifest flow, the installation URL) are tested by the fake-`gh` suite for their shape only: try the flow once on a scratch repository before relying on it.

## The first live run: a guided wizard

Nothing in this page has run against a live repository yet ([#643](https://github.com/mnaimfaizy/agent-kit/issues/643)). `scripts/factory-live-run-wizard.sh` walks a maintainer through it: a scratch repository (`init --factory`, `factory setup`, installing the App, the Kill switch, one queued `low` task to an open pull request), then Agent-kit itself ([its rollout](rollout-agent-kit.md)), then a second scratch repository on the Orchestrate engine, where the S3 raw-folder Sink and the systemd unit are proven. It also runs a **lock check** ([#638](https://github.com/mnaimfaizy/agent-kit/issues/638)): GitHub's documentation does not say whether the workflows' `GITHUB_TOKEN` (the trip marker, the budget notices) or the engine's token (the Engine lease) can still comment on the locked control issue, so the wizard locks the issue on each scratch repository (the published CLI at the adopted tag may not), reads back `locked: true`, dispatches a one-off workflow that comments with `GITHUB_TOKEN`, and has the Orchestrate engine take its lease, then checks that its `expires=` moves forward after a poll (the engine keeps the lease by editing one comment, so a new comment proves only the post) and that the comment says released once the engine stops. A result counts only with `locked: true`, and it counts the check as passed only when the run's conclusion is `success` and the comment list holds a `github-actions[bot]` comment starting `lock-check:` (the run's log never decides a success; it is read only for error lines such as HTTP 403 or "issue is locked" when the run failed), so a failed dispatch or run is told apart from a refused comment; if a token is refused, it prints how to unlock the issue and to note it on #643. Before [#678](https://github.com/mnaimfaizy/agent-kit/issues/678) the wizard wrote a `lock-check.yml` that is not valid YAML (GitHub shows a failed run with 0 jobs on every push and cannot dispatch it); a scratch repository set up with it needs that file fixed by hand. Stage 5 has already imported the ruleset by then, which requires a pull request and the `test` check, so a direct push is refused: on a branch, replace `.github/workflows/lock-check.yml` with the workflow in `add_lock_check_workflow` in `scripts/factory-live-run-wizard.sh` (or delete the file), open a pull request, and merge it once `test` passes; then run `gh workflow run lock-check.yml --repo <owner>/<repo> -f issue=<the control issue's number>` and read the result yourself (the wizard cannot start from Stage 5). If the dispatch starts no new run (none created after the dispatch), or the run list cannot be read, Stage 5 warns, says which, and does not ask whether the comment was accepted. The merge gate in `shadow` is deferred in the wizard until a tag that ships the QA reusable. It says whose step each is, waits for a yes before every write, and never asks for the App's key (`factory setup` handles it). Rehearse it with `FACTORY_WIZARD_DRY_RUN=1 bash scripts/factory-live-run-wizard.sh`: every stage prints what it would do and nothing runs.

The scratch repository adopts `v1.0.0-beta.16`, which has no QA reusable, so its QA Stage ends `error` until a newer tag and no task reaches `factory:ready-to-merge`. Reaching an open pull request is the bar. The ruleset it writes requires a check named `test`, so the wizard adds a trivial workflow with a job of that name before its first push.
