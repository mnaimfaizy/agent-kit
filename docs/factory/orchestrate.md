# Factory mode in `orchestrate`

On the Orchestrate engine, a build Stage run is one **Chief of Staff** in a Launcher sandbox, running `/orchestrate --factory <snapshot dir>`. It builds the task to a verified head without waiting on a person. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are [ADR 0039](../adr/0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md) (the engine is the trusted host; agents reach GitHub through a Snapshot and an Outbox) and [ADR 0040](../adr/0040-in-factory-mode-the-chief-of-staff-never-waits-on-a-human.md) (the Chief of Staff never waits on a human). The engine is in [engine.md](engine.md), the build Stage in [build.md](build.md), the review Stage in [review.md](review.md). The skill's own files are [FACTORY.md](../../skills/orchestrate/FACTORY.md) and [harnesses/factory.md](../../skills/orchestrate/harnesses/factory.md).

## What runs where

```text
engine (holds the PAT)                       Chief of Staff sandbox (no credential)
  Snapshot  ───── writes, every pump ───────▶  reads <snapshot dir>
  Outbox    ◀──── reads, checks, acts ───────  writes <outbox dir>/<seq>-<kind>.json
  Delegations: sibling sandboxes the engine starts on a `delegate` entry
```

The engine runs the Stage in `cli/src/factory/build/factory.mjs`. Every `--poll`-independent **pump** (15 seconds by default) it reads each new Outbox file once, checks it, acts on what it accepts and rewrites the Snapshot. A Chief of Staff that stops without a `result` is one failed Attempt.

## The marker

The engine writes `marker.json` into the Snapshot folder (`{ "agent_kit_factory": 1, "engine": "orchestrate", "repo", "issue", "claim" }`). Factory mode refuses to run without it, so a person who types `--factory` in a terminal gets no run. There is no `--status`, no `--resume`, no `go` and no `autonomous`.

## The Snapshot

`cli/src/factory/snapshot/write.mjs` is a pure function: what the engine read in, a set of files out (`scripts/factory-snapshot.test.mjs`, fixtures in `scripts/fixtures/factory/snapshot/`). The engine writes them, atomically, every pump.

| File                      | What it holds                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `marker.json`             | The engine's marker.                                                                                                                                                                                      |
| `snapshot.json`           | Facts the engine vouches for: the task, the plan header (Allowed paths, risk, test plan), the pull request and its checks, thread ids, Rulings made, each Delegation's state, `progress`, and `refusals`. |
| `untrusted/*.md`          | Every text a person or agent wrote (the issue, the plan's prose, the pull request body, review threads, earlier findings, a Delegation's report), each inside a fence no text can close.                  |
| `delegations/<id>.bundle` | A finished Delegation's git bundle.                                                                                                                                                                       |

The Snapshot grows by kit release, never by an agent's request: a GitHub read it lacks is a read the agent cannot make.

## The Outbox, and its checker

`cli/src/factory/outbox/check.mjs` is a pure trusted-step function: the entries and what the engine knows in, `{ accepted, refused }` out. Nothing in it reads a file, runs git or calls GitHub: the engine hands in the paths each bundle changes, read as git objects. Its fixtures are `scripts/fixtures/factory/outbox/`, an accept and a refuse for each kind (`scripts/factory-outbox-check.test.mjs`).

| Kind       | Accepted when                                                                                                                                                | Refused, for example                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `delegate` | a new `d<n>` id, a brief, fewer than 8 running                                                                                                               | an id already used; an id that is not `d<n>`                                                                   |
| `message`  | the target is a running Delegation                                                                                                                           | a finished or unknown Delegation                                                                               |
| `cancel`   | the target is a running Delegation                                                                                                                           | an unknown Delegation                                                                                          |
| `push`     | `base` is the Snapshot's `base_sha`, the bundle reads as git objects, every commit changes only the plan's Allowed paths, any named branch is the task's own | a path outside Allowed paths (ADR 0005, with the plan's globs); another branch; a bundle cut from another base |
| `pr`       | a push came first; a `number`, if given, is this task's own pull request                                                                                     | a pull request that is not the task's                                                                          |
| `reply`    | the thread is one the Snapshot lists                                                                                                                         | an unknown thread                                                                                              |
| `ruling`   | a new `R<n>`, the choice is one of the options, every piece of evidence is an accepted form                                                                  | command output as evidence; a reused id                                                                        |
| `result`   | `done` only on a verified head, `questions` with one to twelve questions, or `failed`                                                                        | `done` while CI is not green; a kind that is not one of the eight (a label, a comment, a merge)                |

A refused entry is listed under `refusals` in the next Snapshots (for five sweeps, so a read between two writes still sees it) with its file, kind and reason. It is **never an Attempt**: the Chief of Staff corrects it and writes a new file.

