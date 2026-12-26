# The Confidential delivery publisher

**Built, dormant.** `cli/src/security/publisher.mjs` is `agent-kit security publish`: one CLI command, shared by both engines, that checks a [Sealed transfer](audit-transfer.md) and its trusted inputs before it reads any secret, then delivers through the existing [delivery](audit-delivery.md) and [destination](confidential-destination.md) modules ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3). The build's stage is `dormant`, so every call with valid options is refused `dormant`. No workflow, Caller, example, `init`, `factory setup` or `doctor` invokes it, and no Consumer sees a change. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## The command

It ships in the existing CLI package and adds no npm dependency ([ADR 0001](../adr/0001-distribute-the-cli-via-npm.md)). `cli/src/cli.mjs` only parses its options and calls `runSecurityPublish`; it builds no runner for it, and `allowedCommands("security")` throws. `USAGE` and `cli/README.md` list it in one line as internal and dormant.

| Option             | What it names                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `--policy-file`    | the reporting policy, with the destination's, its owner's and the publisher's ids and the Transfer key set |
| `--execution-file` | the Execution identity, from the host's trusted state                                                      |
| `--transfer`       | the ciphertext of one Sealed transfer                                                                      |
| `--not-after`      | the last moment, in epoch milliseconds, the transfer may be opened                                         |
| `--tool`           | the age binary                                                                                             |
| `--checkpoints`    | the [Checkpoint folder](#the-checkpoint-folder)                                                            |
| `--receipt`        | where the Delivery receipt is written                                                                      |

Every option is required, given once and not empty, and every option but `--not-after` is an absolute path. No option names a destination, an owner, a host, a token or a key identity: the destination comes from the policy alone.

The two secrets come only from the environment: `AGENT_KIT_REPORTING_TOKEN`, the dedicated App's installation token, and `AGENT_KIT_TRANSFER_IDENTITIES`, a JSON object from key id to age identity. They are read once, at step 11, and never written, printed, or put in a child's environment or arguments; `openTransfer` gives one identity to age on stdin. The publisher takes only a Sealed transfer, on both engines; a local plaintext hand-over is left to the local publication work.

Besides its own security modules, the publisher imports `CREDENTIAL_VARS` from `cli/src/deep-scan/credential-names.mjs`, which imports nothing, so that step 2 and the deep scan name the same credentials.

## The order

Each step runs only once those before it pass. The first failure ends the call `refused` with its reason. Nothing at steps 1 to 10 reads a secret, and nothing before step 15 writes to the destination.

| Step | Reason               | Refused when                                                                                                                                                                                                                     |
| ---- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `usage`              | an option is missing, repeated, empty or unknown; a path is not absolute; `--not-after` is not a non-negative safe integer; `--receipt` exists, even as a dangling link                                                          |
| 2    | `factory-credential` | the environment holds, even empty, a Factory credential name (below)                                                                                                                                                             |
| 3    | `dormant`            | the build's stage is `dormant`                                                                                                                                                                                                   |
| 4    | `policy-invalid`     | the policy file is unreadable, or `readReportingPolicy` gives any reason, a missing key set or one `transferKeySet` refuses included                                                                                             |
| 5    | `not-confidential`   | the policy's `delivery` is `private`                                                                                                                                                                                             |
| 6    | `settings-conflict`  | the policy's destination id equals its source, or its `publisher` equals its `owner`                                                                                                                                             |
| 7    | `input-invalid`      | the execution file is unreadable, is not JSON, or `executionFault` gives a fault                                                                                                                                                 |
| 8    | `source-mismatch`    | the Execution identity's `source` is not the policy's `source`                                                                                                                                                                   |
| 9    | `tool-unapproved`    | `qualifyTransferTool(--tool)` refuses                                                                                                                                                                                            |
| 10   | `checkpoints-unsafe` | the Checkpoint folder fails its rules                                                                                                                                                                                            |
| 11   | `credential-missing` | either secret is absent or empty; the identities are not a JSON object; or an identity is not of the form `AGE-SECRET-KEY-PQ-1…`, as `openTransfer` reads it                                                                     |
| 12   | `credential-kind`    | the token does not start `ghs_`, GitHub's prefix for an App installation token ([About authentication to GitHub](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github)) |
| 13   | `transfer`           | `openTransfer` refuses, with `expected` `{ execution, destination: policy.destination.id, not_after: --not-after }`                                                                                                              |
| 14   | `reach-unreadable`   | `installationRepositories(api)` throws                                                                                                                                                                                           |
| 15   | `reach-mismatch`     | the listing is not exactly one repository whose `id` is the policy's destination                                                                                                                                                 |

A policy or Execution identity file that is a link, is not a regular file, or is larger than 1 MiB counts as unreadable.

A **Factory credential name** is `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `AGENT_KIT_APP_PRIVATE_KEY`, every name in `CREDENTIAL_VARS`, and every name matching `^AGENT_KIT_[A-Z0-9_]*_TOKEN$` but `AGENT_KIT_REPORTING_TOKEN`. So `AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN` is one, and `AGENT_KIT_FACTORY_DAILY_TOKENS`, a budget, is not. Step 2 reads the environment's names only, never a value.

After step 15 it calls `deliver({ execution, destination, subject, parts: deliveryParts(subject), cause: "delivery" })` on a `deliveryPublisher` over the Checkpoint folder, `confidentialDestination` with the boundary `{ destination, owner, publisher }` from the policy, the clock and a random holder. Its answer is the result, unchanged. The attempt is the host's `execution` key and `deliver`'s attempt entries; no field is added to either.

**Every call has a result.** A throw before `deliver` is called ends the call `refused` `internal`. A throw from `deliver`, or after it, ends it `pending` `internal`, since a create may have been sent. The throw's message is never printed.

## Dedicated App authority, offline

Steps 2, 12, 14 and 15 hold it offline. The `ghs_` prefix does not show which App minted the token, and its length is not checked. A record counts as the publisher's only when GitHub attributes it to the policy's `publisher` account, as `confidentialDestination` already reads it.

Left to qualification and provisioning: that the dedicated App minted the token, its permissions, how the token arrives, and whether each platform enforces ADR 0075 point 3's isolation ("Open mechanisms").

## Who supplies the inputs

Today only `sealTransfer`, which nothing calls, and the test image's age supply an input. The policy, the Execution identity, `--not-after`, the Checkpoint folder and the secrets come from later wiring, onboarding and provisioning. The publisher trusts its caller for all of them, `--not-after` included. The Transfer key set is the policy's `transfer_keys`, and the caller gives the current policy, not the one the run was admitted under, so a key revoked since then reads as revoked. A set with no `active` key passes step 4: a `retiring` key still opens a transfer until its `until`. It reads no Git and does not decide [Reporting eligibility](reporting-eligibility.md).

## The Checkpoint folder

`--checkpoints` is the `store` the delivery takes, on one local file system (`checkpointStore`):

- It is a real folder, with no link at or above it, and no folder at or above it holds a `.git` entry. The running user owns it and no one else can write it; each folder above is owned by that user or root and not writable by others unless sticky. This is adapted from `checkPrefixPermissions` in `scripts/verify-cli-package.mjs`, which does not ship.
- Revision `n` of a checkpoint is the file `<key>/<n>.json`, mode `0600`, written whole to a temporary name in the same folder, flushed, linked to its name, and the folder flushed after the link. The link fails if the name exists, so `put` wins only when it creates revision `expect + 1` (or `1` for `expect: null`) and the file of `expect` exists. A link that fails because the name exists, or a missing file of `expect`, answers `false`; a value whose `revision` is not `expect + 1`, and any other error, throws, which `deliver` reads as unconfirmed.
- `get` reads the highest `n` for which every revision from `1` to `n` exists, and throws if that file's `revision` is not `n`. A file is never changed after its link, and a temporary name left by a killed write is never read.
- A key is only `audit-delivery-<64 hex>`. A key's folder or a revision file that is a link, not the user's, or writable by others is an error.
- It holds what the Delivery checkpoint holds: no subject, token or identity.
- A checkpoint lasts only as long as its folder. A new or lost folder is a new store: the delivery falls back to the destination's own reconciliation, as `deliver` does for one.

Network file systems are not supported; whether a host's file system keeps `link` exclusive is checked at qualification.

## The GitHub API client

`api.request({ method, path, body })` (`githubApi`) builds the URL as `new URL(path, "https://api.github.com")` and refuses it unless its origin is exactly that. It sends `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, a fixed `User-Agent`, and the token only in `Authorization`, with `redirect: "manual"` and a 30-second limit. It answers `{ status, headers, body }`, with lower-case header names and `body` parsed JSON or `null`, so a redirect is only its status, which the destination reads as a failed read. Its errors hold no token, query or answer text. Nothing changes the host.

## Result and output

| Result                   | Exit                                                                     |
| ------------------------ | ------------------------------------------------------------------------ |
| `delivered`              | 0, after the receipt is written to `--receipt` with `wx` and mode `0600` |
| `refused` at step 1      | 2                                                                        |
| any other `refused`      | 1                                                                        |
| `pending`, `in-progress` | 3: the delivery may be completed by a later call                         |
| `suspended`              | 4: the delivery waits for a person                                       |

For this command only, 3 and 4 mean what the table says; the exit-code comment at the top of `cli/src/cli.mjs` says so beside the existing meaning of 3.

A receipt that cannot be written gives `pending` `receipt-unwritten`, exit 3; the checkpoint stays `verified`, so a repeated call returns the stored receipt. stdout gets one line, `security publish: <status>[ <reason>]`, such as `security publish: refused usage`; at step 13 it is `security publish: refused transfer <reason>`, and the transfer's `field` is not printed. Nothing else is printed. Every reason is a fixed word of the publisher's, `openTransfer`'s or `deliver`'s, so no line, error or exit holds a delivery identity, destination, id, digest, part, finding, count or severity.

Optional telemetry stays independent: the publisher writes no Run Record and imports nothing under `cli/src/factory/` (ADR 0075, "What stays as it is"), and a failing stdout changes neither the receipt nor the exit. For a closed stdout, `cli/bin/agent-kit.mjs` drops the stream's error for `security` alone, so the exit stays the call's own and nothing reaches stderr.

## Unexpected executable changes

The CLI cannot check itself ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 8). Its caller runs the verifier's `check` right before the secrets become reachable and again after use, as `scripts/bind-cli-package.mjs run` does locally. The publisher qualifies age at step 9.

