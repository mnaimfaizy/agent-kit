# The Factory's resolve Stage

The resolve Stage runs one **Conflict resolution**: it merges the base into a task's pull request when GitHub says the two conflict, in `factory:resolving`, and the new head is judged again from `factory:checking`. It is on by default, with no setting to turn it on. The design is [spec #824](https://github.com/mnaimfaizy/agent-kit/issues/824); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md). The resolving itself is the [`resolve-merge-conflicts`](../../skills/resolve-merge-conflicts/SKILL.md) skill, the same one a person runs.

It runs on both engines: on the Workflow engine in the `factory-resolve` workflow, and on the [Orchestrate engine](engine.md) in its own process, with the same trusted steps. What starts it is the sweep both share ([the Dispatcher](dispatcher.md#a-conflicted-pull-request-head)).

## When it starts

| The task is in           | and                                                                 | The sweep                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory:reviewing`      | GitHub says the head conflicts (`mergeable` is `false`)             | Releases any Stage still running on the head, writes a `resolve` Claim, moves to `factory:resolving` and starts `factory-resolve`.                                               |
| `factory:checking`       | the same, and no Stage check on the head has failed                 | The same. A review that fails alone starts a [Response round](review-respond.md) on an engine that runs the Stage; any other failed check still sends the task back to building. |
| `factory:ready-to-merge` | [the merge gate](merge-gate.md#a-conflicted-head) decides `resolve` | The same. The gate does not when something else holds the head that a resolution cannot change.                                                                                  |

`mergeable: null` (GitHub is still working it out) starts nothing. A task that has already used `max_attempts`, or has had [`max_resolutions`](limits.md#max_resolutions) successful resolutions, goes to `factory:needs-decision` with a Decision Request instead.

A `resolve` Claim holds a [Slot](slots.md). It needs one free when the task comes from `factory:ready-to-merge`, which holds none; from the other two it keeps the Slot the task has. It is [reserved against the Daily cap](budget.md) like any Stage, and a cap that does not fit makes the task wait where it is. `factory:paused` and the [Kill switch](pause.md) start nothing, and a pause cancels a running resolve Stage.

## The run

On the Workflow engine the `factory-resolve` Caller wraps `factory-resolve-reusable.yml` (three jobs), then releases the Claim and writes the [Run Record](records.md). The Orchestrate engine runs the same three steps in order ([the engine](engine.md)): it reads the settings from its environment, puts what the sandbox left through its [Outbox](orchestrate.md#the-resolve-stages-snapshot-and-outbox), and pushes with its own token.

1. **`target`** first checks the harness, model, effort and model secret: a harness the Stage is not wired for is [refused](pause.md#a-stage-refused-before-it-starts) before anything else runs. It then finds the task's open pull request, the base branch's tip, and the **Allowed paths** of the issue's newest valid plan comment, and reads `limits.resolve`. If the base changes files under `.github/workflows/` since the branch left it, the App could never push the merge, so no agent runs: the publish job posts a [`conflict` Decision Request](decisions.md#the-resolve-stages-requests) that asks a person to merge the base.
2. **`resolve`** runs the agent through [the Launcher's resolve Stage](../resolve-conflicts.md#the-resolver-through-the-launcher) (`agent-kit stage resolve`) in a sandbox with no GitHub credential. The sandbox holds both sides back to where they parted, and the merge is started, held to the Allowed paths, before the agent runs. The agent settles the conflicts and runs the tests.
3. **`publish`** reads what came out as git objects, never as a checkout, and refuses it unless:
   - its result is for this branch, head and base;
   - it is exactly one merge commit of the base into the pull request head;
   - every change beyond what git merged by itself is in a conflicted file or listed in the skill's result;
   - no change is outside the Allowed paths or in a [Guarded path](merge-gate.md);
   - no file a harness loads (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/` and the like), local action or Kit-owned folder under `.github/` conflicts or is changed, even inside the Allowed paths;
   - no conflict marker is left, and no symbolic link or submodule is added.

   Only then does it mint the Factory App's token (Contents write, **no `workflows` permission**), and push the merge commit without force, so CI runs on it. A branch that moved in the meantime refuses the push. It notes the new head on the issue and comments the resolution on the pull request.

## How it ends

| What happened                                                              | The sweep                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The head was pushed and its CI passed                                      | Moves to `factory:checking` and releases the Claim `done`.                                                                                                                                                                  |
| The head was pushed and its CI is still running                            | Waits in `factory:resolving`.                                                                                                                                                                                               |
| The head was pushed and its CI failed                                      | Releases the Claim `failed` and goes back to `factory:planned`: the next build is told which checks failed.                                                                                                                 |
| The resolver could not choose between the two sides (`needs-decision`)     | The publish job posts a [`conflict` Decision Request](decisions.md#the-resolve-stages-requests) on the issue and pushes nothing. The sweep moves to `factory:needs-decision` and releases the Claim `question`: no Attempt. |
| The resolution needs a path outside the Allowed paths (`wider-paths`)      | The same, with the [Wider-paths Decision Request](decisions.md#the-resolve-stages-requests).                                                                                                                                |
| The base changes workflow files (found by `target`, before any agent runs) | The same `conflict` Decision Request, asking a person to merge the base into the branch. No token is spent.                                                                                                                 |
| Nothing was pushed or asked: no result, a refused result, or failing tests | The publish job leaves a failure note; the sweep releases the Claim `failed` and runs the resolve Stage again.                                                                                                              |
| The Claim expired                                                          | Cancels the run and releases the Claim `expired`. With the head already pushed, back to `factory:planned`.                                                                                                                  |
| The head merges cleanly again (a person fixed it)                          | Moves to `factory:reviewing`.                                                                                                                                                                                               |

After a push, the resolve workflow refreshes the pull request's managed blocks for the resolved head ([refreshing](build.md#refreshing-the-text)): the merge brought in the base's files, so the diff, its Risk tier and the standing of each evidence record may have changed. The step does not fail the run; if it fails, [the merge gate](merge-gate.md#what-the-pull-request-says) holds on the old text until `agent-kit pr open --refresh-pr <number>` runs.

One Claim covers both the run and the CI on the pushed head. If your CI is slow, raise `limits.resolve.minutes`: a resolution whose CI has not answered when the Claim expires is built again.

Every failure is **one failed [Attempt](attempts.md)**, counted with the task's other failures against `max_attempts`.

**No Stage check is carried over a resolution.** A resolved head has code no one has judged, so from `factory:checking` the review, QA and security Stages all run on it again, and [the merge gate](merge-gate.md#update-and-carry-over) never copies a check onto it.

## Settings

| Setting       | Where                                                                                                                                             | Default                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Limits        | `limits.resolve` in the factory config on the default branch                                                                                      | The `s` build's turns, minutes and token cap ([limits](limits.md)) |
| Harness       | `AGENT_KIT_RESOLVE_HARNESS`, else `AGENT_KIT_HARNESS`                                                                                             | `claude-code`. Also `codex`, `gemini` and `antigravity`.           |
| Model         | `AGENT_KIT_RESOLVE_MODEL`, else `AGENT_KIT_MODEL`                                                                                                 | The harness's own                                                  |
| Effort        | `AGENT_KIT_RESOLVE_EFFORT`, else `AGENT_KIT_EFFORT`                                                                                               | The harness's own                                                  |
| The skill     | the Caller's `skill_dir`                                                                                                                          | `.agents/skills/resolve-merge-conflicts`                           |
| The tests     | the Caller's `test_command`; on the Orchestrate engine, `resolve.test_command` in the factory config                                              | The resolver takes the repository's own                            |
| The toolchain | the Caller's `setup_commands`, `setup_registries`, `setup_paths`; on the Orchestrate engine, the same names under `resolve` in the factory config | None                                                               |

`setup_commands` install for the pull request's head, so they run with dependency install scripts off.

**The skill must be committed on your default branch** at `skill_dir`. It is a Kit-owned path, so [`init --factory`](setup.md#agent-kit-init---factory) copies it there with the rest. Without it every run fails.

On the Workflow engine the push uses the Factory's [GitHub App](setup.md), as the build's does. With `AGENT_KIT_APP_ID` empty, `target` refuses the run before any agent runs; a missing `AGENT_KIT_APP_PRIVATE_KEY`, or a token that could not be minted, stops `publish` before the push. Each is a failed Attempt whose note names the setup problem. The Caller is `.github/workflows/factory-resolve.yml`, which `init --factory` writes and [`doctor`](doctor.md) expects.

### Orchestrate engine setup and tests

The Orchestrate engine uses the same limits and harness settings in the table above. It reads the skill from `.agents/skills/resolve-merge-conflicts` and the optional `resolve` settings from `.github/factory/config.json`, both at the same default-branch commit. For example:

```json
{
  "resolve": {
    "test_command": "npm test",
    "setup_commands": "npm ci",
    "setup_registries": "registry.npmjs.org"
  }
}
```

Each setting is an optional string. An empty `test_command` uses the repository's own tests. An empty `setup_commands` skips setup. With setup enabled, `setup_registries` lists the allowed network hosts, one per line, and defaults to no network access. `setup_paths` lists absolute paths outside the workspace to carry into the resolver's sandbox, one per line. When it is empty, only the workspace crosses from the setup container. The Launcher runs setup in a separate container with dependency install scripts off. See the [setup container contract](../adr/0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md).

The configured tests run against the resolved tree before the engine pushes the merge. Setup or test failure withholds the push and counts as a failed Attempt.

## Known limits

- A task has at most [`max_resolutions`](limits.md#max_resolutions) successful resolutions (default 3). Its next conflict starts no resolve Stage and [asks a person](decisions.md#the-resolutions-request). Resolutions that fail are bounded by `max_attempts`.
- A base that changes files under `.github/workflows/` is never resolved by the Factory, because the App's token has no `workflows` permission: `target` asks a person to merge the base. GitHub lists at most 300 changed files, so on a larger base change the push can still be refused, which is a failed Attempt.
- The Caller has not run on GitHub: its contract suite and the trusted steps' tests hold its shape.

## Where it lives

| Part                             | File                                                                                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When it starts and how it ends   | `cli/src/factory/sweep/sweep-core.mjs`                                                                                                                                                              |
| The notes the publish job writes | `cli/src/factory/sweep/resolve-notes.mjs`                                                                                                                                                           |
| The trusted steps                | `cli/src/factory/build/resolve.mjs`                                                                                                                                                                 |
| The Orchestrate engine's Stage   | `cli/src/factory/engine/resolve.mjs`                                                                                                                                                                |
| The reusable                     | `.github/workflows/factory-resolve-reusable.yml`                                                                                                                                                    |
| The Callers                      | `examples/factory/factory-resolve.yml`, `.github/workflows/factory-resolve.yml`                                                                                                                     |
| Tests                            | `scripts/factory-resolve-command.int.test.mjs`, `scripts/factory-engine-resolve.int.test.mjs`, `scripts/factory-resolve-workflow-contract.test.py`, `scripts/fixtures/factory/sweep/resolve-*.json` |