The engine opens the pull request, ready for review, and rewrites it through the Kit-owned pull request runner ([ADR 0050](../adr/0050-pull-requests-go-through-one-kit-owned-runner.md)): the one `build-pr` uses, which checks the body's sections and that the pushed head's merge base with the Snapshot's `base_sha` is `base_sha` before it writes. A write the runner refuses is listed under `refusals` once, against the `pr` or `ruling` entry that asked for it, and stays listed while the write is pending. A failed `gh` call is tried again on every pump, with no new entry; any other refusal after a new `push` or `pr` entry. No rewrite opens a second pull request, whether a `pr` entry, a Ruling or a retry asked for it: while the first is closed or has another base the write is held back, listed under `refusals`, and made once it is open into the base again. The head is not a verified head until a write holds.

## Delegations are sibling sandboxes

A `delegate` entry makes the engine start a Launcher `implement` run of its own, in its own sandbox, on the entry's brief, with a `run_id`-style folder under the task's run folder (`delegations/<id>/`). A `message` lands in that folder's `inbox/`, a `cancel` aborts the run and tears the sandbox down. When the Delegation ends, its result file reaches the Snapshot as `untrusted/delegations/<id>.md` and its bundle as `delegations/<id>.bundle`: the Chief of Staff fetches and verifies it in its own checkout, then builds its own branch bundle and writes a `push`. Every Delegation is torn down with the Stage that started it.

## The resolve Stage's Snapshot and Outbox

The [resolve Stage](engine.md) runs one resolver, not a Chief of Staff, and uses the same boundary in a smaller shape. Its sandbox gets its files once, before it starts, and nothing is rewritten while it runs.

The **Snapshot** is `snapshot.json`, copied in beside the brief: `version`, `repo`, `issue`, `claim`, the pull request (`number`, `branch`, `head`), the base (`ref`, `sha`) and `allowed_paths`. A person's answers to an earlier question are in the brief, fenced as untrusted.

