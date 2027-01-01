# Workflow publication

**Built, dormant.** This page describes how a security audit that a GitHub workflow starts can hand over its result for Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3) without showing how it ended. All its parts are built: the [Start proof](#the-start-proof), the [sealed audit](#the-sealed-audit), the [workflow](#the-workflow), the [Start record](#the-start-record) and the [run reader](#the-run-reader) ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)). **Nothing depends on it:** No Caller uses the workflow. The reader's one caller is the [security evidence](security-evidence.md), which the sweep asks and the merge gate does not yet. The workflow installs only a release with a [Release approval](release-approval.md), and none exists, so every run of it would also stop at its install. The [check](release-approval.md#the-check-before-a-merge) that compares an approval before a merge is built, and no Consumer uses it. The build's stage is `dormant`, so [Reporting eligibility](reporting-eligibility.md) refuses every confidential run, with a valid proof too. No Caller, example, `init`, `factory setup` or `doctor` uses any of this. For a Consumer without a confidential policy nothing changes, but for one whose policy cannot be read: the sweep then [starts no security Stage](#when-no-security-stage-starts). A sweep by hand and the Orchestrate engine read the policy [over the API](security-evidence.md#the-reads-over-the-api), with one or two requests more in each sweep. Every Dispatcher run also shows the `record` job, skipped where there is nothing to record. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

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
| `receipt` | none              | `publish` gave `delivered`, also when it or an earlier job failed after that                                                    | nothing: its name is the [receipt](#the-receipt)                                                        |
| `result`  | none              | always                                                                                                                          | gives the [result](#the-result), and fails on any other attempt                                         |

A repeated attempt has no Start proof, so repeating all jobs or the failed ones recovers nothing. **Only the first attempt's answer counts.** The `result` of a repeat is empty when `start`, `audit` or `publish` is skipped in it, although the first attempt may have executed an audit and delivered its report. "Re-run failed jobs" skips `publish` when it, or a job before it, failed; when only `result` failed, as after a delivered `held`, it repeats `result` alone. A repeat never says `undelivered` because it skipped a job: it prints that the first attempt says what happened. A repeat of `result` alone finds what the first attempt's jobs left, and never gives `clean`.

**Who holds which secret.** No other step has any of them, in any form.

| Secret                                | The steps that hold it                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| `AGENT_KIT_START_KEY`                 | the one that locks the token, in `start`, and the one that unlocks it, in `audit` |
| the model credentials                 | the Launcher's, in `audit`                                                        |
| `AGENT_KIT_REPORTING_APP_PRIVATE_KEY` | the one that mints the App's token, in `publish`                                  |
| `AGENT_KIT_TRANSFER_IDENTITIES`       | the publisher's, in `publish`, which also gets the App's token                    |

All are declared `required: false`, and a job stops without what it needs. The Factory's own App key is no secret of this workflow. No step writes a comment, a label or a commit status, files an advisory, sends an email, or uploads a report, a transcript or a log.

**The environment.** `publish` runs in `agent-kit-reporting`, which holds the App's key and the transfer identities. **A Consumer must create it, and limit it to the default branch, before the first run.** GitHub documents that a job which names an environment that does not exist creates it, without any protection ([managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)); that was not tested here. Nothing in this workflow can tell such an environment from a protected one.

### The receipt

After a confirmed delivery the workflow hands the receipt's values to a reader in the name of a job, as the Dispatcher does for a [Start record](#the-start-record):

```text
factory-receipt <delivery> <destination> <confirmed>
```

The step that delivers the report reads the publisher's receipt file, checks the form of each of the three values, and writes them as outputs of `publish` with `delivered`. A file in any other form ends the step with the error for a missing receipt. No value is printed. The job `receipt` has `permissions: {}`, no secret and no environment, and its one step does nothing. The receipt's `execution` is not repeated, because the run itself gives it. The name shows the destination's numeric id and the time of the delivery to whoever can read the run, and nothing about the report.

### The hand-over of the token

GitHub does not pass on a job output that it takes for a secret ([workflow commands](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands)). So the token crosses from `start` to `audit` locked, with `openssl enc -aes-256-cbc -pbkdf2` and a random salt, as one line of base64. The key is `AGENT_KIT_START_KEY`, exactly 64 characters of `0-9` and `a-f`, which `start` checks before it asks for a token. The lock only keeps the token from people who read the log, since every workflow of the repository can use the secret. It does not show a change: the proof's signature does.

`start` masks the token before anything uses it, and prints no answer of a failed request. In `audit` the token is only [its file](#the-tokens-file), which a step that always runs removes as well.

### The order in `audit`

1. Check out the trusted commit and [install the approved CLI](#the-checks-of-the-cli), with no secret in reach.
2. Unlock the token and run `security start-check`. **Nothing of the pull request is fetched before it passed.**
3. Check out the head with its history, and stop unless the head, the base and a common commit are there.
4. Restore the trusted files from the trusted commit, and build the brief. The brief step and the gVisor step below are the [security audit](../security-audit.md) workflow's own, and so is the restore but for the commit it reads from.
5. Install gVisor and age, each checked against its pin.
6. Check the installed CLI again.
7. Run the Launcher, read the hand-over in one piece, and upload the ciphertext, kept for 4 days.
8. Check the installed CLI a last time, also after a failure or a cancel.

**`phase`** is the output that says whether an audit may have been executed. The first step sets `preparing`, and the step right before the Launcher `launching`. The check of the CLI comes before that step, so a check that fails there means that no audit was executed. The Launcher's step sets `preparing` again for exit 1, 2 and 20, which the Launcher gives only before admission. Any other end leaves `launching`, and that counts as an execution, as does a lost job that left no `phase`.

### The checks of the CLI

Both jobs install the CLI from an approval set and check the installed files twice after that ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)). The [resolver](cli-resolver.md#an-approved-release) writes all six texts.

| When, in order                                                       | In `audit`                                                       | In `publish`                           |
| -------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------- |
| The install, which verifies the archive and then the installed files | before the start key, and so before anything of the pull request | before any secret                      |
| The step `before`                                                    | right before the audit is marked as launching                    | right before the App's token is minted |
| The step `after`, the last one, with `always()`                      | after the audit and the upload                                   | after the delivery                     |

**In `audit` the install itself is the check that comes before the start key.** It ends with the verifier's look at the installed files, and the step that unlocks the token comes right after it. In both jobs, once the verifier has passed, the install step also runs the CLI once, with `--version`. That step is given no secret. The first separate check comes later, before the model credentials.

**A run without a set stops.** The install reads `.github/agent-kit/approved-release/` from the Git objects of the trusted commit, and from nowhere else: a set in the working tree, in an input or in a variable changes nothing. If there is none, or if it is not whole, withdrawn, or for another version than the workflow pins, the install refuses. This is before any secret of the job that installs, and no later step gets the path of a CLI. In the run, `start` has by then used the start key and asked for the identity token. The step `after` runs in such a job too and prints a second refusal; the first one says what is wrong. The refusals are on [the resolver's page](cli-resolver.md#the-refusals-of-an-approved-release).

**A run cannot see that the set is the published one.** That is compared before the merge, by a person or by the [check before a merge](release-approval.md#the-check-before-a-merge), `release-approval-check-reusable.yml`. The check is built, and no Consumer uses it.

**A check does not compare the pinned version again.** It reads the same commit as the install, which did.

**What a passed check does not show.** It reads the set, the verifier and the digests anew from the trusted commit and takes none of them from an earlier step. It still trusts the job: the checkout's Git folder, the tools on `PATH`, the environment that an earlier step can set for later ones, and the files in `$HOME`. A hostile process of the same user can change all of these. A check finds a change that is still there. It prevents none, and it does not see one that was undone.

**The three other jobs check nothing.** `start` asks for the identity token, and installs and runs no Kit package. `result` holds no secret, and installs and runs none either. `receipt` holds nothing and its one step does nothing.

### What `publish` does

It checks out the default branch, installs the approved CLI and age before any step reads a secret, and keeps the [install rules for a publication job](cli-resolver.md#the-install-rules-for-a-publication-job).

**The install is verified,** and [checked](#the-checks-of-the-cli) before the first secret and after the call, as [ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 6 asks. It says nothing about the text of the workflow itself, which comes from the same release.

**The [Execution facts](confidential-publisher.md#the-execution-facts)** are written once, by one step, and uploaded before the call, kept for 4 days. They hold no finding, word or secret.

- `destination` and `key` come from the policy at the trusted commit. If that commit has no valid confidential policy, or one without an active key, no run could have been admitted: the output `no_execution` is `true`, no facts are written, and the job fails. A policy that could not be read is not such a case, and leaves `no_execution` empty.
- The step reads the policy with `jq`, because it may not run the CLI. It never refuses a policy that the CLI accepts, but for the missing active key. It can accept one that the CLI refuses, and then the publisher refuses the call, unless the default branch's policy has been corrected since; such a run may get a record although it was never admitted.
- `handover` is `transfer` whenever `audit` gave a size and a digest, also when the file cannot be fetched. The publisher then refuses it, writes nothing, and a person decides.
- `usage` is `unknown` when `audit` gave no token count.

**The call.** The App's token is minted right before it, for the one destination repository, with `contents: write`, `issues: write`, `administration: read` and `repository-hooks: read` (Webhooks), the rights that [the destination's requests](confidential-destination.md#reads-and-permissions) need. The App itself must hold each of them, since GitHub gives a token no right that the App was not granted. The App's client id and the destination's owner and name are inputs that nobody trusts: the publisher checks the id of the repository it reaches. `--policy-file` is the default branch's current policy, and `--not-after` the hand-over's `expires_at`, or 72 hours from now without one. The Checkpoint folder is gone with the job. `delivered` is `true` only for exit 0 with a receipt, and the job fails otherwise. The receipt file is no artifact or log line. Its `delivery`, `destination` and `confirmed` are outputs of `publish`, and name the job [`receipt`](#the-receipt).

### The result

| Output        | What it holds                                                                                                                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result`      | the first that fits: empty when no audit was executed, or in a repeat that skips one of the three jobs; `undelivered` when there is no receipt; else `clean`, `held` or `incomplete`, by the table below |
| `refused`     | `reporting-eligibility` when `start` failed, or `start-check` or the Launcher refused; else empty                                                                                                        |
| `stage_code`  | `0` for each admitted run that ended; else empty                                                                                                                                                         |
| `stage_usage` | the hand-over's `usage`; else empty                                                                                                                                                                      |

The call succeeds only when `result` is `clean`: `start`, `audit` and `publish` succeeded, the last check of the CLI passed in both jobs, the report is delivered, the word is `clean`, and it is the first attempt. A delivered `held` fails it on purpose, so whoever calls the workflow reads `result` also when the call failed.

**No ending shows before delivery.** GitHub shows a step's environment in the log. So the word is read in one step only, which runs when `delivered` is `true`, and no other step's name, condition or environment depends on it.

**Debug logging stops the workflow.** With `ACTIONS_STEP_DEBUG` the runner writes each step's outputs into the log, the word among them. So `start` and `audit` stop in their first step when `RUNNER_DEBUG` is `1`.

**So does the runner's diagnostic logging.** With `ACTIONS_RUNNER_DEBUG` the runner uploads a log of its own when a job ends. It holds all that the job was given, which for `publish` and `result` includes the word. The two steps read the variable of that name and stop for any value but `false`. The workflow has three blind spots here:

- It cannot see the setting when it is stored as a secret. **A Consumer must not have a secret `ACTIONS_RUNNER_DEBUG`.**
- It does not notice a variable that is turned on after `audit` has started.
- It checks neither setting again on a repeated attempt, where `result` is still given the first attempt's word. **Nobody may re-run an undelivered run with debug logging on**, by the variable or by the box that GitHub offers on a re-run.

**The table.** Once the report is delivered, the first row that fits gives `result`:

| `result`     | When                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `incomplete` | `start` or `audit` did not succeed, or `audit`'s `package_checked` is not `true`, or the word is neither `clean` nor `held` |
| `held`       | the word is `held`                                                                                                          |
| `incomplete` | `publish` did not succeed, or its `package_checked` is not `true`, or this is not the first attempt                         |
| `clean`      | the word is `clean`                                                                                                         |

`package_checked` is an output of `audit` and of `publish`, `true` only when the last check of the job passed. Only the step that reads the word reads the two. So a failed check changes nothing that shows before the delivery, but for its own step, which fails however the audit ended.

**When only the check after the delivery failed,** the report is delivered, and the CLI that delivered it is not the approved one any more, or could not be checked. `result` is `incomplete` in place of `clean`, and `held` stays. A person then:

1. reads which step of `publish` failed first: `after` refuses as well when the job stopped or was cancelled before its install;
2. does not repeat the run, which recovers nothing and has no `result` of its own, and starts a new audit once the cause is known;
3. compares the report at the destination by hand with what the new audit finds, and does not take it as an audit that passed;
4. if the CLI was changed, replaces the keys that the job held: the App's key and the transfer identities.

When the check after the audit failed, `result` is `incomplete` whatever the word, and the same steps hold. The keys are then the model credentials and the start key.

### The time limits

| Job       | Minutes | Why                                                                                                                                  |
| --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `start`   | 5       | one request, with two retries                                                                                                        |
| `audit`   | 70      | as the security audit's job: 10 for the sandbox's setup, at most 45 of audit, and the rest for the installs, the seal and the upload |
| `publish` | 20      | the installs, and the publisher's requests                                                                                           |
| `result`  | 5       | two short scripts                                                                                                                    |
| `receipt` | 5       | one step that does nothing                                                                                                           |

`start` refuses `factory_flags` with more than 45 scan minutes, the Factory's default, because a longer audit does not fit in the job.

## The Start record

The Claim comment names the Dispatcher's run, but a comment does not prove who wrote it. GitHub keeps the list of a run's jobs. So where the reporting policy is confidential, the Dispatcher leaves a job for each security Stage it starts, and the job's name is the record:

```text
factory-start <claim> <run id> <head> <base>
```

- **The policy** is read by `cli/src/security/policy-at.mjs` and `cli/src/security/reporting-policy.mjs`, the same two modules the audit's own gate uses, from Git objects at the checkout's `HEAD`, and only with the Kill switch on. With no policy, or a private one, the sweep sends the same requests as without this feature.
- **The start.** Right before the Claim is written, the sweep reads the pull request once. It must be open, of this repository, and at the head the sweep judged. The pull request's `base.sha` goes on the Claim's [third line](security-evidence.md#the-claims-third-line), and that head and base go to the Caller as two more inputs, `head` and `base`. The dispatch names the ref in full and asks for the started run's id, with `X-GitHub-Api-Version: 2026-03-10`.
- **The list.** As soon as GitHub answers, and before the next request, the sweep writes the whole list so far to its job's output, `starts`. The list so far is meant to stand also when a later action or the whole sweep fails; that it still arrives then is one of the points that [only GitHub can show](#what-only-github-can-show).
- **The job.** `record`, in `factory-dispatcher-reusable.yml`, runs once for each entry, also after a failed sweep. It has `permissions: {}`, and its one step does nothing. Every part of its name is public already.
- **What counts.** The name alone is no proof that the Dispatcher wrote it. The reader does not rely on the list to hold only the run's own jobs, since it can also show a check run that another workflow added ([public discussion](https://github.com/orgs/community/discussions/14891)). It takes a job as a record only when the job [ran on a machine](#what-counts-as-a-success), is completed and ended in `success`.

The record is evidence about one start, not a store: the tracker stays the only state ([ADR 0037](../adr/0037-the-workflow-dispatcher-is-one-queued-sweep-over-the-tracker.md)). A start whose record is missing is not repaired, and the reader holds it.

### When no security Stage starts

The first of these that applies is written to the log as one notice, once in a sweep, and only when a security Stage would have started:

1. The policy cannot be read or is not valid. A Git command that fails counts as this too, also for a Consumer without a policy. For a sweep by hand and the Orchestrate engine an answer of GitHub that did not come counts as this.
2. The policy is confidential, and the workflow does not say that it has the `record` job: `AGENT_KIT_START_RECORDS` is not `1`. A newer bundle can meet an older workflow.
3. The sweep does not run where the reader looks: it must be the first attempt of the default branch's own `factory-dispatcher.yml`, woken by `issues`, `schedule` or `workflow_dispatch`. So a `pull_request` wake starts none, and a later sweep does.
4. `factory-security.yml` at the same commit does not declare the inputs `head` and `base`. **No Caller the Kit ships does today.**
5. There is no `GITHUB_OUTPUT` to write the list to.

In each case there is no Claim and no used Attempt, and the task's other Stages start as before. What such a task keeps is on [the Dispatcher's page](../factory/dispatcher.md#when-no-security-stage-starts). Four more things stop a single start or the rest of them, each with its own notice:

- The pull request cannot be read as above: that start alone does not happen, with no Claim.
- GitHub accepts a start and gives no run id: the run may exist, so it has no record and is not started again.
- The list cannot be written, or holds 256 records, the most jobs a matrix takes: no further security Stage starts in that sweep.
- A live security Claim of a task that is queued again is never resumed, since its record would stand in another run than the one the Claim names. The Claim expires as any other.

**A sweep by hand and the Orchestrate engine leave no Start record.** Neither runs in a Dispatcher workflow. Each reads the policy of the default branch [over the API](security-evidence.md#the-reads-over-the-api), once in a sweep and only with the Kill switch on. A sweep by hand starts no security Stage under a confidential policy, because its Claim could never be traced to a run. The [Orchestrate engine](../factory/orchestrate.md#the-security-stage-under-a-confidential-policy) writes the base on the Claim's third line, seals its own audit and hands it over on its own computer, without a Start proof ([Local publication](local-publication.md)). Its evidence has [a reader of its own](local-publication.md#the-evidence). This build refuses that audit too.

## The run reader

`cli/src/factory/security/workflow-run.mjs` holds `readWorkflowRun({ gh, wait, approvalAt }, input)`. It says whether the security run of one Claim is the one the Dispatcher started, unrepeated and alone, how it ended, and what its `receipt` job says. Its one caller is [Security evidence](security-evidence.md). It reads with `GET` only, keeps nothing and writes nothing.

`input` names the repository and its id, the default branch, the issue, the Claim and the revision. An input in another form throws before any request; whatever a Claim comment of this engine and Stage can hold is in its form, so an edited comment ends in an answer. Everything else ends in one of two answers: `{ state: "held", reason }`, with nothing more in it, or `{ state: "found", item, ended, result, receipt, commit }`.

**The approved commits** of the [workflow](#the-workflow) and of the Dispatcher's reusable are not inputs. `approvalAt(commit)` gives the `release_commit` of the [Release approval](release-approval.md) at the commit of the run that is judged, only once that commit is known to be in the default branch's history. So an audit under an approved version still counts after a later update. When it gives none the reason is `approval`, and when the read gave no answer it is `unread`; each at the row that needs it, 1 or 5.

The rows are read in this order, and the first that holds gives the reason. No later row is read then.

| Order | `reason`         | Held when                                                                                                                                                                                                                                                                                   |
| ----- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| –     | `unread`         | at any row: an answer that the row needs is missing, cut off or malformed, after three tries                                                                                                                                                                                                |
| 1, 5  | `approval`       | the [Release approval](release-approval.md) at the run's own commit gives no approved commit, asked only once that commit is known to be in the default branch's history                                                                                                                    |
| 1     | `dispatcher`     | the run the Claim names is not one of this repository's `factory-dispatcher.yml`, on the default branch by its name and by the history of its commit, woken by `issues`, `schedule` or `workflow_dispatch`, that called the Kit's reusable once at the approved commit                      |
| 2     | `start-record`   | the first attempt of that run does not have exactly one record for this Claim, from a job that [ran on a machine](#what-counts-as-a-success), is completed and ended in `success`; or the record does not hold a run id and the head and base of the revision                               |
| 3     | `record-missing` | GitHub has no run of that id                                                                                                                                                                                                                                                                |
| 4     | `caller`         | that run is not one of this repository's `factory-security.yml`, started by `workflow_dispatch`, with exactly the [title](#the-runs-title) of this Claim and this revision and an attempt number that is a safe integer, on the default branch by its name and by the history of its commit |
| 5     | `chain`          | it did not call the [workflow](#the-workflow) exactly once, at the approved commit                                                                                                                                                                                                          |
| 6     | `repeated`       | its attempt is not `1`                                                                                                                                                                                                                                                                      |
| 7     | `second-run`     | since the Dispatcher's run was created, another run of the same file has this Claim in its title, with or without commits in it, or a later one is for the same issue; or the list is not whole or has more than 1,000 runs                                                                 |
| 8     | `jobs`           | the run has ended, and its list of jobs is not whole, or does not hold `start`, `audit`, `publish` and `result` once each, ended, under one calling job. A `success` that [no machine ran](#what-counts-as-a-success) is left out first; every other entry counts                           |

What an answer that failed, is gone or is incomplete gives:

| Case                                                                                 | Rows 1 and 2                                                                      | Rows 3 to 6                       | Row 7        | Row 8             |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | --------------------------------- | ------------ | ----------------- |
| It fails or is malformed, three times                                                | `unread`                                                                          | `unread`                          | `unread`     | `unread`          |
| 404, which is an answer and is not tried again                                       | the Dispatcher's run: `dispatcher`; its first attempt or its jobs: `start-record` | the started run: `record-missing` | `unread`     | `unread`          |
| The entries, with those that no machine ran, are not the total, or the total changes | `unread`                                                                          | –                                 | `second-run` | `jobs`            |
| A total over 1,000                                                                   | as any other list                                                                 | –                                 | `second-run` | as any other list |
| The run itself is not in the list                                                    | –                                                                                 | –                                 | `unread`     | –                 |

An entry without a runner or without steps, or with either in another form, is no malformed answer: it is an entry that no machine ran. A 404 for the branch or for a comparison of commits is `unread`. A commit is in the default branch's history when GitHub's comparison with the branch's tip says `ahead` or `identical`. A name alone is not enough, because a tag can carry the branch's name.

**The item** is one `platform` item for [Execution authority](execution-authority.md). `head` and `base` are the record's, `key` is `workflow:<repository id>:<run id>`, and `implementation` is the workflow's commit. `completed` is `true` only when the run has ended, was not cancelled, did not end in `startup_failure`, and `start` and `audit` succeeded. `at` is the latest end of the four jobs, or the run's last update while it has not ended.

**`executed`** is `false` for an ended run whose `publish` job was skipped, which the workflow does only when no audit was executed, and `true` for any other ended run; a run that has not ended gives `null`. [Security evidence](security-evidence.md) counts a refusal under Confidential delivery only with `false`. A Caller that has to refuse a run before the confidential jobs can start must therefore refuse so that the run still lists the four jobs, with `publish` skipped. No such Caller exists yet.

**`ended`** says whether the run has ended. **`commit`** is the audit run's own commit. **`receipt`** is built from the name of the one job [`receipt`](#the-receipt) of an ended run that [ran on a machine](#what-counts-as-a-success), ended in `success` and stands under the same calling job as the four others, and from the run's own execution. With none, or two, it is `null`, which is no error of the audit. A run that has not ended has `null`.

**`result`** is `pass` only when all four jobs succeeded and the run's own conclusion is `success`. The second does not follow from the first: a job of the Caller's own can fail. Otherwise it is `no-pass`, which does not say why: a held audit and an incomplete one give the same `result`. `completed` in the item tells some of them apart: it is `false` when `start` or `audit` did not succeed, or the run was cancelled, ended in `startup_failure` or ended in a word the reader does not know. It is `true` when both succeeded in any other run that has ended, whether the audit's word was held or incomplete. `audit` also fails when only its [last check of the CLI](#the-checks-of-the-cli) did, so `completed` is `false` then, although the audit itself may have ended. A reader takes the verdict from here and never from a commit status, a comment or a check run.

### What counts as a success

The reader does not rely on a list of jobs to hold only the run's own jobs, and an entry that another workflow added can have any name and end in `success`. So a `success` counts only for an entry that ran on a machine: its `runner_id` is a whole number above 0, and at least one of its `steps` ended in `success`. This holds for the Dispatcher's list and for the audit's.

An entry that ended in `success` and did not run is left out before anything is counted. So one that stands alone gives `start-record` or `jobs`, and one beside the genuine jobs changes nothing. It still counts for whether the list is whole. In the audit's list every entry that is not a `success` counts, whether it ran or not, because `publish` can be skipped in a genuine run.

### The run's title

The run must have exactly this title, with the head and the base of the revision:

```text
factory-security #<issue> attempt <attempt> head=<head> base=<base> claim=<claim>
```

It ties the commits to the run itself, so they do not rest on the record alone. The Claim stays last, because the Workflow engine finds a run to cancel by the end of its title. **No Caller writes this title today:** theirs names no commits, and such a run is held as `caller`. The Caller that comes to use the [workflow](#the-workflow) must write the two commits into its `run-name`.

### What the record and the reader cannot show

- **A second run that somebody deleted.** The first one is then found again.
- **A run whose record GitHub has deleted**, after the retention time or by hand. The reader answers `record-missing`, or `dispatcher` for the Dispatcher's run, and a person decides. Nothing keeps a copy.
- **A record that is still to come.** The `record` job does not exist until the sweep's job has ended, and it counts only once it has itself ended in `success`. Until then a genuine audit that already runs is held as `start-record`, so a later caller must not take that answer as final.
- **A record whose job failed.** If the `record` job fails, is cancelled or gets no machine, the genuine audit stays held as `start-record`.
- **The records of a list that was written in part.** A line that was only partly written can lose the earlier records of that sweep too. The reader then holds their runs as `start-record`.
- **A genuine audit that something else holds back.** Each of these can keep a genuine audit from a pass, and none of them can give one:
  - an added entry that is not a `success` and has the name of one of the four jobs: `jobs`;
  - entries added while a list is read, so that its total changes: `unread` for the Dispatcher's jobs, `jobs` for the audit's;
  - a `record` job whose check run somebody could set to failed: `start-record`;
  - one of the audit's four jobs whose check run somebody could set to failed: `no-pass`;
  - a job of the Caller's own that fails, so that the run does not end in `success`: `no-pass`;
  - a second `receipt` entry under the same calling job, whether or not it succeeded (only a `success` that [no machine ran](#what-counts-as-a-success) is left out): the run is read without a receipt, so a delivered audit counts as not delivered;
  - a `receipt` job that fails: no receipt, and the run does not end in `success`: `no-pass`.
- **That `completed` and `at` hold without the check runs of the four jobs.** In a run that has ended, `result` is also tied to the run's own conclusion. `completed` needs only that this conclusion is none of the excluded ones, so whether `start` and `audit` succeeded, and the time in `at`, rest on the check runs of these jobs alone.
- **That reviewed code is honest.** Code on the default branch can change the Caller or the Dispatcher. That is the Consumer's own review.
- **Whether a delivery arrives.** The job [`receipt`](#the-receipt) hands on the [Delivery receipt](audit-delivery.md)'s values, and no real run has done that yet.
- **That attribution holds on GitHub.** `executionAuthority` still holds no profile as shown, so nothing gives `progress`.

## What it does not hide

- **That nothing was sealed.** A run with no ciphertext can be told from one with a ciphertext, by whoever sees the files, and that means `incomplete`.
- **How long the audit took, and how many tokens it used.**
- **The destination's numeric id and the time of the delivery,** to the same readers: they are in the name of the job [`receipt`](#the-receipt), beside the Delivery identity.
- **The workflow's inputs,** to whoever can read the run: the destination's owner and name and the App's client id are among them.
- **The Execution facts,** to the same readers: an artifact for 4 days, with the destination's id, the key's id and the token count. A step's environment shows the model, the token split and the kind of credential beside them.
- **A tear-down that failed.** Whoever can list what it left on the host sees that. In Docker that is containers, networks or images: they carry the label of the Launcher's sandboxes and an expiry, and the next run in Docker on that host removes the expired ones. With Docker Sandboxes (`sbx`) it is the sandbox, its network rules, its template or the Docker image the template was made from. These have no expiry, and no later run removes them.

## What only GitHub can show

The suites run the scripts, the conditions, the sweep and the reader against stand-ins. They cannot show these points:

| What has to hold                                                                                                                                                                  | What goes wrong if it does not                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A secret of an environment reaches a job of a reusable workflow                                                                                                                   | `publish` has no App key, and every audit ends `undelivered`                                   |
| The App's installation on the destination holds each right that the token asks for                                                                                                | GitHub gives no token, and every audit ends `undelivered`                                      |
| `RUNNER_TEMP` and the folders above it pass the folder rules of [age](audit-transfer.md#the-tool) and of the [Checkpoint folder](confidential-publisher.md#the-checkpoint-folder) | The Launcher stops before the audit, or the publisher refuses and the audit ends `undelivered` |
| A cancelled or lost job still gives the outputs of the steps that ended                                                                                                           | An audit that never launched gets a record, or a sealed report is recorded as not handed over  |
| `RUNNER_TEMP`, the folders above it, and the runner's `node` and `npm` pass [the verifier's rules](package-verification.md) in `audit` and in `publish`                           | Every install refuses, before any secret of the job that installs                              |
| The checkout gives `git` the objects of the trusted commit in every step that reads them                                                                                          | Every install refuses, or every audit ends `incomplete`                                        |
| The step `after` runs once a job is cancelled, and has the time to end                                                                                                            | `package_checked` is empty, and a delivered audit ends `incomplete`                            |
| `publish` runs its ordinary steps after a cancel, although their default condition is `success()`                                                                                 | An audit that ran gets no record. `result` still says `undelivered`                            |
| No log shows the value of a job's output                                                                                                                                          | The word shows before delivery                                                                 |
| `RUNNER_DEBUG` is `1` whenever the runner prints outputs                                                                                                                          | The word shows before delivery                                                                 |
| `vars.ACTIONS_RUNNER_DEBUG` gives the called workflow the value that turns on the diagnostic log                                                                                  | The word is in a log that is uploaded, before delivery                                         |
| The locked token arrives, with this lock and this length                                                                                                                          | Every run stops at the unlock, before the audit                                                |
| `start-check` comes in time on a normal day: the token lives five minutes                                                                                                         | Runs are refused before the audit                                                              |

The [Start record](#the-start-record) and the [run reader](#the-run-reader) add these:

| What has to hold                                                                                                                                                                                                                                                                                                                                                                                                                         | What goes wrong if it does not                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The `receipt` job gets the three values into its name, shows that name whole, and runs when `publish` failed after the delivery                                                                                                                                                                                                                                                                                                          | The reader finds no receipt, so a delivered audit counts as not delivered                                                                                                                                |
| The `record` job shows its full name, with the calling job before it and nothing after it                                                                                                                                                                                                                                                                                                                                                | The reader finds no record and holds every run as `start-record`                                                                                                                                         |
| A second workflow with write permission for actions, checks, statuses and issues can neither forge a record nor give a pass. An entry it adds may appear in a list of jobs, but shows no runner and no successful step. A change it makes to the check run of a real job changes neither that job's name nor the run's own conclusion. That it cannot change the end or the time of one of the audit's four jobs either is an assumption | A run the Dispatcher did not start is `found`, or one that did not pass gives `pass`. If only the last part does not hold, a genuine audit becomes `no-pass`, or the item's `completed` or `at` is wrong |
| An added entry shows no runner and no successful step. GitHub does not document this: it is an assumption                                                                                                                                                                                                                                                                                                                                | An added entry counts as a record or as one of the four jobs                                                                                                                                             |
| A workflow cannot rename a job, its own or another run's. GitHub does not document this: it is an assumption                                                                                                                                                                                                                                                                                                                             | A job that a machine ran in the Dispatcher's run can be given a record's name, and a run the Dispatcher did not start is `found`                                                                         |
| A genuine job that succeeded shows its runner and a successful step once its run has ended, on every kind of runner and for as long as the run is read. This is an assumption too                                                                                                                                                                                                                                                        | Every genuine run is held as `start-record` or `jobs`                                                                                                                                                    |
| An added entry changes neither the status nor the conclusion of the run it shows in                                                                                                                                                                                                                                                                                                                                                      | A run that failed can read as one that ended in `success`, or a genuine one as one that did not                                                                                                          |
| GitHub shows the whole title of a run, with both commits and the Claim                                                                                                                                                                                                                                                                                                                                                                   | Every genuine run is held as `caller`, and a second run with a title that was cut off can go unseen                                                                                                      |
| A repeat of the Dispatcher's run leaves the jobs of its first attempt as they were                                                                                                                                                                                                                                                                                                                                                       | A genuine run is held as `start-record`, or a repeat can put another record in its place                                                                                                                 |
| The list written so far still arrives when the sweep fails, runs out of time or is cancelled                                                                                                                                                                                                                                                                                                                                             | The runs already started have no record, and each is held as `start-record`                                                                                                                              |
| The Dispatcher's token gets the started run's id with this header, and GitHub takes the full ref                                                                                                                                                                                                                                                                                                                                         | Every confidential start fails, or goes without a record                                                                                                                                                 |
| `GITHUB_WORKFLOW_REF` in the called workflow names the calling file                                                                                                                                                                                                                                                                                                                                                                      | No confidential audit ever starts                                                                                                                                                                        |
| The list of runs shows a run right after its start, and shows a second one                                                                                                                                                                                                                                                                                                                                                               | A genuine run is `unread` until it shows, or a second run goes unseen                                                                                                                                    |
| GitHub answers `compare/<commit>...<tip>` also for an old commit in a large repository. The answer holds commits and files too, though the reader needs only `status`                                                                                                                                                                                                                                                                    | The answer fails or is too large, and a genuine run stays `unread`                                                                                                                                       |

## Tests

- `scripts/start-proof.test.mjs`, `scripts/start-proof-command.int.test.mjs`, `scripts/start-proof.static.test.mjs`: each condition of the proof broken alone, the command, and who may import the module.
- `scripts/audit-gate-proof.int.test.mjs`: what the proof changes in the gate.
- `scripts/audit-sealed-start.int.test.mjs`: the options, the token's file, and that everything but an admitted run starts nothing.
- `scripts/audit-sealed-endings.int.test.mjs`: every row of the table but the interruption through the whole Launcher, compared with each other (row 3 with a failed tear-down), each refusal of the seal, the files, and, apart from them, an interruption at eight moments.
- `scripts/sealed-run.int.test.mjs`: the sealed run by itself: a report that holds the credential, and in a real process a signal, an uncaught error at each stage of the seal, and a stream nobody reads.
- `scripts/audit-sealed-age.int.test.mjs`: with the real pinned age, or skipped with the reason.
- `scripts/security-confidential-jobs.static.test.mjs`: the workflow's text: each job's rights, condition and limit, the order of its steps, who holds which secret, and the copied steps, with copies that break each rule.
- `scripts/security-confidential-start.int.test.mjs`, `scripts/start-proof-request.int.test.mjs`, `scripts/security-confidential-audit.int.test.mjs`: the scripts of `start` and `audit` as written: the inputs, the key, the token and its lock, the phases and the hand-over.
- `scripts/security-confidential-checks.static.test.mjs`: where the checks of the CLI stand and what their steps hold, with each one moved, removed, doubled, conditioned or made unable to fail; and the two jobs that check nothing.
- `scripts/security-confidential-package.int.test.mjs`, `scripts/security-confidential-package-sets.int.test.mjs`, `scripts/security-confidential-package-candidate.int.test.mjs`: the installs and the checks of both jobs as written, with the real verifier, a made-up release and a stand-in that serves its archive: the fetch, a changed install, each good and bad set beside what `release-approval.mjs check` says of it, and a candidate at all six regions.
- `scripts/confidential-publisher-workflow.int.test.mjs`: the scripts of `publish`: the facts, the step's reading of a policy beside the CLI's, and the call.
- `scripts/security-confidential-table.int.test.mjs`: every combination of how the jobs can end, through the real scripts and conditions, against the rules written a second time by hand; and that runs with another word look the same until delivery.
- `scripts/reporting-eligibility-paths.static.test.mjs`: one gate call before any start, that only suites pass a gate or a stand-in for age, and that no module an admitted audit runs in writes to the process's own streams.
- `scripts/factory-security-starts.test.mjs`, `scripts/factory-security-starts.static.test.mjs`: each stop of a confidential start, what a start sends, the list of records, and that the core has no third way to start a security Stage.
- `scripts/factory-dispatcher-bundle.int.test.mjs`: the built bundle in a fresh Git repository, with each kind of policy, and every sweep fixture with no policy and a private one against a sweep that reads none.
- `scripts/factory-dispatcher-workflow-contract.test.py`: the `record` job's text.
- `scripts/factory-workflow-run-positive.test.mjs`, `scripts/factory-workflow-run-adverse.test.mjs`, `scripts/factory-workflow-run-missing.test.mjs`: the reader's answers, each row and each cell of its two tables. The names it compares are built from the workflow files.
- `scripts/factory-workflow-run-authority.test.mjs`, `scripts/factory-workflow-run.static.test.mjs`: its item in Execution authority, and who may import the reader.
