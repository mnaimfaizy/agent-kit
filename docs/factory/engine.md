# The Orchestrate engine: `agent-kit factory run`

> **Preview.** The Orchestrate engine is marked preview until it is proven on a second Consumer (`fastapi_rbac`, on Linux). The startup line says so.

`agent-kit factory run` runs the Factory's shared sweep ([the Dispatcher](dispatcher.md)) from a developer's own machine, in a loop, for one repository. The Workflow engine runs the same sweep once per run on Actions; the sweep, the Claims, the Attempts and the merge gate are one code path. Only what an engine supplies differs: how a Stage starts, how it is cancelled, and whose identity its trusted writes carry.

```text
agent-kit factory run [--repo owner/name] [--once] [--drain <dur>] [--poll <dur>]
```

| Option          | Meaning                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `--repo <o/r>`  | The repository (default `GITHUB_REPOSITORY`, else the clone's, through the token).                               |
| `--once`        | One sweep, then wait for the Stages it started and exit. For a scheduled task.                                   |
| `--drain <dur>` | How long a first Ctrl-C lets running Stages finish before they are cancelled. Default `10m`; `90s`, `10m`, `2h`. |
| `--poll <dur>`  | The time between sweeps. Default `60s`; at least `30s`.                                                          |

Exit codes: `0` drained or swept, `1` refused (token, lease, lockfile) or the lease was lost, `2` usage error or a missing secret, `130` stopped at once.

## What it holds

- **The token.** A fine-grained token for this one repository (Contents, Issues, Pull requests and Statuses write, Variables read; `factory setup --engine orchestrate` prints the list), from `AGENT_KIT_GITHUB_TOKEN`, a literal or an `op://` reference read with `op read`. Never `gh auth token`. It reaches `gh` only in the `GH_TOKEN` of each call's environment: never an argument, a file or a log.
- **The model keys.** The harnesses' own variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...), likewise a literal or an `op://` reference, read once into memory. They go only to the Launcher's model proxy; the sandbox gets a placeholder. A missing token or key exits `2` and names which.
- **The token's reach.** The engine refuses a token it can tell reaches more than this repository: a classic token (`ghp_`, or any answer carrying `X-OAuth-Scopes`), or a fine-grained one whose `GET /user/repos` lists more than this repository, or not this one. A reach it cannot read is let through with a notice.
- **Its identity** is the token's user. Its Claims are written as that user, with `engine=orchestrate`, and **also assign the user** to the task.

## One engine per repository

Two things, both taken before the first sweep:

1. **A local lockfile**, `~/.agent-kit/factory/<owner>/<repo>/engine.lock` (`{ pid, host }`). A live one refuses at once, naming the process and host. One whose process is gone on this host is stale and is taken over.
2. **An Engine lease** on the pinned control issue: `<!-- factory:engine id=<uuid> host=<name> expires=<ISO> -->`, read back like a Claim (the oldest live lease wins) and renewed every sweep. It expires after **5 missed sweeps**, so a crashed engine does not hold the repository for ever. A live lease refuses a second engine and names the host that holds it. An engine that finds its lease taken stops. The lease is let go at teardown. There is no control issue until `factory setup` makes one.

## The loop

Every `--poll`: renew the lease, read the Kill switch (the environment, else the repository variable), run the shared sweep over the tracker on the token and this engine. A Stage the sweep starts runs **in the background**, so a long Stage never delays the next sweep. The sweep claims, moves and reads results exactly as it does on Actions.

The engine runs these Stages: **plan, review, QA and security**. It runs **build** only when its Launcher can start a Chief of Staff in [factory mode](orchestrate.md) (`launch.factory`, which the Launcher does not set yet), so until then the sweep leaves a `planned` task alone with one notice instead of spending an Attempt on it. The build Stage itself, its Snapshot, its Outbox and its sibling-sandbox Delegations are in [orchestrate.md](orchestrate.md).

| Stage    | What runs here                                                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| plan     | `stage-limits`, the planner brief, the Launcher (`agent-kit stage plan`) in a sandbox that holds no GitHub token, `plan-publish`, `stage-release`. The same steps as `factory-plan.yml`.             |
| QA       | `qa-target`, `qa-start`, `qa-check`, `stage-release`. QA runs no agent yet.                                                                                                                          |
| review   | `review-target`, `review-start`, `review-check`, `stage-release`. **No Launcher run yet:** the review brief and the thread publish are built in the reusable workflow. The Stage check ends `error`. |
| security | `security-target`, `security-start`, `security-check`, `stage-release`. **No audit yet:** the check is written with the verdict `skipped`, so it reads `failure`, "held for a maintainer".           |

Review and security have their place in the engine (the pipeline seam in `cli/src/factory/run/pipelines.mjs`) but not their brief builders or publish steps: they are a follow-up ticket. **Keep the merge gate off (`mode: off` or `shadow`) on this engine until then.** A task gets no further than review.

The release comment for each Stage run, the Run Record and the run folder collected under the home directory are not written by this engine yet (Run Records are #517 on the Workflow engine and a later ticket here); `--upload-raw` is not accepted.

## Starting, stopping and sleeping

- **On start** it removes the Launcher's labelled sandboxes (Docker containers, networks and volumes labelled `agent-kit.deep-scan`; the Launcher labels no sandbox by engine, so this is every Launcher sandbox on the machine: do not run `deep-scan` beside the engine), and releases its **own** open Claims as `engine-restart`. The sweep reads an `engine-restart` as an `error`: the first costs nothing and the Stage starts again at the same Attempt, as in [Attempts](attempts.md).
- **The first Ctrl-C (SIGINT or SIGTERM), or `agent-kit factory stop` on this machine,** drains: no more sweeps, so no new Claims; running Stages finish for up to `--drain`; the rest are cancelled (their sandboxes torn down); their Claims are released `stopped` (never an Attempt) and their tasks move back, `planning` to `queued`. A Claim whose run had already finished is left for the next sweep to read. `factory stop` also cancels the Workflow engine's runs, as it always did.
- **A second signal** stops at once: every Stage cancelled and its sandbox destroyed, nothing written to the tracker. The Claims expire or are released `engine-restart` by the next start.
- **Keep-awake.** While a Stage run (a Claim) is held the engine asks the OS to stay awake: `caffeinate` on macOS, `systemd-inhibit` on Linux, nothing elsewhere. It is best effort, logged, and let go when the last Claim is released.

## Where it lives

| Part                                        | File                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The engine (start, cancel, drain, identity) | `cli/src/factory/engine/local-engine.mjs`                                                  |
| The Engine lease, the lockfile              | `cli/src/factory/engine/lease.mjs`, `lockfile.mjs`                                         |
| The command and its loop                    | `cli/src/factory/run/command.mjs`                                                          |
| Secrets, the token's reach, `gh`            | `cli/src/factory/run/secrets.mjs`, `token.mjs`, `gh.mjs`                                   |
| Stage pipelines, the Launcher               | `cli/src/factory/run/pipelines.mjs`, `launch.mjs`                                          |
| Restart and drain clean-up, keep-awake      | `cli/src/factory/run/restart.mjs`, `awake.mjs`                                             |
| Tests and fixtures                          | `scripts/factory-engine.test.mjs`, `factory-run.test.mjs`, `factory-engine-build.test.mjs` |
