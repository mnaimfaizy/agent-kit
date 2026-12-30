# The Confidential delivery publisher

**Built, dormant.** `cli/src/security/publisher.mjs` is `agent-kit security publish`: one CLI command, shared by both engines, that checks a [Sealed transfer](audit-transfer.md) and its trusted inputs before it reads any secret, then delivers through the existing [delivery](audit-delivery.md) and [destination](confidential-destination.md) modules ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3). The build's stage is `dormant`, so every call with valid options is refused `dormant`. One workflow invokes it, [`security-confidential-reusable.yml`](workflow-publication.md#what-publish-does), which no Caller uses, and one command, [`security publish-local`](local-publication.md#the-publishers-command), which is dormant too and which nothing starts. No example, `init`, `factory setup` or `doctor` does, and no Consumer sees a change. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## The command

It ships in the existing CLI package and adds no npm dependency ([ADR 0001](../adr/0001-distribute-the-cli-via-npm.md)). `cli/src/cli.mjs` only parses its options and calls `runSecurityPublish`; it builds no runner for it, and `allowedCommands("security")` throws. `USAGE` and `cli/README.md` list it in one line as internal and dormant.

| Option             | What it names                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `--policy-file`    | the reporting policy, with the destination's, its owner's and the publisher's ids and the Transfer key set |
| `--execution-file` | the [Execution facts](#the-execution-facts), from the host's trusted state                                 |
| `--transfer`       | the ciphertext of one Sealed transfer, given only when the facts' `handover` is `transfer`                 |
| `--not-after`      | the last moment, in epoch milliseconds, the transfer may be opened                                         |
| `--tool`           | the age binary                                                                                             |
| `--checkpoints`    | the [Checkpoint folder](#the-checkpoint-folder)                                                            |
| `--receipt`        | where the Delivery receipt is written                                                                      |

Every option but `--transfer` is required. Each is given at most once and not empty, and every option but `--not-after` is an absolute path. No option names a destination, an owner, a host, a token or a key identity: the destination comes from the policy alone.

The two secrets come only from the environment: `AGENT_KIT_REPORTING_TOKEN`, the dedicated App's installation token, and `AGENT_KIT_TRANSFER_IDENTITIES`, a JSON object from key id to age identity. They are read once, at step 11, and never written, printed, or put in a child's environment or arguments; `openTransfer` gives one identity to age on stdin. The publisher takes only a Sealed transfer, or none when the facts record that nothing was handed over, on both engines: a hand-over on the engine's own host is sealed too ([Local publication](local-publication.md)).

## The Execution facts

`--execution-file` names one JSON file the host stores once, when the audit's job has ended and before the first call, and gives unchanged to every repeat and recovery. `cli/delivery-execution-facts.schema.json`, at `version: 1`, states it; every key is required and no other is allowed. `executionFactsFault` in `audit-delivery.mjs` checks it, and step 7 also requires a `harness` that `cli/harnesses.json` lists or that has the form `custom:<name>`.

| Key           | Value                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`     | `1`                                                                                                                                                |
| `execution`   | the Execution identity                                                                                                                             |
| `destination` | the Reporting destination's id the run was admitted for                                                                                            |
| `key`         | the id of the key that was active in the policy the run was admitted under                                                                         |
| `run`         | `{ id, attempt }`: the host's run id and its attempt, a positive safe integer                                                                      |
| `harness`     | the harness that ran the audit                                                                                                                     |
| `kit`         | the exact version of the Kit that ran the audit, a Release-line tag without its `v`                                                                |
| `usage`       | `{ "state": "known", "tokens" }` or `{ "state": "unknown" }`                                                                                       |
| `handover`    | `{ "state": "transfer", "size", "sha256" }` of the ciphertext the job handed over, or `{ "state": "none" }`: the job ended and handed over nothing |

No key holds a reason the job reports, so a refused report, a refused seal, a cancelled run and a lost job all give `none`. A person may correct `key` from the policy the run was admitted under; `key` is in neither the entry nor the delivery's digest, so the correction can never give a second entry.

Besides its own security modules, the publisher imports `CREDENTIAL_VARS` from `cli/src/deep-scan/credential-names.mjs`, which imports nothing, so that step 2 and the deep scan name the same credentials, and `CLI_VERSION` from `cli/src/tags.mjs`, which step 13 compares with the facts' `kit`. It reads the harness ids from `cli/harnesses.json`.

## The order

Each step runs only once those before it pass. The first failure ends the call `refused` with its reason, except at step 13, where a refusal can go on (below). Nothing at steps 1 to 10 reads a secret, and nothing before step 15 writes to the destination.

| Step | Reason                 | Refused when                                                                                                                                                                                                                             |
| ---- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `usage`                | an option but `--transfer` is missing, repeated, empty or unknown; a path is not absolute; `--not-after` is not a non-negative safe integer; `--receipt` exists, even as a dangling link                                                 |
| 2    | `factory-credential`   | the environment holds, even empty, a Factory credential name (below)                                                                                                                                                                     |
| 3    | `dormant`              | the build's stage is `dormant`                                                                                                                                                                                                           |
| 4    | `policy-invalid`       | the policy file is unreadable, or `readReportingPolicy` gives any reason, a missing key set or one `transferKeySet` refuses included                                                                                                     |
| 5    | `not-confidential`     | the policy's `delivery` is `private`                                                                                                                                                                                                     |
| 6    | `settings-conflict`    | the policy's destination id equals its source, or its `publisher` equals its `owner`                                                                                                                                                     |
| 7    | `input-invalid`        | the facts file is unreadable, is not JSON, or `executionFactsFault` gives a fault; its `harness` is neither listed in `cli/harnesses.json` nor `custom:<name>`; `--transfer` is given with `handover` `none`, or missing with `transfer` |
| 8    | `source-mismatch`      | the Execution identity's `source` is not the policy's `source`                                                                                                                                                                           |
| 8    | `destination-mismatch` | then, the facts' `destination` is not the policy's destination id                                                                                                                                                                        |
| 9    | `tool-unapproved`      | `qualifyTransferTool(--tool)` refuses                                                                                                                                                                                                    |
| 10   | `checkpoints-unsafe`   | the Checkpoint folder fails its rules                                                                                                                                                                                                    |
| 11   | `credential-missing`   | either secret is absent or empty; the identities are not a JSON object; or an identity is not of the form `AGE-SECRET-KEY-PQ-1…`, as `openTransfer` reads it                                                                             |
| 12   | `credential-kind`      | the token does not start `ghs_`, GitHub's prefix for an App installation token ([About authentication to GitHub](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github))         |
| 13   | `transfer`             | with `handover` `transfer`, a refusal that is not final ([the transfer](#step-13-the-transfer)), while the checkpoint can be read and is neither `writing` nor `suspended`: `refused transfer <reason>`                                  |
| 14   | `reach-unreadable`     | `installationRepositories(api)` throws                                                                                                                                                                                                   |
| 15   | `reach-mismatch`       | the listing is not exactly one repository whose `id` is the policy's destination                                                                                                                                                         |

A policy or facts file that is a link, is not a regular file, or is larger than 1 MiB counts as unreadable.

A **Factory credential name** is `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `AGENT_KIT_APP_PRIVATE_KEY`, every name in `CREDENTIAL_VARS`, and every name matching `^AGENT_KIT_[A-Z0-9_]*_TOKEN$` but `AGENT_KIT_REPORTING_TOKEN`. So `AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN` is one, and `AGENT_KIT_FACTORY_DAILY_TOKENS`, a budget, is not. Step 2 reads the environment's names only, never a value.

After step 15 it calls `deliver({ execution, destination, subject, facts, parts: deliveryParts(subject), cause: "delivery" })`, with `facts` the facts' `{ run, harness, kit, usage }` and `execution` their Execution identity, or, for a call that [only looks](#step-13-the-transfer), `deliver({ execution, destination, cause: "delivery", look: true })`, on a `deliveryPublisher` over the Checkpoint folder, `confidentialDestination` with the boundary `{ destination, owner, publisher }` from the policy, the clock and a random holder. Its answer is the result, unchanged. The attempt is the host's `execution` key and `deliver`'s attempt entries; no field is added to either.

**Every call has a result.** A throw before `deliver` is called ends the call `refused` `internal`. A throw from `deliver`, or after it, ends it `pending` `internal`, since a create may have been sent. The throw's message is never printed.

## Step 13: the transfer

With `handover` `none`, step 13 opens nothing, and the subject is `noResultSubject("nothing-handed-over")`.

With `transfer`, the file must still be a regular file of the size and SHA-256 the facts recorded, read without following a link, else the refusal is `changed`. Then `openTransfer` runs with `expected` `{ execution, destination, not_after: --not-after, key }`, all but `not_after` from the facts. An opened subject whose envelope matches the Execution identity is delivered. A refusal is **final** only when correcting the host's inputs could not open the transfer:

| `openTransfer` gives                                                                                                                                                       | Then                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `key-revoked`, when no other held key opens the transfer                                                                                                                   | final                                                               |
| `oversized`, `malformed`, `digest-mismatch`, when the facts' `kit` is `CLI_VERSION`                                                                                        | final; with another `kit`, a compatible publisher may still open it |
| `binding-mismatch` on `execution` or `destination`                                                                                                                         | final                                                               |
| `binding-mismatch` on `key`, when `checkTransferKey` accepts the held identity of the facts' `key`                                                                         | final                                                               |
| `unopenable`, when `checkTransferKey` then accepts the held identity of the facts' `key`, a second open gives `unopenable` again, and no other held key opens the transfer | final                                                               |
| a subject whose envelope does not match the Execution identity                                                                                                             | final                                                               |
| any other: `tool-unapproved`, `wrong-key`, `expired`, `binding-mismatch` on `expires_at`, any other `binding-mismatch` on `key` or `unopenable`                            | not final                                                           |

- **No other held key opens it** when one more `openTransfer`, without `expected.key` and over every held identity, gives `unopenable` or `wrong-key`. With any other answer the facts may name the wrong key, so the refusal is not final and keeps the first reason.
- **A `checkTransferKey` that throws**, such as over a full temporary folder, has not accepted the identity: the refusal is not final.
- **The file is checked again before every final answer.** If it no longer has the recorded size and SHA-256, the refusal is `changed`, which is not final.
- A final refusal is delivered as `noResultSubject("transfer-refused")`. `openTransfer` keeps its order, so once `--not-after` has passed the answer is `expired`, even for a revoked key, unless the file is `oversized`; before that a revoked key gives `key-revoked`.

**A refusal that is not final** reads the checkpoint. While it can be read and is neither `writing` nor `suspended`, the call ends `refused transfer <reason>` and writes nothing. In `writing` or `suspended`, or if it cannot be read, a write may have been sent: the call goes on through steps 14 and 15 and **only looks**. `deliver` then takes the lease, runs its probes and `check()`, creates nothing and gives no receipt. It answers from the checkpoint, `refused suspended` in `suspended`, and otherwise `pending`, also when the state has changed by then.

A `none` or a final refusal goes on through steps 14 and 15 like any transfer, and every other step stays required, the secrets included. Its entry is the Execution entry with `result` `no-valid-result`; `deliver` stores it `writing` with its part `confirmed` and answers `pending`, with no receipt, on this call and every repeat ([the delivery](audit-delivery.md)).

## Dedicated App authority, offline

Steps 2, 12, 14 and 15 hold it offline. The `ghs_` prefix does not show which App minted the token, and its length is not checked. A record counts as the publisher's only when GitHub attributes it to the policy's `publisher` account, as `confidentialDestination` already reads it.

Left to qualification and provisioning: that the dedicated App minted the token, its permissions, how the token arrives, and whether each platform enforces ADR 0075 point 3's isolation ("Open mechanisms").

## Who supplies the inputs

On the Workflow engine the [workflow's `publish` job](workflow-publication.md#what-publish-does) supplies them all. The policy and the secrets come from later onboarding and provisioning. On the Orchestrate engine the engine leaves the policy, the Execution facts, the transfer and `--not-after` in a spool ([Local publication](local-publication.md#the-hand-over)). There `security publish-local`, under another account, checks and copies them, supplies the rest and starts this command ([its page](local-publication.md#the-token-and-the-call)). The publisher trusts its caller for all of them, `--not-after` and the facts included: step 13 catches one wrong input at a time, but a genuine transfer can still be recorded as refused for good if the facts name the wrong key and the right one's identity is missing or fails, or that key is past its `until` or no longer in the key set, or if age fails on every open of one call. The Transfer key set is the policy's `transfer_keys`, and the caller gives the current policy, not the one the run was admitted under, so a key revoked since then reads as revoked. A set with no `active` key passes step 4: a `retiring` key still opens a transfer until its `until`. It reads no Git and does not decide [Reporting eligibility](reporting-eligibility.md).

## The Checkpoint folder

`--checkpoints` is the `store` the delivery takes, on one local file system (`checkpointStore`):

- It is a real folder, with no link at or above it, and no folder at or above it holds a `.git` entry. The running user owns it and no one else can write it; each folder above is owned by that user or root and not writable by others unless sticky. This is adapted from `checkPrefixPermissions` in `scripts/verify-cli-package.mjs`, which does not ship.
- Revision `n` of a checkpoint is the file `<key>/<n>.json`, mode `0600`, written whole to a temporary name in the same folder, flushed, linked to its name, and the folder flushed after the link. The link fails if the name exists, so `put` wins only when it creates revision `expect + 1` (or `1` for `expect: null`) and the file of `expect` exists. A link that fails because the name exists, or a missing file of `expect`, answers `false`; a value whose `revision` is not `expect + 1`, and any other error, throws, which `deliver` reads as unconfirmed.
- `get` reads the highest `n` for which every revision from `1` to `n` exists, and throws if that file's `revision` is not `n`. A file is never changed after its link, and a temporary name left by a killed write is never read.
- A key is only `audit-delivery-<64 hex>`. A key's folder or a revision file that is a link, not the user's, or writable by others is an error.
- It holds what the Delivery checkpoint holds: no subject, token or identity. That includes a delivery's parts, state, size and digest, which can tell endings apart. It is the publisher's own private state. Step 13 reads it to choose between `refused transfer <reason>` and a call that only looks, so the line depends on it: once it is lost, the line can tell endings apart, as [Result and output](#result-and-output) says.
- A checkpoint lasts only as long as its folder. A new or lost folder is a new store: the delivery falls back to the destination's own reconciliation, as `deliver` does for one.

Network file systems are not supported; whether a host's file system keeps `link` exclusive is checked at qualification.

## The GitHub API client

`api.request({ method, path, body })` (`githubApi`) builds the URL as `new URL(path, "https://api.github.com")` and refuses it unless its origin is exactly that. It sends `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, a fixed `User-Agent`, and the token only in `Authorization`, with `redirect: "manual"` and a 30-second limit. It answers `{ status, headers, body }`, with lower-case header names and `body` parsed JSON or `null`, so a redirect is only its status, which the destination reads as a failed read. Its errors hold no token, query or answer text. Nothing changes the host.

## Result and output

| Result                   | Exit                                                                       |
| ------------------------ | -------------------------------------------------------------------------- |
| `delivered`              | 0, after the receipt is written to `--receipt` with `wx` and mode `0600`   |
| `refused` at step 1      | 2                                                                          |
| any other `refused`      | 1                                                                          |
| `pending`, `in-progress` | 3: the delivery may be completed by a later call, or may wait for a person |
| `suspended`              | 4: the delivery waits for a person                                         |

For this command only, 3 and 4 mean what the table says; the exit-code comment at the top of `cli/src/cli.mjs` says so beside the existing meaning of 3.

A receipt that cannot be written gives `pending` (`receipt-unwritten`), exit 3; the checkpoint stays `verified`, so a repeated call returns the stored receipt. stdout gets one line, `security publish: <status>[ <reason>]`, such as `security publish: refused usage`; at step 13 it is `security publish: refused transfer <reason>`, and the transfer's `field` is not printed. `delivered` and `pending` print no reason, nor does `suspended` for `ownership-uncertain` and `content-incompatible`, since these reasons can point to one ending; every other reason of `suspended` and of `refused` is printed. Nothing else is printed. Every reason is a fixed word of the publisher's, `openTransfer`'s or `deliver`'s, so no line, error or exit holds a delivery identity, destination, id, digest, part, finding, count or severity.

**The line tells no ending.** The line and exit never say which `result` or `reason` the entry records. `delivered` covers clean, with findings and `run-not-completed`. A lasting `pending` covers nothing handed over, a final refusal, a report too large to file and an unreadable destination. Once the first call has written all it can, a later call gives the same line and exit for every ending of a group, except in the cases the next paragraph and the Checkpoint folder's loss name. The entry's commit message is fixed, and no entry, message, refusal or error holds finding text, a title, a count or a severity.

**The cost.** Once a write may have been sent, a fault that keeps the transfer from opening prints only `pending`, also when the write is unconfirmed and a person could still finish the delivery. Those faults are every refusal of step 13 that is not final: the file changed or removed, a missing or wrong identity, facts that name the wrong key, an age run that fails, a tool that does not qualify, any of the three `expired` times, a file from another `kit`, and `binding-mismatch` on `expires_at`. The same holds when the Checkpoint folder cannot be read at step 13. Every other step still prints its reason.

**Where the line can tell endings apart.** Once the Checkpoint folder is lost, a refusal that is not final prints `refused transfer <reason>` and stores nothing, while another ending of its group gives `suspended`, so the line after it can differ too; and if only the entry was written, a delivery with findings is `suspended` where a clean one is `delivered`. A caller that changes the facts gets `refused digest-mismatch` only for `none` or a transfer that opens. Someone who deletes the entry or the Report issue changes what a later call finds.

Optional telemetry stays independent: the publisher writes no Run Record and imports nothing under `cli/src/factory/` (ADR 0075, "What stays as it is"), and a failing stdout changes neither the receipt nor the exit. For a closed stdout, `cli/bin/agent-kit.mjs` drops the stream's error for `security` alone, so the exit stays the call's own and nothing reaches stderr.

## Waiting for a person

What a call leaves behind, and what a later call can still do. The publisher builds none of what a person decides: how that decision is recorded, recovery and its window, and the authorisation of a retry are later work.

| What lasts                                                                | Line and exit                                             | What follows                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a refusal of step 13 that is not final, with nothing written              | `refused transfer <reason>`, 1                            | it waits for a person. Once a cause that can be removed is removed, such as `key` corrected from the policy the run was admitted under, the next call gives the entry it would have given at first. Whether an `expired` transfer can still be delivered is ADR 0075 point 4's                                              |
| a failed step 14 or 15                                                    | `refused reach-unreadable` or `refused reach-mismatch`, 1 | nothing is written; it waits for a person, and a later call that passes both steps goes on as the first would have                                                                                                                                                                                                          |
| `pending` over an entry with no valid result                              | `pending`, 3                                              | no later call gives a receipt or writes another record: the entry is final, and [ADR 0035 point 4's note of 2026-12-27](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#4-a-technical-hold-costs-nothing-and-starts-nothing) says how its Delivery hold ends                                     |
| `pending` for a report too large to file                                  | `pending`, 3                                              | its entry says `report-expected`, its Report issue is refused and no receipt is given: a person decides                                                                                                                                                                                                                     |
| `pending` for an unreadable destination, or a write that is not confirmed | `pending`, 3                                              | a later call may complete the delivery; a write that was sent is never sent twice                                                                                                                                                                                                                                           |
| `suspended`                                                               | `suspended[ <reason>]`, 4                                 | the delivery writes no other record and waits for a person; while the Checkpoint folder is there, a later call prints `refused suspended`, exit 1, unless it is refused for another reason first; once the folder is lost, the delivery is reconciled with the destination as for a new store, and may be `suspended` again |

## Unexpected executable changes

The CLI cannot check itself ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 8). Its caller must run the verifier's `check` right before the secrets become reachable and again after use, as `scripts/bind-cli-package.mjs run` does locally. The workflow [does it](workflow-publication.md#the-checks-of-the-cli), from an approval set in the Consumer's repository. On the Orchestrate engine's path [nothing checks the package](local-publication.md#no-package-check-on-this-path) yet. The publisher qualifies age at step 9.

## Dormant, and what changes in the modules it uses

- The build's stage is `dormant`. `eligibility.mjs` exports its stage, frozen, as `BUILD_STAGE`, and `readReportingPolicy`, which is in `reporting-policy.mjs`; `confidential-destination.mjs` exports `installationRepositories(api)`, the repository listing every page as its own reads take it; `audit-delivery.mjs` exports `executionFault`. Apart from the policy rules below, no result of those modules changes for these exports, and each export has a test that it gives what the module's own path gives. What #1175 changes in the delivery, the destination and the transfer is on their own pages.
- The test-only `createPublisher({ stage, fetch, env, now, seams })` runs the later steps, with `seams` passed to `openTransfer`; `seams.qualify` also stands in for step 9. `runSecurityPublish` passes the build's stage, the global `fetch`, the real clock and no `seams`, and takes none from its caller. A static test fails if any file outside `scripts/` and the module calls `createPublisher`.
- The importer checks of `scripts/audit-transfer.static.test.mjs`, `scripts/audit-delivery.static.test.mjs`, `scripts/confidential-destination.static.test.mjs` and `scripts/reporting-eligibility.static.test.mjs` exempt `cli/src/security/publisher.mjs` and `scripts/confidential-publisher*.test.mjs` by name, and still fail on any other importer.

## The reporting policy holds the owner and the publisher

With `delivery: confidential`, `cli/reporting-policy.schema.json` requires `owner`, the Reporting destination owner's account id, and `publisher`, the dedicated App's own account id; with `private`, neither may be present. It stays at `version: 1`: the format is on this branch only and in no release. `readPolicy` applies its id and digits rules to both. In Reporting eligibility, row 6 `settings-conflict` also covers `publisher` equal to `owner`, in the same check as destination equal to source, and no other row moves; the publisher's step 6 is the same rule.

## ADR 0019

The publisher is one further subcommand under [ADR 0019](../adr/0019-the-npm-cli-runs-deep-scans.md), amended for #1169: it has no entry in `ALLOWLISTS`, builds no runner of its own and starts no process except age, through `openTransfer`'s `transfer` runner, whose rules do not change. Noted for #1175: it also starts age through `checkTransferKey`, on the same runner and under the same rules.

## The tests

| Suite                                                                                                                        | What it holds                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/confidential-publisher.static.test.mjs`                                                                             | who imports the module and what it imports; who calls the test factory; no allowlist and no runner; only the one workflow job and the local publisher invoke the command; the reasons are fixed words; ADR 0019's amendment and the note after it                                                            |
| `scripts/confidential-publisher-order.int.test.mjs`                                                                          | each row of the order, reached with no earlier row, over recording secret getters and a recording fake API; the throws before and from `deliver`                                                                                                                                                             |
| `scripts/confidential-publisher-checkpoints.int.test.mjs`                                                                    | the Checkpoint folder over real files: two processes racing, a killed write, a gap, a damaged revision, links, and each folder rule at step 10                                                                                                                                                               |
| `scripts/confidential-publisher-delivery.int.test.mjs`                                                                       | clean, actionable and incomplete-run subjects delivered end to end over the fake GitHub API; a repeat; an unwritable receipt; a failing stdout, and the real bin's closed one                                                                                                                                |
| `scripts/confidential-publisher-facts.int.test.mjs`                                                                          | the Execution facts at step 7, a value each row accepts and one it refuses; `--transfer` only with `transfer`; `none` recorded once with no receipt; the entry's `kit` is the facts'; the result line for an unreadable store and a lost Checkpoint folder                                                   |
| `scripts/confidential-publisher-refusals.int.test.mjs`                                                                       | step 13's table, one row per answer of `openTransfer`: each final row ends in one `transfer-refused` entry with no receipt, and each row that is not final writes nothing, with no checkpoint and in `writing`, and gives the entry it would have given at first once its cause is gone                      |
| `scripts/confidential-publisher-unsaid-delivered.int.test.mjs`, `scripts/confidential-publisher-unsaid-pending.int.test.mjs` | each ending of a group through every lasting change, alone and in every ordered pair, with a call after each or only after the last: the same stdout, stderr and exit for every ending, no later write to the destination, no planted value in any line, entry or commit message; a report too large to file |
| `scripts/confidential-publisher-later-calls.int.test.mjs`                                                                    | what a later call does once a record exists: a lost answer to the write, for a report too large to file, adds no second record; a failed step 14 or 15 writes nothing, and the next call gives the answer it would have given; a report edited after its delivery gives `suspended` with no reason           |
| `scripts/confidential-publisher-api.test.mjs`                                                                                | the GitHub API client's headers, origin, redirects and errors                                                                                                                                                                                                                                                |
| `scripts/confidential-publisher-age.int.test.mjs`                                                                            | steps 9 to 15 and the three deliveries with the real pinned age and no seams; it skips, saying why, where that age is absent                                                                                                                                                                                 |
| `scripts/confidential-publisher-package.int.test.mjs`                                                                        | the packed, installed and checked package: `check` refuses a changed file before any credential, then the installed publisher delivers and the installed command refuses `dormant` and `factory-credential`                                                                                                  |

The other suites stand in for age through `openTransfer`'s seams, so they run everywhere. Every key is inert and every value made up.