## Dormant, and what changes in the modules it uses

- The build's stage is `dormant`. `eligibility.mjs` exports its stage, frozen, as `BUILD_STAGE`, and `readPolicy` as `readReportingPolicy`; `confidential-destination.mjs` exports `installationRepositories(api)`, the repository listing every page as its own reads take it; `audit-delivery.mjs` exports `executionFault`. Apart from the policy rules below, no result of those modules changes, and each export has a test that it gives what the module's own path gives.
- The test-only `createPublisher({ stage, fetch, env, now, seams })` runs the later steps, with `seams` passed to `openTransfer`; `seams.qualify` also stands in for step 9. `runSecurityPublish` passes the build's stage, the global `fetch`, the real clock and no `seams`, and takes none from its caller. A static test fails if any file outside `scripts/` and the module calls `createPublisher`.
- The importer checks of `scripts/audit-transfer.static.test.mjs`, `scripts/audit-delivery.static.test.mjs`, `scripts/confidential-destination.static.test.mjs` and `scripts/reporting-eligibility.static.test.mjs` exempt `cli/src/security/publisher.mjs` and `scripts/confidential-publisher*.test.mjs` by name, and still fail on any other importer.

## The reporting policy holds the owner and the publisher

With `delivery: confidential`, `cli/reporting-policy.schema.json` requires `owner`, the Reporting destination owner's account id, and `publisher`, the dedicated App's own account id; with `private`, neither may be present. It stays at `version: 1`: the format is on this branch only and in no release. `readPolicy` applies its id and digits rules to both. In Reporting eligibility, row 6 `settings-conflict` also covers `publisher` equal to `owner`, in the same check as destination equal to source, and no other row moves; the publisher's step 6 is the same rule.

