# The Orchestrate engine: `agent-kit factory run`

> **Preview.** The Orchestrate engine is marked preview until it is proven on a second Consumer (`fastapi_rbac`, on Linux). The startup line says so. It supports github.com only: the engine's `git push` is pointed at `github.com`, so GitHub Enterprise Server is not supported.

`agent-kit factory run` runs the Factory's shared sweep ([the Dispatcher](dispatcher.md)) from a developer's own machine, in a loop, for one repository. The Workflow engine runs the same sweep once per run on Actions; the sweep, the Claims, the Attempts and the merge gate are one code path. Only what an engine supplies differs: how a Stage starts, how it is cancelled, and whose identity its trusted writes carry.

```text
agent-kit factory run [--repo owner/name] [--once] [--drain <dur>] [--poll <dur>]
```

| Option          | Meaning                                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--repo <o/r>`  | The repository (default `GITHUB_REPOSITORY`, else the clone's, through the token).                                                  |
| `--once`        | One sweep, then wait for the Stages it started and exit. For a scheduled task.                                                      |
| `--drain <dur>` | How long a first Ctrl-C lets running Stages finish before they are cancelled. Default `10m`; `90s`, `10m`, `2h`.                    |
| `--poll <dur>`  | The time between sweeps. Default `60s`; at least `30s`.                                                                             |
| `--upload-raw`  | Also upload each collected run folder to the S3 raw-folder Sink. Off unless given. See [Run folders](#run-folders-and-run-records). |

Exit codes: `0` drained or swept, `1` refused (token, lease, lockfile) or the lease was lost, `2` usage error or a missing secret, `130` stopped at once.

## What it holds

- **The token.** A fine-grained token for this one repository (Contents, Issues, Pull requests and Statuses write, Variables read, Repository security advisories write; `factory setup --engine orchestrate` prints the list), from `AGENT_KIT_GITHUB_TOKEN`, a literal or an `op://` reference read with `op read`. Never `gh auth token`. It reaches `gh` only in the `GH_TOKEN` of each call's environment: never an argument, a file or a log.
- **The model keys.** The harnesses' own variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...), likewise a literal or an `op://` reference, read once into memory. They go only to the Launcher's model proxy; the sandbox gets a placeholder. A missing token or key exits `2` and names which.
- **The token's reach.** The engine refuses a token it can tell reaches more than this repository: a classic token (`ghp_`, or any answer carrying `X-OAuth-Scopes`), or a fine-grained one whose `GET /user/repos` lists more than this repository, or not this one. A reach it cannot read is let through with a notice.
- **Its identity** is the token's user. Its Claims are written as that user, with `engine=orchestrate`, and **also assign the user** to the task.

To run it unattended on a machine of your own (a systemd unit and timer, and a secret source that needs no person), see [the host recipe](host.md): Linux is the proving OS, Windows and macOS are documented but unproven. `agent-kit init --factory --engine orchestrate` and `factory setup --engine orchestrate` adopt the engine ([setup](setup.md)); `doctor` checks it ([doctor](doctor.md)).

## One engine per repository

Two things, both taken before the first sweep:

1. **A local lockfile**, `~/.agent-kit/factory/<owner>/<repo>/engine.lock` (`{ pid, host }`). A live one refuses at once, naming the process and host. One whose process is gone on this host is stale and is taken over.
2. **An Engine lease** on the pinned control issue: `<!-- factory:engine id=<uuid> host=<name> expires=<ISO> -->`, read back like a Claim (the oldest live lease wins) and renewed every sweep. It expires after **5 missed sweeps**, so a crashed engine does not hold the repository for ever. A live lease refuses a second engine and names the host that holds it. An engine that finds its lease taken stops. The lease is let go at teardown. There is no control issue until `factory setup` makes one.

## The loop

Every `--poll`: renew the lease, read the Kill switch (the environment, else the repository variable), run the shared sweep over the tracker on the token and this engine. A Stage the sweep starts runs **in the background**, so a long Stage never delays the next sweep. The sweep claims, moves and reads results exactly as it does on Actions.