The **Outbox** holds one entry, which the engine writes from what the sandbox left (the skill's result file and a git bundle) and keeps as `outbox/001.json` in the run folder. `checkResolveEntry` in `cli/src/factory/outbox/check.mjs` judges it against what [`resolve-check`](resolve.md#the-run) read of the bundle and result as git objects:

| Kind       | Accepted when                                                                                                                                                          | The engine then                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `push`     | the branch is the task's attempt branch, `base` is the head the Stage set out to resolve, and the bundle is one merge commit of the base into it, inside Allowed paths | pushes the merge commit and comments the resolution     |
| `decision` | the result is a well-formed `needs-decision` or `wider-paths`                                                                                                          | posts the Decision Request on the issue, pushes nothing |

A refused entry pushes nothing and is **one failed Attempt**, unlike a build's refused entry: the resolver has ended and cannot correct it.

## Rulings

A `ruling` entry is accepted only with evidence GitHub still shows (`cli/src/factory/outbox/rulings.mjs`, fixtures in `scripts/fixtures/factory/outbox/rulings/`):

| Form              | Example                                                                    |
| ----------------- | -------------------------------------------------------------------------- |
| `path:line@SHA`   | `cli/src/factory/outbox/check.mjs:12@<40-hex sha>` (also `path:12-20@sha`) |
| tracker permalink | an issue, pull request, comment or review thread of this repository        |
| check or run link | `https://github.com/<repo>/actions/runs/<id>` or `/runs/<id>`              |
| an earlier Ruling | `R1`, only one already made                                                |

Local command output is not evidence: it dies with the sandbox.

The engine renders the accepted Rulings into a **trusted block** in the pull request body, under `## Decisions` (`cli/src/factory/build/pull-request.mjs`, `renderRulingsBlock`). The builder's own text cannot forge one: its `<!--` is made inert. The block is rebuilt whenever a Ruling is made after the pull request is open. The **review Stage** reads the block and holds each Ruling against the evidence it cites: its publish step (`unheldRulings` in `.github/agent-runtime/review-threads.mjs`) counts each Ruling that cites nothing GitHub still shows in the Review report's `blocking`, and lists it under `## Rulings not held`, so the `factory/review` check fails while any is open ([review.md](review.md#rulings-in-the-pull-request-body)).

## How a build ends

The Stage ends on one `result` entry, or on none.

| Ending                                | What the engine does                                                                                                                                                                                                                                                                                                                   | An Attempt?     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `done` on a **verified head**         | Re-reads GitHub: the head is the one pushed, the pull request is open and its body closes the issue, CI on that head is `SUCCESS`, the Chief of Staff attested the re-gate (`regate: "passed"`), and no refused or held-back pull request write is pending. Then the release comment; the sweep moves the task to `factory:reviewing`. | A good one      |
| `done` while any of that is not so    | The entry is refused and comes back in the Snapshot; at the end, a head that no longer verifies is a failed Attempt.                                                                                                                                                                                                                   | Only at the end |
| `questions`                           | Posts a Decision Request tied to the Claim (`<!-- factory:build-questions claim=… -->`, the `A<n>:` form). The sweep moves the task to `factory:needs-decision` and releases the Claim `question`.                                                                                                                                     | **No**          |
| `failed`, no result, a failed sandbox | Posts the build-failed note; the sweep releases the Claim `failed` and the task goes back to `factory:planned`.                                                                                                                                                                                                                        | One failed one  |

**The re-gate** runs in the Chief of Staff's sandbox (its step 7): the engine never runs the repository's commands on the host. `verification.route` in `orchestrate.config.yml` does not change it: factory mode keeps the full re-gate. What the engine checks is the attestation's head, and everything it can read itself on GitHub.

## The Launcher's side

The engine offers the build Stage only when its Launcher says it can run a Chief of Staff (`launch.factory`), and the Launcher sets it when the runtime it would pick runs the harness as a user that is not root: sbx (Docker Sandboxes, whose template user is `agent`) and a Docker host (gVisor, Kata or Firecracker), whose driver runs the build Stage's commands in the sandbox, the agent included, as uid 1000 (`--user 1000:1000`, home `/home/agent`, or the home of the image's own uid 1000 account; `/workspace` and `/agent-kit`, never the Snapshot or Outbox, opened to it after a copy in made before the agent starts). The driver does this for that Stage alone (`runtime.agentUser`): deep-scan and the plan, implement, review and security Stages on Docker still run as root. The Harness images themselves have no `USER`; the driver sets it, so a custom base image needs nothing. Build is offered on either. `agent-kit stage build` (`cli/src/stage/build.mjs`, which also names the Snapshot and Outbox caps: `MAX_SNAPSHOT_BYTES`, `MAX_SNAPSHOT_BUNDLES_BYTES`, `MAX_OUTBOX_FILE_BYTES`, `MAX_OUTBOX_BYTES`) runs `/orchestrate --factory` in a sandbox that holds model keys and harness settings only, never the GitHub token. The sandbox drivers mount no host path, so the Snapshot and the Outbox are copies through the driver (`cli/src/stage/factory-live.mjs`): the Snapshot is a read-only copy (and the Stage refuses to start the Chief of Staff when the harness runs as root in the sandbox, since root could write it), replaced, a whole generation at a time, whenever the engine rewrites it, and the Outbox is copied out to the engine's folder every `PUMP_MS` while the run is going and once more after it exits (an entry reaches the engine once it has stopped changing, bundles before the entry that names them, and is never replaced). Cancelling the run (the abort signal) tears the sandbox down and leaves the Claim for the sweep, as every Stage does. The Stage, its checker, the Snapshot and the host are tested over fakes (`scripts/cli-stage-build.test.mjs`, `scripts/factory-build-factory.test.mjs`, `factory-build-host.test.mjs`, `factory-engine-build.test.mjs`). `agent-kit stage build` takes its folders from the engine in process; it has no command-line flags for them yet.

## What is not here yet

- **Rulings from an earlier Attempt's pull request** are not carried into the next Attempt's Snapshot or pull request. The Snapshot carries earlier Attempts' findings; a new Attempt starts from the default branch's head on its own branch.

## Where it lives

| Part                            | File                                                                                                                                                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The skill's factory mode        | `skills/orchestrate/FACTORY.md`, `harnesses/factory.md`                                                                                                                                                                                        |
| The Outbox checker, the Rulings | `cli/src/factory/outbox/check.mjs`, `rulings.mjs`                                                                                                                                                                                              |
| The Snapshot writer             | `cli/src/factory/snapshot/write.mjs`                                                                                                                                                                                                           |
| The build Stage and its host    | `cli/src/factory/build/factory.mjs`, `host.mjs`                                                                                                                                                                                                |
| The resolve Stage               | `cli/src/factory/engine/resolve.mjs`, over the trusted steps of `cli/src/factory/build/resolve.mjs`                                                                                                                                            |
| The pull request text           | `cli/src/factory/build/pull-request.mjs`                                                                                                                                                                                                       |
| The questions Decision Request  | `cli/src/factory/build/notes.mjs`, read by `cli/src/factory/sweep/sweep-core.mjs`                                                                                                                                                              |
| The engine's wiring             | `cli/src/factory/run/pipelines.mjs`, `command.mjs`, `launch.mjs`, `gh.mjs`                                                                                                                                                                     |
| Tests                           | `scripts/factory-outbox-*.test.mjs`, `factory-snapshot.test.mjs`, `factory-build-factory.test.mjs`, `factory-build-host.test.mjs`, `factory-engine-build.test.mjs`, `factory-engine-resolve.test.mjs`, `orchestrate-factory-contract.test.mjs` |

After you change a module the bundle imports, rebuild it (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
