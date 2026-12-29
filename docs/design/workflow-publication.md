# Workflow publication

**Built in part, dormant.** This page describes how a security audit that a GitHub workflow starts can hand over its result for Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3) without showing how it ended. The [Start proof](#the-start-proof), the [sealed audit](#the-sealed-audit) and the [workflow](#the-workflow) are built. **Not built** are the Dispatcher's start record and the reader of a run ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)). The build's stage is `dormant`, so [Reporting eligibility](reporting-eligibility.md) refuses every confidential run, with a valid proof too. No Caller, example, `init`, `factory setup` or `doctor` uses any of this, and no Consumer without a confidential policy sees a difference. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## The Start proof

GitHub signs an identity token for a job with `id-token: write` ([OpenID Connect reference](https://docs.github.com/en/actions/reference/security/oidc)). `cli/src/security/start-proof.mjs` checks one for one audit. It uses Node built-ins only, and every condition must hold:

- **Audience.** `agent-kit-start:v1:sha256:<hex>`, the SHA-256 of these lines, each ended by a line feed: `v1`, the repository's id, the issue, the Claim's nonce, `pr`, the head, the base. A part outside its fixed form gives no audience.
- **Signature.** `RS256`, with the one key of the token's `kid` in the list at `https://token.actions.githubusercontent.com/.well-known/jwks`. The list is read with a time limit and a size limit, and a redirect is a failure.
- **Fields.** The issuer; `repository_id`; `event_name` `workflow_dispatch`; `ref_type` `branch`, with `ref`, and the ref in `workflow_ref`, the default branch; the calling file `.github/workflows/factory-security.yml` of this repository; the called file `.github/workflows/security-confidential-reusable.yml` in `mnaimfaizy/agent-kit`; `job_workflow_sha`, 40 lower-case hex digits; `run_id` and `run_attempt`, equal to the job's own; `run_attempt` `1`.
- **Time.** `nbf` and `iat` at most 60 seconds ahead of the clock, and now before `exp`.

The job's own values come from `GITHUB_REPOSITORY_ID`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`, and the default branch from `repository.default_branch` in the file `GITHUB_EVENT_PATH` names. They only narrow what passes: none of them can make a run a workflow's.

A key that is missing, repeated or unreadable, an answer that cannot be read, a field given twice and a field of another type are refusals. A refusal is one id of a fixed list and never holds a value of the token.

**What it shows.** Which workflow file started the audit, at which commit, in which run. It does not show who dispatched that workflow.

### `agent-kit security start-check`

Internal; the [workflow](#the-workflow)'s `audit` job runs it. It takes `--token-file`, `--issue`, `--claim`, `--head` and `--base`, all required, and prints `security start-check: proven`, exit 0, or `security start-check: refused <reason>`, exit 20. A usage error is exit 2. It leaves the token's file in place, because the Launcher reads it later.

### The token's file

The file holds the token and nothing else, with **no line feed** at its end: a file with one is refused as malformed. Whatever writes it must write it that way, for example with `printf '%s'`. It is a regular file, not a link.

## The sealed audit

`agent-kit stage audit` takes seven options that go together. One of them without the others is a usage error, and no other Stage and no Deep scan takes any.

| Option               | What it names                                                              |
| -------------------- | -------------------------------------------------------------------------- |
| `--start-token-file` | the [token's file](#the-tokens-file), which the Launcher deletes           |
| `--issue`            | the Factory issue                                                          |
| `--claim`            | the Claim's nonce                                                          |
| `--base`             | the pull request's base, a full commit id. The head is the checked-out one |
| `--age`              | the pinned [age binary](audit-transfer.md#the-tool), an absolute real path |
| `--sealed`           | a new file for the ciphertext                                              |
| `--handover`         | a new file for the [hand-over](#the-hand-over-file)                        |

With them `--trusted-ref` is required, and `--result`, `--transcript`, `--error-log`, `--bundle`, `--usage` and `--untracked` are usage errors: the audit writes nothing but its two files, and it audits exactly the head that the proof names.

The order before anything starts:

1. The token's file is read and deleted, before any other command and before the other options are checked, so a usage error that the Launcher finds, exit 2, leaves no file behind. The command line is parsed before the Launcher starts: an unknown option, an option that `stage` does not take, an option without its value, and no Stage name or more than one are exit 2 too, and there **the token's file stays**. So does a file that cannot be deleted, which fails the proof in step 3. Whatever wrote it must remove it.
2. The options, both output paths and the age binary are checked. A failure ends as it does on any audit, exit 1 or 2.
3. The Start proof is checked for the checked-out commit. Here alone the token may have expired, if its `iat` is at most 15 minutes old, since the steps between prepare the sandbox. A failure, or a file that was missing or could not be read or deleted, is `REFUSED  reporting eligibility: start-unproven`, exit 20.
4. Reporting eligibility is asked once, with the proof. Only a proof that passed makes the kind `workflow`; no option, argument or environment value names it. `run.source` is then the token's `repository_id` and `kit.commit` its `job_workflow_sha`. Every answer but `admitted` stops the run with exit 20, also `not-in-force`: with a token file a run never goes on as a person's, nor as a Private audit.

## Once admitted

`cli/src/security/sealed-run.mjs` runs the rest. An admitted audit has two results only: it **ended**, exit 0, or it was **interrupted**, exit 130 or 143. It never exits 1, 2, 3 or 20.

**What it prints.** The lines before admission, which depend on the options alone, and then two fixed lines: one when it starts, one when it ended. `SEALED_LINES` lists them. Everything else the Launcher, the sandbox and the tear-down say goes nowhere, so a line that someone adds to them stays hidden without a change here. The text of an error reaches no stream either, also when nothing caught it. Nothing more is written to the run summary. A stream that nobody reads any more changes neither the exit code nor what is printed, but if it fails while the audit still runs, that is an error nobody caught: the audit ends as a failed run.

**The private folder** holds the transcript and the error output. It is made after admission with mode `0700`, and removed after the seal, however the run ended. The Launcher never writes the report to a file unsealed: it keeps it in memory, gives it to age on its standard input, and writes the ciphertext. Nothing says so if the folder cannot be removed, because that would be one more line.

**An interruption.** The Launcher holds its own handlers for `SIGINT` and `SIGTERM` from admission until the folder is gone. An interruption at any moment in between removes the sandbox, the folder and an output file already written, and prints one fixed line. A run that is killed (`SIGKILL`) can clean up nothing.

**An error nobody caught** ends the audit as a failed run, whenever it comes: during the audit, the tear-down, the seal, or between the two files. What was built before it is built again, and a ciphertext already written is removed first, so the two files always say the same. **The last check is right before the hand-over is written, in the same turn.** An error after it no longer counts, and shows nowhere: the handler for it stays until the process ends, also for a last line that cannot be printed.

### The endings

The first row that fits counts:

| Order | How the admitted run ended                                                                | `completion` in the envelope | What is sealed     | Word              |
| ----- | ----------------------------------------------------------------------------------------- | ---------------------------- | ------------------ | ----------------- |
| 1     | `SIGINT` or `SIGTERM`                                                                     | none                         | nothing, no file   | none              |
| 2     | a limit, also with exit 0                                                                 | `stopped`, with the limit    | the incomplete run | `incomplete`      |
| 3     | a tear-down that failed, or a report that holds the model credential                      | `failed`, with `1`           | the incomplete run | `incomplete`      |
| 4     | another exit code of the agent step                                                       | `failed`, with the code      | the incomplete run | `incomplete`      |
| 5     | no exit code, a failed setup, an unexpected error                                         | `failed`, with `1`           | the incomplete run | `incomplete`      |
| 6     | exit 0, and no report or an empty one                                                     | `no-report`                  | the incomplete run | `incomplete`      |
| 7     | exit 0, and a report that is there but did not come out: too large, or not a regular file | none, since no envelope fits | nothing            | `incomplete`      |
| 8     | exit 0, and a report that the [payload](audit-payload.md) refuses                         | `completed`                  | nothing            | `incomplete`      |
| 9     | exit 0, and a report that the payload accepts                                             | `completed`                  | the payload        | `clean` or `held` |

- A tear-down that failed counts as row 3 only when the sandbox's run reports it. It does not when an error nobody caught stopped the audit's steps, since that run ends as stopped by a signal: the next rows decide then, with the agent's own exit code first. The word is `incomplete` either way.
- `clean` means that no finding's `introduced` is `yes` or `unsure`, as a `pr` audit is judged under Private delivery.
- The envelope of a run that did not complete has `input` when the host read a report that is not empty, over the bytes as they came out.
- The seal comes after the tear-down, with the active key of the policy the run was admitted under. If it fails or is refused, nothing is sealed and the word is `incomplete`.
- The [Execution identity](audit-delivery.md)'s `execution` is `workflow:<repository id>:<run id>`. A repeated attempt has no proof, so a run has one execution.
- If an output file cannot be written, what was written of both is removed. The lines and the exit code stay the same.

### The hand-over file

Both files are new and have mode `0600`. The hand-over is one line of JSON with exactly these fields:

| Field        | What it holds                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `ciphertext` | `{ "size", "sha256" }` of the ciphertext, or `"none"`                                                           |
| `expires_at` | epoch milliseconds: the moment of the seal plus 72 hours, until a version of the policy sets the window         |
| `usage`      | `tokens`; `stopped`; `model`; `split`, with `input`, `cache_write`, `cache_read` and `output`; and `credential` |
| `word`       | `clean`, `held` or `incomplete`                                                                                 |

`usage` has the same form for every ending. `stopped` is always `null`: a limit shows only in the sealed subject and in the word. Before the model proxy starts, the counts are `0`. A number that nobody counted, or a split that does not add up to `tokens`, is `null`. With more than one model `model` is `null` and the split is the sum. `credential` is the kind, `api-key` or `subscription`.

The word is not for a log. It says how an audit ended, so whatever reads the file must keep it to itself until the result is delivered.

## The workflow

`.github/workflows/security-confidential-reusable.yml` is called with `workflow_call` alone and grants no right at its top. It audits exactly the head and the base it is given, and looks up no other. Its inputs and secrets are in the [workflow reference](../reference.md#confidential-security-audit). The **trusted commit** is `github.sha`, the default branch's commit the run started from. Every job runs on `ubuntu-latest`.

| Job       | Rights            | Runs when                                                                                                                       | What it does                                                                                            |
| --------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `start`   | `id-token: write` | the first attempt                                                                                                               | checks the form of every input, asks for the identity token and locks it. No checkout and no install    |
| `audit`   | `contents: read`  | the first attempt, after `start` succeeded                                                                                      | checks the Start proof, runs the [sealed audit](#the-sealed-audit) and uploads the ciphertext           |
| `publish` | `contents: read`  | the first attempt, after `start` succeeded, also after a cancel, unless `audit` was skipped, was refused or never got to launch | writes the Execution facts and calls the [publisher](confidential-publisher.md). No pull request's file |
| `result`  | none              | always                                                                                                                          | gives the [result](#the-result), and fails on any other attempt                                         |

A repeated attempt has no Start proof, so repeating all jobs or the failed ones recovers nothing. Its `result` can be empty although the first attempt executed an audit: `result` then prints that the first attempt says what happened.

**Who holds which secret.** No other step has any of them, in any form.

| Secret                                | The steps that hold it                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| `AGENT_KIT_START_KEY`                 | the one that locks the token, in `start`, and the one that unlocks it, in `audit` |
| the model credentials                 | the Launcher's, in `audit`                                                        |
| `AGENT_KIT_REPORTING_APP_PRIVATE_KEY` | the one that mints the App's token, in `publish`                                  |
| `AGENT_KIT_TRANSFER_IDENTITIES`       | the publisher's, in `publish`, which also gets the App's token                    |

All are declared `required: false`, and a job stops without what it needs. The Factory's own App key is no secret of this workflow. No step writes a comment, a label or a commit status, files an advisory, sends an email, or uploads a report, a transcript or a log.

**The environment.** `publish` runs in `agent-kit-reporting`, which holds the App's key and the transfer identities. **A Consumer must create it, and limit it to the default branch, before the first run.** GitHub documents that a job which names an environment that does not exist creates it, without any protection ([managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)); that was not tested here. Nothing in this workflow can tell such an environment from a protected one.

### The hand-over of the token

GitHub does not pass on a job output that it takes for a secret ([workflow commands](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands)). So the token crosses from `start` to `audit` locked, with `openssl enc -aes-256-cbc -pbkdf2` and a random salt, as one line of base64. The key is `AGENT_KIT_START_KEY`, exactly 64 characters of `0-9` and `a-f`, which `start` checks before it asks for a token. The lock only keeps the token from people who read the log, since every workflow of the repository can use the secret. It does not show a change: the proof's signature does.

`start` masks the token before anything uses it, and prints no answer of a failed request. In `audit` the token is only [its file](#the-tokens-file), which a step that always runs removes as well.

### The order in `audit`

1. Check out the trusted commit and install the pinned CLI, with no secret in reach.
2. Unlock the token and run `security start-check`. **Nothing of the pull request is fetched before it passed.**
3. Check out the head with its history, and stop unless the head, the base and a common commit are there.
4. Restore the trusted files from the trusted commit, and build the brief. The brief step and the gVisor step below are the [security audit](../security-audit.md) workflow's own, and so is the restore but for the commit it reads from.
5. Install gVisor and age, each checked against its pin.
6. Run the Launcher, read the hand-over in one piece, and upload the ciphertext, kept for 4 days.

**`phase`** is the output that says whether an audit may have been executed. The first step sets `preparing`, and the step right before the Launcher `launching`. The Launcher's step sets `preparing` again for exit 1, 2 and 20, which the Launcher gives only before admission. Any other end leaves `launching`, and that counts as an execution, as does a lost job that left no `phase`.

### What `publish` does

It checks out the default branch, installs the CLI and age before any step reads a secret, and keeps the [install rules for a publication job](cli-resolver.md#the-install-rules-for-a-publication-job).

**This install is not verified.** In ordinary pin mode there is no accepted Publication record to check the package against, so while the path is dormant it departs from [ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 6. The profile may not be qualified without the verifier's `check` before the first secret and after the call.

**The [Execution facts](confidential-publisher.md#the-execution-facts)** are written once, by one step, and uploaded before the call, kept for 4 days. They hold no finding, word or secret.

- `destination` and `key` come from the policy at the trusted commit. If that commit has no valid confidential policy, or one without an active key, no run could have been admitted: the output `no_execution` is `true`, no facts are written, and the job fails. A policy that could not be read is not such a case, and leaves `no_execution` empty.
- The step reads the policy with `jq`, because it may not run the CLI. It never refuses a policy that the CLI accepts, but for the missing active key. It can accept one that the CLI refuses, and then the publisher refuses the call, unless the default branch's policy has been corrected since; such a run may get a record although it was never admitted.
- `handover` is `transfer` whenever `audit` gave a size and a digest, also when the file cannot be fetched. The publisher then refuses it, writes nothing, and a person decides.
- `usage` is `unknown` when `audit` gave no token count.

**The call.** The App's token is minted right before it, for the one destination repository, with `contents: write`, `issues: write` and `administration: read`. The App's client id and the destination's owner and name are inputs that nobody trusts: the publisher checks the id of the repository it reaches. `--policy-file` is the default branch's current policy, and `--not-after` the hand-over's `expires_at`, or 72 hours from now without one. The Checkpoint folder is gone with the job. `delivered` is `true` only for exit 0 with a receipt, and the job fails otherwise. The receipt is no output, artifact or log line.

### The result

| Output        | What it holds                                                                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result`      | the first that fits: empty when no audit was executed; `undelivered` when there is no receipt; `incomplete` when `audit` did not succeed; else the hand-over's word, `clean`, `held` or `incomplete` |
| `refused`     | `reporting-eligibility` when `start` failed, or `start-check` or the Launcher refused; else empty                                                                                                    |
| `stage_code`  | `0` for each admitted run that ended; else empty                                                                                                                                                     |
| `stage_usage` | the hand-over's `usage`; else empty                                                                                                                                                                  |

The call succeeds only when `start`, `audit` and `publish` succeeded, the report is delivered and the word is `clean`. A delivered `held` fails it on purpose, so whoever calls the workflow reads `result` also when the call failed.

**No ending shows before delivery.** GitHub shows a step's environment in the log. So the word is read in one step only, which runs when `delivered` is `true`, and no other step's name, condition or environment depends on it.

**Debug logging stops the workflow.** With `ACTIONS_STEP_DEBUG` the runner writes each step's outputs into the log, the word among them. So `start` and `audit` stop in their first step when `RUNNER_DEBUG` is `1`.

**So does the runner's diagnostic logging.** With `ACTIONS_RUNNER_DEBUG` the runner uploads a log of its own when a job ends. It holds all that the job was given, which for `publish` and `result` includes the word. The two steps read the variable of that name and stop for any value but `false`. The workflow has three blind spots here:

- It cannot see the setting when it is stored as a secret. **A Consumer must not have a secret `ACTIONS_RUNNER_DEBUG`.**
- It does not notice a variable that is turned on after `audit` has started.
- It checks neither setting again on a repeated attempt, where `result` is still given the first attempt's word. **Nobody may re-run an undelivered run with debug logging on**, by the variable or by the box that GitHub offers on a re-run.

### The time limits

| Job       | Minutes | Why                                                                                                                                  |
| --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `start`   | 5       | one request, with two retries                                                                                                        |
| `audit`   | 70      | as the security audit's job: 10 for the sandbox's setup, at most 45 of audit, and the rest for the installs, the seal and the upload |
| `publish` | 20      | the installs, and the publisher's requests                                                                                           |
| `result`  | 5       | two short scripts                                                                                                                    |

`start` refuses `factory_flags` with more than 45 scan minutes, the Factory's default, because a longer audit does not fit in the job.

## What it does not hide

- **That nothing was sealed.** A run with no ciphertext can be told from one with a ciphertext, by whoever sees the files, and that means `incomplete`.
- **How long the audit took, and how many tokens it used.**
- **The workflow's inputs,** to whoever can read the run: the destination's owner and name and the App's client id are among them.
- **The Execution facts,** to the same readers: an artifact for 4 days, with the destination's id, the key's id and the token count. A step's environment shows the model, the token split and the kind of credential beside them.
- **A tear-down that failed.** Whoever can list what it left on the host sees that. In Docker that is containers, networks or images: they carry the label of the Launcher's sandboxes and an expiry, and the next run in Docker on that host removes the expired ones. With Docker Sandboxes (`sbx`) it is the sandbox, its network rules, its template or the Docker image the template was made from. These have no expiry, and no later run removes them.

## What only GitHub can show

The suites run the workflow's scripts and conditions against stand-ins. They cannot show these points:

| What has to hold                                                                                                                                                                  | What goes wrong if it does not                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A secret of an environment reaches a job of a reusable workflow                                                                                                                   | `publish` has no App key, and every audit ends `undelivered`                                   |
| `RUNNER_TEMP` and the folders above it pass the folder rules of [age](audit-transfer.md#the-tool) and of the [Checkpoint folder](confidential-publisher.md#the-checkpoint-folder) | The Launcher stops before the audit, or the publisher refuses and the audit ends `undelivered` |
| A cancelled or lost job still gives the outputs of the steps that ended                                                                                                           | An audit that never launched gets a record, or a sealed report is recorded as not handed over  |
| `publish` runs its ordinary steps after a cancel, although their default condition is `success()`                                                                                 | An audit that ran gets no record. `result` still says `undelivered`                            |
| No log shows the value of a job's output                                                                                                                                          | The word shows before delivery                                                                 |
| `RUNNER_DEBUG` is `1` whenever the runner prints outputs                                                                                                                          | The word shows before delivery                                                                 |
| `vars.ACTIONS_RUNNER_DEBUG` gives the called workflow the value that turns on the diagnostic log                                                                                  | The word is in a log that is uploaded, before delivery                                         |
| The locked token arrives, with this lock and this length                                                                                                                          | Every run stops at the unlock, before the audit                                                |
| `start-check` comes in time on a normal day: the token lives five minutes                                                                                                         | Runs are refused before the audit                                                              |

## Tests

- `scripts/start-proof.test.mjs`, `scripts/start-proof-command.int.test.mjs`, `scripts/start-proof.static.test.mjs`: each condition of the proof broken alone, the command, and who may import the module.
- `scripts/audit-gate-proof.int.test.mjs`: what the proof changes in the gate.
- `scripts/audit-sealed-start.int.test.mjs`: the options, the token's file, and that everything but an admitted run starts nothing.
- `scripts/audit-sealed-endings.int.test.mjs`: every row of the table but the interruption through the whole Launcher, compared with each other (row 3 with a failed tear-down), each refusal of the seal, the files, and, apart from them, an interruption at eight moments.
- `scripts/sealed-run.int.test.mjs`: the sealed run by itself: a report that holds the credential, and in a real process a signal, an uncaught error at each stage of the seal, and a stream nobody reads.
- `scripts/audit-sealed-age.int.test.mjs`: with the real pinned age, or skipped with the reason.
- `scripts/security-confidential-jobs.static.test.mjs`: the workflow's text: each job's rights, condition and limit, the order of its steps, who holds which secret, and the copied steps, with copies that break each rule.
- `scripts/security-confidential-start.int.test.mjs`, `scripts/start-proof-request.int.test.mjs`, `scripts/security-confidential-audit.int.test.mjs`: the scripts of `start` and `audit` as written: the inputs, the key, the token and its lock, the phases and the hand-over.
- `scripts/confidential-publisher-workflow.int.test.mjs`: the scripts of `publish`: the facts, the step's reading of a policy beside the CLI's, and the call.
- `scripts/security-confidential-table.int.test.mjs`: every combination of how the jobs can end, through the real scripts and conditions, against the rules written a second time by hand; and that runs with another word look the same until delivery.
- `scripts/reporting-eligibility-paths.static.test.mjs`: one gate call before any start, that only suites pass a gate or a stand-in for age, and that no module an admitted audit runs in writes to the process's own streams.