The engine runs these Stages: **plan, build, review, QA and security**. It runs **build** only when its Launcher can start a Chief of Staff in [factory mode](orchestrate.md) (`launch.factory`, which the Launcher sets only when its sandbox runtime is Docker Sandboxes (sbx): `agent-kit stage build` is that Stage, and it needs a harness that does not run as root, which the Docker Harness images, with no `USER`, do not; build is offered on sbx only for now), so a `planned` task moves to `building` and, on a verified head, to `reviewing`; a Launcher that does not set it leaves the task alone with one notice instead of spending an Attempt on it. The build Stage itself, its Snapshot, its Outbox and its sibling-sandbox Delegations are in [orchestrate.md](orchestrate.md).

| Stage    | What runs here                                                                                                                                                                                                                                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| plan     | `stage-limits`, the planner brief, the Launcher (`agent-kit stage plan`) in a sandbox that holds no GitHub token, `plan-publish`, `stage-release`. The same steps as `factory-plan.yml`.                                                                                                                                                                               |
| build    | `stage-limits`, the Snapshot written every pump, the Launcher (`agent-kit stage build`) running the Chief of Staff in a sandbox that holds no GitHub token (its Delegations are `stage implement` sandboxes), the Outbox checked and acted on, `stage-release`. Only when the Launcher sets `launch.factory` (sbx only for now); see [orchestrate.md](orchestrate.md). |
| QA       | `qa-target`, `qa-start`, `qa-check`, `stage-release`. QA runs no agent. **No declare step yet:** `qa-declare` runs in the Workflow engine's QA reusable, so here `qa-check` finds no report and ends `error`.                                                                                                                                                          |
| review   | `review-target`, `review-start`, `stage-limits`, the review brief, the Launcher (`agent-kit stage review`) in a sandbox that holds no GitHub token, the Review report and its threads (published by the engine, never in the sandbox), `review-check`, `stage-release`. The same review as `factory-review.yml`.                                                       |
| security | `security-target`, `security-start`, `stage-limits`, the audit brief, the Launcher (`agent-kit stage audit`) in a sandbox that holds no GitHub token, the draft advisory (published by the engine, never in the sandbox), `security-check`, `stage-release`. The same audit as `factory-security.yml`.                                                                 |

The sweep starts QA and security from `factory:checking` for the Workflow engine ([dispatcher](dispatcher.md)); the Orchestrate engine's own QA and security pipelines are out of scope of that change, and a task on this engine moves `reviewing` → `checking` on its own review's pass.

