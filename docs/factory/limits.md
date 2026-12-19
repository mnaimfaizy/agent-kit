# Limits, Task size and release comments

Every Factory Stage runs its agent through the Launcher behind the model proxy ([ADR 0024](../adr/0024-every-stage-runs-through-agent-kits-launcher.md), [ADR 0023](../adr/0023-a-deep-scan-runs-only-on-a-harness-a-model-proxy-can-front.md)), so its spend is bounded and measured. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); a Stage's counts come only from what the kit runs, never the transcript ([ADR 0036](../adr/0036-a-stages-run-record-counts-only-what-the-kit-runs.md)). [The Daily cap](budget.md), Run Records ([records](records.md)) and `factory report` ([report](report.md)) read what this page writes.

## `limits.<stage>`

The factory config (`.github/factory/config.json`, a Guarded path) sets the Stage limits.

<!-- generated:factory-limit-stages -->

The `limits.<stage>` row holds `{turns, minutes, tokens}` for `plan`, `review`, `review_respond`, `qa`, `security`, `resolve` and `ci_repair`. `limits.build` holds one row per Task size (`s`, `m` and `l`).

<!-- /generated:factory-limit-stages -->

The [review-respond Stage](review-respond.md) uses the `review_respond` row. With no `limits.resolve`, the [resolve Stage](resolve.md) has the `s` build's limits. The starting values are in [`examples/factory/factory-config.json`](../../examples/factory/factory-config.json).

`stage-limits` (`node .github/agent-factory/sweep.mjs stage-limits --stage <s> --harness <h>`) reads the config **from the default branch**, never the pull request's, and prints the Launcher's own flags: `--max-turns`, `--max-tokens` and `--scan-minutes`. A config that is not JSON, or a limit that is not a whole number of 1 or more, refuses the run: a typo can cost a Stage, never loosen a limit. No config file means the starting values.

| Limit     | Enforced by                                                                                          | A fired limit ends the run |
| --------- | ---------------------------------------------------------------------------------------------------- | -------------------------- |
| `turns`   | the harness's own turn limit, on the command line the Launcher builds (a harness with none has none) | `stopped: turns`           |
| `minutes` | the Launcher's wall clock around the agent step                                                      | `stopped: minutes`         |
| `tokens`  | the model proxy's cap on the counted tokens                                                          | `stopped: tokens`          |

All three are enforced from outside the sandbox. A stopped run exits 3, leaves nothing of its result to publish, and counts as **one Attempt**: the sweep reads the `stopped:<limit>` in the Claim's release comment and counts that Claim as a failed Attempt even when its Stage check says `error`, which is otherwise free the first time ([attempts](attempts.md)).

How each Caller gets the flags:

- **Plan and build** read them in a step of the reusable, before the agent starts (`stage-limits`, behind the `factory` input).
- **Review and security** read them in the Caller's trusted `target` job and pass them as the reusable's `factory_flags` input, which the Launcher step accepts only as `--max-turns <n> --max-tokens <n> --scan-minutes <n>` with whole numbers. The plan and implement reusables check the flags they read themselves the same way, and refuse anything else before the Launcher starts. The security audit runs every harness through the Launcher, which enforces the limits, and refuses one below the [`tried` Support Level](../harnesses.md#support-levels) before the agent starts. So a Consumer's Factory security Stage runs on `claude-code`, the Caller's default, or `codex` (`AGENT_KIT_FACTORY_SECURITY_HARNESS`).
- **Review-respond** reads `limits.review_respond` in the Caller's trusted `target` job (`stage-limits --stage review_respond --harness "$HARNESS"`, matching `respond.with.harness`) before the gate check and passes `--max-turns <n> --max-tokens <n>` as the reusable's `factory_flags` input, which the Launcher step checks and enforces from outside the sandbox (refusing anything else before the agent starts). `limits.review_respond.minutes` is not passed as `--scan-minutes` — it sets the Claim's expiry (with the grace, outlasting the Caller's longest run) while the round's wall clock stays the Launcher's scan default inside the 90-minute `launch` job — and the Daily cap still reserves `limits.review_respond.tokens`. Because the Caller writes no release comment yet ([Known limits](review-respond.md#known-limits)), the sweep sees a round stopped by a limit only when its Claim expires, not from a `stopped:<limit>` line.
- **Resolve** reads them in the reusable's `target` job (`stage-limits --stage resolve`), and its Launcher step accepts them only in the same form. The [ci-repair Stage](ci-repair.md) does the same with `--stage ci_repair`, but passes only `--max-turns` and `--max-tokens`: `limits.ci_repair.minutes` sets the Claim's expiry (with the grace, it outlasts the Caller's longest run, and a test reads the jobs' own timeouts to prove it), while the agent's wall clock is the Stage's own 20 minutes, which no config can lengthen.
- **QA** has no agent yet (below): both engines read and check `limits.qa` (`stage-limits --stage qa`, no harness) and no more.

`minutes` bounds the agent step. The sandbox's setup runs on its own clock before it (10 minutes for a plan, 20 for a build), and the Claim expires the Stage's `minutes` plus 15 minutes after it is written (for the build, the `minutes` of the row its [Task size](#task-size-and-the-builds-cap) names: `s`, `m` or `l`), so a Stage that uses its whole `minutes` and a long setup can outlast its Claim. The sweep then cancels the run and counts an expired Attempt. A build's job timeout is 150 minutes in a Factory run, so the largest `limits.build.minutes` (120, size `l`) is the Launcher's to end.

### The commands' flags, outputs and exit codes

`stage-limits --stage <s> --harness <h> [--issue <n>]` (QA takes no `--harness`; a build needs `--issue <n>`, to read its Task size) appends these to the step's output file, and prints a line with the limits (and one more when a Task size was raised):

| Output    | Holds                                                          |
| --------- | -------------------------------------------------------------- |
| `flags`   | the Launcher's `--max-turns`, `--max-tokens`, `--scan-minutes` |
| `turns`   | the Stage's turn limit                                         |
| `minutes` | the Stage's minutes limit                                      |
| `tokens`  | the Stage's token limit                                        |
| `size`    | the build's Task size (a build only)                           |

Its exit codes: **0** the limits are read; **1** refused (a harness the proxy cannot front, a config or limit that is not valid, a build's Task size that cannot be read, or a failed read); **2** usage (a missing `--stage`, `--harness` or `GITHUB_REPOSITORY`, or a build with no `--issue`).

`stage-release --issue <n> --claim <nonce> --attempt <n> --stage <s>` posts the [release comment](#the-claims-release-comment), once per Claim, and takes:

- `--exit-code <n>` (every Stage but QA): the Launcher step's code, a whole number.
- `--launcher-code <n|none>`: the Launcher's own code, for the reason. Absent, the reason is not told; `none`, the Launcher gave no code.
- `--usage <file>`: the [usage file](#the-claims-release-comment) the Launcher wrote. A missing or malformed file is `tokens=unknown`.
- `--outcome <o>` (QA only, in place of `--exit-code`): the check's outcome. QA writes `tokens=0`.
- `--refused <refusal>`: a refusal of the closed list, for a Stage refused before its Launcher started. It makes the outcome `failed` with `tokens=0`; any other value is dropped, and QA ignores it.
- `--run-id orc-<nonce>`: the Orchestrate engine's run id, used for the run link only where the runner gives none.

Its exit codes: **0** the comment is posted, or this Claim's release is already on the issue; **1** it could not be written; **2** usage (a missing or invalid flag, or a comment that cannot be rendered).

## `max_resolutions`

A task in a busy repository can conflict again and again. `max_resolutions` in the factory config on the default branch caps the **successful** resolutions of one task (default 3). A value that is not a whole number of 1 or more keeps the default, and the sweep says why in its log. A failed resolution is an [Attempt](attempts.md), counted against `max_attempts` instead.

The count comes from the tracker: the task's resolve Claims released `done`, and those a pause released after they had pushed, unless CI failed on that head. Once it reaches the limit, the next conflict starts no resolve Stage. The sweep posts a [Decision Request of kind `resolutions`](decisions.md#the-resolutions-request) and moves the task to `factory:needs-decision`. Answering it and re-queuing the task, or a restart, starts the count again.

## Task size and the build's cap

The Plan header's `size` (`s`, `m` or `l`) picks the build's row of `limits.build`: its turns, minutes and token cap. The size is read from the **latest valid plan comment of the engine's**, by the same check the sweep uses, so a plan that is not valid, or comment text of anyone else's, never sets it.

A size is raised only by a person. An answer that reads `size: m` or `size: l` (after the `A<n>:` it answers), or that is [the number of an option](decisions.md) that reads so, to a Decision Request that follows the latest plan raises the size when it is larger than the plan's; a smaller one changes nothing. Only a reply from a user with write access counts, as everywhere in [decisions](decisions.md). The planner's own words, the builder's output and a plan older than the answer never raise it. `stage-limits` prints `Task size raised to l by A1.` when an answer did.

## The Claim's release comment

Each Stage's trusted step writes one comment when its run ends, once per Claim:

```text
<!-- factory:release v=1 claim=<nonce> stage=<s> attempt=<n> outcome=<o> tokens=<n|unknown> -->
Factory release: build stage, attempt 2, outcome stopped:tokens, 2000000 tokens.
```

A run that did not end `done` adds up to two more lines under the sentence, and a `done` run adds only the second:

```text
Reason: a tokens limit stopped the run.
Run: https://github.com/<owner>/<repo>/actions/runs/<id>/attempts/<n>
```

A [refused Stage](pause.md#a-stage-refused-before-it-starts)'s release reads as a refusal:

```text
<!-- factory:release v=1 claim=<nonce> stage=security attempt=1 outcome=failed tokens=0 -->
Factory release: security stage, attempt 1, refused before it started, 0 tokens.
Reason: the Stage was refused before the Launcher started.
Run: https://github.com/<owner>/<repo>/actions/runs/<id>/attempts/<n>
Refused: advisories-token
```

Its marker keeps `outcome=failed` for compatibility: a reader drops a release whose outcome it does not know, and with it the refusal and the `tokens=0`. Read the refusal from the `Refused:` line, not from the outcome. `outcome=failed` there uses no Attempt.

The marker line and the `Refused:` line are read back; nothing else is. Older and newer releases parse each other's comments, and the marker is byte for byte what it was.

- `outcome` is `done` (the Launcher exited 0), `failed`, `error`, or `stopped:turns | stopped:minutes | stopped:tokens`.
- `tokens` is the model proxy's total, from the Launcher's usage file. A run with a complete [Token split](budget.md#the-token-split) carries it on the second marker line ([markers](markers.md)). The Daily cap uses the total on the first line. A missing or malformed file writes `tokens=unknown`, which a reader counts at the Stage's full cap, so tampering can only cost budget ([spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500), story 78). A Stage [refused before it starts](pause.md#a-stage-refused-before-it-starts) never ran the Launcher, so its release writes `tokens=0` and the marker's outcome `failed`, whatever the exit code and usage file say, and nothing is charged against the [Daily cap](budget.md), whatever the Stage; a value outside the closed list is dropped and the release keeps `unknown`.
- A refused Stage's release adds one more line, `Refused: <value>` (a value of the closed list in `cli/src/factory/checks/refusal.mjs`), after `Reason:` and `Run:`. The marker line is therefore no longer the only line read back: the sweep reads `Refused:` for a plan or build Stage (which has no Stage check) and pauses the task. Older readers read the marker line alone and ignore the extra line, and a newer reader of an older comment finds none, so the two parse each other's comments.

**The reason** is one sentence from a closed list in `release.mjs`, chosen from trusted values only: a refusal of the closed list in `checks/refusal.mjs` (`--refused`), which comes first, else the Launcher's exit code (or its absence) and its usage file. No text from a run, a log, a pull request or an agent is ever written.

| Key             | The sentence printed                                       | Where it is printed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no-code`       | the Stage ended before the Launcher reported an exit code. | The Workflow Callers when `stage_code` is empty and no refusal was given (a refused run reads `refused`), which also covers a lost runner, a kill or the job timeout (the reusables write it only after the Launcher returns, so the release cannot tell these apart and says only what it knows). The engine's plan, build, review, security and resolve Stages when they stop before the Launcher is called with no refusal of the closed list (refused settings, a limits refusal, no valid plan, a failed checkout). |
| `agent-failed`  | the agent's run failed.                                    | A non-zero Launcher exit that names no limit: the Workflow Callers, and the engine's plan, build, review, security and resolve Stages. The Launcher's own refusals (a missing credential) exit non-zero too, and read the same.                                                                                                                                                                                                                                                                                          |
| `limit-turns`   | a turns limit stopped the run.                             | The Launcher exited 3 and its usage file names the limit, and the marker's outcome is `stopped:<limit>` too: the Workflow Callers, and the engine's plan, build and resolve Stages.                                                                                                                                                                                                                                                                                                                                      |
| `limit-minutes` | a minutes limit stopped the run.                           | The Launcher exited 3 and its usage file names the limit, and the marker's outcome is `stopped:<limit>` too: the Workflow Callers, and the engine's plan, build and resolve Stages.                                                                                                                                                                                                                                                                                                                                      |
| `limit-tokens`  | a tokens limit stopped the run.                            | The Launcher exited 3 and its usage file names the limit, and the marker's outcome is `stopped:<limit>` too: the Workflow Callers, and the engine's plan, build and resolve Stages.                                                                                                                                                                                                                                                                                                                                      |
| `no-result`     | the run finished without a result.                         | The engine's build Stage only: the Chief of Staff exited 0 and left no result.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `refused`       | the Stage was refused before the Launcher started.         | Every Stage but QA, on both engines, when the release step is given a refusal of the closed list (`--refused`). It replaces any other reason, and the `Refused:` line names the refusal.                                                                                                                                                                                                                                                                                                                                 |

The reason always agrees with the marker's `outcome`, which is the run's view. It is not the Claim's `released=`, the sweep's view: `released=done` means the Stage answered, a hold included, so a held security audit is `released=done` beside `outcome=failed`. The two are separate records on purpose ([attempts](attempts.md#the-claim-carries-the-count)). The engine's review and security Stages write `outcome=failed` for any run whose Stage check did not pass, so a limit that stopped one prints no reason there (and no `no-result`); a Launcher that exited 0 on those Stages prints none either. They print `refused` for a refusal of the closed list, `no-code` when they stop before the Launcher is called for any other cause, and `agent-failed` for any other non-zero exit.

A release with no reason is a `done` run, a QA release (no agent runs), a run whose Launcher code the release step does not know (unless it was refused), and a Launcher that exited 0 but whose Stage failed for a cause the engine cannot name (a held audit, an unpublished review, a gate that failed). A security release gets the same classes and says nothing of findings, counts or severity ([security](security.md)).

**The run link** names the run to open. A Workflow-engine release links `<server>/<repo>/actions/runs/<id>/attempts/<n>`, built from the runner's own `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`, never from an input; a value that is not plain leaves the link out. An Orchestrate-engine release has no Actions run, so it says `Run: orc-<claim>`, the run id its Run Record and run folder use.

The format is a pure function, `cli/src/factory/claims/release.mjs`, with fixtures in `scripts/fixtures/factory/release/`. The comment is a separate comment beside the Claim, not an edit of the Claim marker, so the sweep's `released=<reason>` edit and this record never overwrite each other.

The Launcher writes `{"tokens": <n>, "stopped": "turns" | "tokens" | "minutes" | null}` to the file passed to `agent-kit stage --usage`. The file has mode 0600 and is written even under the public-log rule. When the proxy can attribute the full total by token kind, the file adds `"credential"` and the [Token split](budget.md#the-token-split). A single-model run adds `"model"` and `"split"` at the top level. A multi-model run adds a `"models"` array of `{"model": "<id>", "split": {…}}` entries. In both forms the counts sum to `tokens`. The file keeps just the total and stop reason when attribution is incomplete, a reservation substitutes for reported usage, or the provider counts only a total (Gemini). A harness the proxy cannot front writes no usage file.

Where it is written: each Caller has a `release` job that runs no agent, holds `contents: read` and `issues: write`, and reads the reusable's `stage_code` and `stage_usage` outputs. The resolve Caller also reads the reusable's `ending`, and releases `failed` a run that ended well but neither pushed nor asked a person. The build Caller also reads `factory_ending`: a build whose diff left its Allowed paths ran to the end but did not pass, so it is released `failed` (with no reason: the Launcher's code is not passed). A Caller passes `--exit-code 1 --launcher-code none` when the reusable gave no `stage_code`, and `--launcher-code <code>` beside the code otherwise. A Caller copied before this change keeps today's two-line comment, with the run link added and no reason, until its release step is updated; an older `sweep.mjs` ignores the new flags, so a new Caller is safe with it.

## A harness the proxy cannot front

A Factory Stage runs only on a harness whose model traffic the model proxy can front, so every Stage's tokens are counted and capped. `stage-limits` refuses any other before the agent starts, with a named reason. Cursor CLI is the one built-in harness refused: its requests go through Cursor's own backend and its key would sit in the sandbox. A Custom harness names a provider profile, which the proxy fronts. The list is in `cli/src/factory/limits/harness.mjs`, and a test holds it equal to the adapters.

## QA: in shape only

The sweep starts QA from `factory:checking` under a `qa` Claim that lasts `limits.qa.minutes` plus the grace ([qa](qa.md#how-the-sweep-starts-qa)).

No QA agent exists ([qa](qa.md)): QA declares the verdict and runs no agent, so there is no Launcher run to bound. The Launcher run lands with a later QA that runs one. Until then both engines read and check `limits.qa` (`stage-limits --stage qa`, no harness) after `qa-target` and before `qa-start` — the Orchestrate engine also releases the Claim `error` at once when `stage-limits` refuses — and write the same release comment with `tokens=0` and the outcome from the Stage check (`success` is `done`, `failure` is `failed`, anything else `error`).

## Known limits of this slice

- **A Factory run needs the Factory's own release.** The reusables install the published `@mnaimfaizy/agent-kit@1.0.0-beta.21`, whose `agent-kit stage` takes `--usage`, so tokens are recorded. A reusable pinned at an earlier tag stops at the Launcher's usage error. Non-factory runs pass no new flag and are unchanged. Inside Agent-kit's own repository, runs of the trusted commit's CLI see the flag at once.
- The Daily cap sums `tokens` today ([the Daily cap](budget.md)); Run Records and `factory report` read them too.
- A Stage that ends before its trusted step runs leaves no release comment; its Claim expires and counts as an Attempt, as before.
- A Task size raise is read from the latest answered request that follows the plan; a person who wants to raise it writes the answer `size: m` or `size: l`, or the number of an option that says so, to a request the Factory posted.

## Where it lives

| Part                                 | File                                                                                                                                                                                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The release comment, a pure function | `cli/src/factory/claims/release.mjs`                                                                                                                                                                                                                              |
| `stage-limits` and `stage-release`   | `cli/src/factory/claims/command.mjs`, bundled into `.github/agent-factory/sweep.mjs`                                                                                                                                                                              |
| Limits and Task size                 | `cli/src/factory/limits/limits.mjs`                                                                                                                                                                                                                               |
| The harness check                    | `cli/src/factory/limits/harness.mjs`                                                                                                                                                                                                                              |
| `max_resolutions`                    | `cli/src/factory/sweep/knobs.mjs` (read), `sweep-core.mjs` (counted)                                                                                                                                                                                              |
| A stopped run counts as an Attempt   | `cli/src/factory/sweep/sweep-core.mjs`                                                                                                                                                                                                                            |
| The Launcher's usage file            | `cli/src/stage.mjs`, `cli/src/cli.mjs` (`--usage`)                                                                                                                                                                                                                |
| Tests                                | `scripts/factory-limits.static.test.mjs`, `scripts/factory-limits-workflow-contract.test.py`, `scripts/cli-stage-usage.int.test.mjs`, the fixtures under `scripts/fixtures/factory/release/` and `.../sweep/reviewing-with-a-stopped-run-counts-one-attempt.json` |

## CI recovery

An unattended [CI recovery](../design/ci-recovery.md) operation has its own time, turn and token caps by kind, the `RECOVERY_LIMITS` rows in `cli/src/ci-recovery/budget.mjs`, not the `limits.<stage>` rows above. `cli/src/ci-recovery/isolate.mjs` enforces them: the wall clock kills the command, the turn cap and the measured token cap stop the loop, and a stopped run settles its reservation ([budget](budget.md#ci-recovery)). How the agent is kept away from credentials and the network is in the [security model](../security-model.md#ci-recovery-isolation). Nothing calls it yet, so no installation changes and no automation starts.