## ADR 0019

The publisher is one further subcommand under [ADR 0019](../adr/0019-the-npm-cli-runs-deep-scans.md), amended for #1169: it has no entry in `ALLOWLISTS`, builds no runner of its own and starts no process except age, through `openTransfer`'s `transfer` runner, whose rules do not change.

## The tests

| Suite                                                     | What it holds                                                                                                                                                                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/confidential-publisher.static.test.mjs`          | who imports the module and what it imports; who calls the test factory; no allowlist and no runner; nothing invokes the command; the reasons are fixed words; the ADR amendment                             |
| `scripts/confidential-publisher-order.int.test.mjs`       | each row of the order, reached with no earlier row, over recording secret getters and a recording fake API; the throws before and from `deliver`                                                            |
| `scripts/confidential-publisher-checkpoints.int.test.mjs` | the Checkpoint folder over real files: two processes racing, a killed write, a gap, a damaged revision, links, and each folder rule at step 10                                                              |
| `scripts/confidential-publisher-delivery.int.test.mjs`    | clean, actionable and incomplete-run subjects delivered end to end over the fake GitHub API; a repeat; an unwritable receipt; a failing stdout, and the real bin's closed one                               |
| `scripts/confidential-publisher-api.test.mjs`             | the GitHub API client's headers, origin, redirects and errors                                                                                                                                               |
| `scripts/confidential-publisher-age.int.test.mjs`         | steps 9 to 15 and the three deliveries with the real pinned age and no seams; it skips, saying why, where that age is absent                                                                                |
| `scripts/confidential-publisher-package.int.test.mjs`     | the packed, installed and checked package: `check` refuses a changed file before any credential, then the installed publisher delivers and the installed command refuses `dormant` and `factory-credential` |

The other suites stand in for age through `openTransfer`'s seams, so they run everywhere. Every key is inert and every value made up.