A task on this engine is built (`planned` → `building` → `reviewing`) by the Chief of Staff the Launcher runs ([Factory mode in `orchestrate`](orchestrate.md#the-launchers-side)), reviewed and audited by the Launcher, and moves on to `checking` when `factory/review` passes.

**The review.** The brief is the code-review skill and the Launcher's review rules (Kit-owned, read from the default branch's remote head as above, with the Factory's severity rule: a nit's thread starts with `nit:`), the reviewer's open threads, the changed files and the pull request's title and description (fenced as untrusted data), and the issue's Verified plan as the spec source when there is one. The harness, model and effort resolve as the Workflow engine's reusable does (`AGENT_KIT_REVIEW_*`, then `AGENT_KIT_*`); a harness the review is not wired for (anything but `claude-code`, `codex`, `gemini` and `antigravity`) fails before the Launcher starts. The Launcher copies in the **checked-out commit**, so the review runs only when that is the pull request's head: otherwise the Stage is held without a run. The reviewer holds no GitHub token. Its result is published by the engine, in its own process, by the Kit's `review-threads.mjs` (read from the default branch, written read-only into the run folder and run as a child with the token in the child's environment only): the same script, so the same one pull request review with one thread per finding, the same Review report with its strict header, and the same caps. As the engine posts with a person's token, the engine tells the script who the reviewer is (`AGENT_KIT_REVIEWER_LOGIN`, `AGENT_KIT_REVIEWER_TYPE=User`), and the script counts a thread as the reviewer's only if its first comment ends with the Kit's marker, so your own review comments are never counted as the reviewer's. If the reviewed head is on no branch any more (a force push during the run), nothing is published. `review-check` then reads the report of this run and writes `factory/review`; a failed, cancelled or unpublished review, a missing result and a failed publish never write `success`. The release comment carries the Launcher's usage. The Review report's run link names this engine's run id, not a workflow run. Review response (answering the threads) is not run by this engine.

**Trusted files.** The files the engine puts in a brief (the Kit-owned planner prompts, audit skill and audit prompt, the code-review skill (`.claude/skills/code-review/SKILL.md`), the publish script (`.github/agent-runtime/review-threads.mjs`), and the Consumer's Threat pack) are read from the **default branch's remote head**, not from the commit you have checked out. Each Stage run fetches the tracker's default branch from the repository's GitHub URL (never the checkout's `origin`) once, with the token in the git child's environment only (never in the repository's git config), and reads every trusted file at that one commit. The checked-out branch, the index and the working tree are never changed. If the fetch fails, or a Kit-owned file is not on the default branch, the Stage stops before the Launcher starts, naming the default branch: re-run `init --factory --engine orchestrate` and merge it. A missing Threat pack file is the Consumer's own to add: the log names `security/threat-model.md` and `security/findings-ledger.md` and points at the security audit's setup in [security](security.md), since `init` never writes them. The Kit code the engine itself runs still comes from your installed CLI.

**The security audit.** The brief is built from the audit skill, its report format and the audit prompt (Kit-owned), the Consumer's Threat pack (`security/threat-model.md` and `security/findings-ledger.md`) and the pull request's diff, fenced as untrusted: the files are read from the default branch's remote head as above, so a pull request cannot rewrite what audits it, and the Launcher takes its instruction files from that same commit. The harness, model and effort resolve as the Workflow engine's reusable does (`AGENT_KIT_SECURITY_AUDIT_*`, then `AGENT_KIT_*`); a harness the audit is not wired for (anything but `claude-code` and `codex`) fails before the Launcher starts. The Launcher copies in the **checked-out commit**, so the audit runs only when that is the pull request's head: otherwise the Stage is held without a run. The report comes back as a Stage result and is filed as a private draft advisory by the engine's own `gh` (the same GitHub token as the rest of the engine, which therefore needs repository security advisories: write); the sandbox never holds it. `security-check` then writes `factory/security` from the outcome: `success` only for a completed audit whose report was filed and holds no finding, otherwise `failure` ("held for a maintainer"). Before the Launcher starts, the engine probes that its token may write advisories (an empty POST, answered 422 by a token that may, as the reusable's probe does), so a missing permission holds with a clear log line and no model spend. A failed Launcher run, a missing or malformed report, a failed publish and a missing trusted file all hold; an aborted run stops retrying the publish; a cancelled run writes no check and no release. The release comment carries the Launcher's usage. No finding, count or severity reaches a log or a status.

The release comment for each Stage run, its Run Record and its collected run folder are written at every teardown: see below.

## Starting, stopping and sleeping

- **On start** it removes the Launcher's labelled sandboxes (Docker containers, networks and volumes labelled `agent-kit.deep-scan`; the Launcher labels no sandbox by engine, so this is every Launcher sandbox on the machine: do not run `deep-scan` beside the engine), and releases its **own** open Claims as `engine-restart`. The sweep reads an `engine-restart` as an `error`: the first costs nothing and the Stage starts again at the same Attempt, as in [Attempts](attempts.md).
- **The first Ctrl-C (SIGINT or SIGTERM), or `agent-kit factory stop` on this machine,** drains: no more sweeps, so no new Claims; running Stages finish for up to `--drain`; the rest are cancelled (their sandboxes torn down); their Claims are released `stopped` (never an Attempt) and their tasks move back, `planning` to `queued`. A Claim whose run had already finished is left for the next sweep to read. `factory stop` also cancels the Workflow engine's runs, as it always did.
- **A second signal** stops at once: every Stage cancelled and its sandbox destroyed, nothing written to the tracker. The Claims expire or are released `engine-restart` by the next start.
- **Keep-awake.** While a Stage run (a Claim) is held the engine asks the OS to stay awake: `caffeinate` on macOS, `systemd-inhibit` on Linux, nothing elsewhere. It is best effort, logged, and let go when the last Claim is released.

## Run folders and Run Records

When a Stage run ends the engine does three things, each on its own so one failing cannot stop the next. Which of five **teardown kinds** ended it is in the log line: `result` (the pipeline returned), `expiry` (the sweep cancelled it and its Claim had run out), `cancel` (the sweep cancelled it for another reason, such as a pause), `drain` (the drain's time ran out, or the second Ctrl-C), and `restart` (the next start found the folder of a dead run).

1. **It collects the run folder.** The working folder, `~/.agent-kit/factory/<owner>/<repo>/runs/<claim>/`, moves to `runs/orc-<claim>/`, user-only (folders `0700`, files `0600`). Each Delegation's folder, with its transcript, moves to its own `runs/orc-<claim>-<delegation id>/`. A link is never copied. Collected folders (the `orc-` ones) are removed after **30 days**, when the engine next starts; a working folder never is.
2. **With `--upload-raw` only, it uploads it** (below).
3. **It writes the Stage's [`run-record/2`](records.md)**, and one for each Delegation, to the records Sink. The records are the same as the Workflow engine's, with `engine: orchestrate`, the id `orc-<Claim nonce>` and `raw_upload` saying whether `--upload-raw` was given. The build run is the **parent** of its Delegations: each Delegation's record has `parent_run_id` set to the build run's id.

A restart collects every working folder a dead run left, and writes a `no-result` record for each whose Claim it released. A folder with no open Claim is kept without a record.

### The Sinks

Set in the environment, like the token: a literal or an `op://` reference, read once into memory, never written to a file, an argument, a log line or a record.

| Variable                                                                                                                | Meaning                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_KIT_RECORDS_SINK`, `AGENT_KIT_RECORDS_TOKEN`                                                                     | The private repository (`owner/name`) and its fine-grained token (Contents write). The same names as the Workflow engine's record job. Without them the engine keeps no record and says so at start. |
| `AGENT_KIT_RAW_SINK_ENDPOINT`, `_BUCKET`, `_REGION`, `ORCHESTRATE_S3_ACCESS_KEY_ID`, `ORCHESTRATE_S3_SECRET_ACCESS_KEY` | The S3 raw-folder Sink, read only with `--upload-raw`, which refuses to start (exit `2`) naming any that is missing. The endpoint is `https` (`http` only for `localhost`), with no path.            |

The record is written create-only at `records/github.com/<owner>/<repo>/<PAT's login>/orc-<claim>.json`; the sink repository must be private, with no override. A missing Sink never fails a run.

### `--upload-raw`

Without it **nothing raw leaves the machine**: no request is made to the bucket. With it, after collecting, each folder goes to `raw/github.com/<owner>/<repo>/<login>/<run id>/<path>` (lowercase, create-only, one object per file) and only when:

- the bucket answers a signed request and refuses an unsigned listing (so it is private), **and**
- its own lifecycle has an enabled rule that expires all of `raw/` by age. The engine reads the lifecycle on every upload and never writes bucket configuration.

It sends text files only: a bundle or other binary stays on the machine, and the log says so. **The security Stage never uploads**, flag or not. A raw folder may quote private issue text, command output and file contents; the bucket's own rule deletes it. The key pair needs `s3:PutObject`, `s3:GetObject` and `s3:ListBucket` on the bucket and `s3:GetLifecycleConfiguration`.

## Where it lives

| Part                                        | File                                                                                                                                                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The engine (start, cancel, drain, identity) | `cli/src/factory/engine/local-engine.mjs`                                                                                                                                                |
| The Engine lease, the lockfile              | `cli/src/factory/engine/lease.mjs`, `lockfile.mjs`                                                                                                                                       |
| The command and its loop                    | `cli/src/factory/run/command.mjs`                                                                                                                                                        |
| Secrets, the token's reach, `gh`            | `cli/src/factory/run/secrets.mjs`, `token.mjs`, `gh.mjs`                                                                                                                                 |
| Stage pipelines, the Launcher               | `cli/src/factory/run/pipelines.mjs`, `launch.mjs`                                                                                                                                        |
| Restart and drain clean-up, keep-awake      | `cli/src/factory/run/restart.mjs`, `awake.mjs`                                                                                                                                           |
| Run folders, teardown, Sink settings        | `cli/src/factory/run/collect.mjs`, `teardown.mjs`, `secrets.mjs` (`readSinks`)                                                                                                           |
| The engine's record, S3 client, raw upload  | `cli/src/factory/records/engine-record.mjs`; `cli/src/factory/run/s3.mjs`, `raw.mjs`                                                                                                     |
| Tests and fixtures                          | `scripts/factory-engine.test.mjs`, `factory-run.test.mjs`, `factory-run-collect.test.mjs`, `factory-run-raw.test.mjs`, `factory-record-engine.test.mjs`, `factory-engine-build.test.mjs` |
