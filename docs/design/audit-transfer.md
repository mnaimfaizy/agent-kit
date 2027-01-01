# The sealed transfer

**Built, not wired.** `cli/src/security/audit-transfer.mjs` encrypts one audit subject with one pinned external tool, so the subject can cross from the job that ran the audit to the job that publishes it ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3). Only the publisher's context holds a key that opens it. It is **imported only by the [dormant publisher](confidential-publisher.md)**, which only [a workflow without a Caller](workflow-publication.md#the-workflow) and the dormant [`security publish-local`](local-publication.md#the-publishers-command) call, by the Launcher for a [sealed audit](workflow-publication.md#the-sealed-audit) on either engine, which this build's stage refuses before it starts, and by the Orchestrate engine's [hand-over](local-publication.md), which takes `qualifyTransferTool` alone, to check the host's age binary. No Caller uses any of it. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

It exports `qualifyTransferTool`, `sealTransfer`, `openTransfer`, `checkTransferKey`, `transferKeySet`, `keyId` and `TRANSFER_SIZE`. It uses Node built-ins, the `transfer` runner (`transferRunner` in `cli/src/exec.mjs`), the schema check in `cli/src/harness/custom/schema.mjs`, the key set module `transfer-key-set.mjs`, and `serialise`, `auditEnvelope` and `contradicts` from the audit payload's own modules. Its schemas are `cli/delivery-transfer.schema.json` (the **Transfer record**) and `cli/transfer-key-set.schema.json` (the **Transfer key set**), both at `version: 1`. `transferKeySet` and `keyId` live in `cli/src/security/transfer-key-set.mjs`, which starts no process and which this module re-exports, so that [Reporting eligibility](reporting-eligibility.md) checks a policy's key set without importing the module that runs age.

## The tool

The tool is [age](https://github.com/FiloSottile/age), the reference implementation, pinned at v1.4.0, with hybrid post-quantum recipients (`age1pq1…`) only ([format](https://c2sp.org/age)). It adds no npm dependency (ADR 0001), has one format and one binary per platform, and its release archives carry [Sigsum](https://www.sigsum.org) proofs ([SIGSUM.md](https://github.com/FiloSottile/age/blob/main/SIGSUM.md)).

### Why age, and not another tool

| Option                                                             | Why not                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [rage](https://github.com/str4d/rage)                              | A second implementation of the same format, in Rust, with post-quantum keys from v0.13.0. Its release assets carry no Sigsum proof (v0.13.0 lists archives and packages only), so a pin would rest on its digest alone. The reference implementation gives the same format with a logged release. |
| [GnuPG](https://gnupg.org/documentation/)                          | OpenPGP has many algorithms, modes and packet types, a keyring and an agent on disk, and the version a runner has is the distribution's. Its options would need a narrow profile of the kit's own, which is the kind of choice this module avoids.                                                |
| OpenSSL `cms` ([RFC 5652](https://www.rfc-editor.org/rfc/rfc5652)) | A general container whose security depends on the algorithms and options the caller picks, from a library whose version is the host's. A post-quantum key exchange there is new and build-dependent.                                                                                              |
| Node's `crypto`                                                    | Avoids an external tool only by composing a key encapsulation, a key derivation and an AEAD by hand. That is new cryptography, which the kit does not write.                                                                                                                                      |

age authenticates its header with a MAC and its payload in 64 KiB chunks with ChaCha20-Poly1305 ([format](https://c2sp.org/age)), so a changed byte anywhere fails to decrypt.

### The pins

For each of linux-amd64, linux-arm64, darwin-amd64 and darwin-arm64, the module pins the SHA-256 of the release archive, which an installer checks, and of the `age` binary in it, which `qualifyTransferTool` compares. Any other platform refuses `tool-unapproved`, and so does a distribution's package, whose bytes are not the pinned binary.

<!-- prettier-ignore -->
| Platform | Archive `age-v1.4.0-<platform>.tar.gz` SHA-256 | `age/age` SHA-256 |
| --- | --- | --- |
| linux-amd64 | `63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd` | `6626cb0c408c915ed7a0142e07a372407b7026acc851ae9850bdfed17f5707af` |
| linux-arm64 | `2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436` | `e4421cf4609c8a83ed592883e4db33e52749652dd112278acadd86af89cbebec` |
| darwin-amd64 | `1e85787809b37cd1917f67029f47f47ee9c9940545beb1f60e08ee5feac3fade` | `25b244c6fca260dd487b6374b735cee50846462a2c8a9c15c476decd275bfca4` |
| darwin-arm64 | `4df1e454ac5385da12332df159e74c1c834cd59aac80dc084d0dcac3a9ce4876` | `07af3c9eb6db71ff3a59ab89a08fa7af08bd80bbf4d8295b1c5fe0a61de2dc81` |

### The Sigsum check

The pull request that moves a pin runs this for every pinned archive, and its reviewer runs it again, with the key from `SIGSUM.md` in `age-sigsum-key.pub`:

```bash
sigsum-verify -k age-sigsum-key.pub -P sigsum-generic-2025-1 <archive>.proof < <archive>
```

It shows that the archive was logged under that key, not that it was built reproducibly.

### What a pin costs

Each age update is a kit release that moves every pin by hand; Dependabot does not. A Consumer needs that exact release, so takes no age fix before it. Nothing revokes a pin: a pinned release later found vulnerable passes until a kit release moves it. The maintainer watches age's releases and advisories.

### Checked before every use

`qualifyTransferTool(path)` answers `{ ok: true }` or refuses `tool-unapproved`. The path must be absolute and equal to its `realpath`, and a regular file: a package manager's link refuses on purpose, so pass the real file. The file and its folder are owned by the running user or root and are not writable by group or others. Each folder above is owned by the user or root and is not writable by others unless it is sticky, as `checkPrefixPermissions` in `scripts/verify-cli-package.mjs` checks a prefix. Its SHA-256, read once from one open file, is this platform's binary pin.

Seal, open and the key check qualify the tool again right before each age run. A process running as the same user, or as root, can still replace the file in between: the check shows the bytes read, not the bytes that run.

### Its runner

`transferRunner(path, { spawn, spawnAsync })` in `cli/src/exec.mjs` is the `transfer` runner ([ADR 0019](../adr/0019-the-npm-cli-runs-deep-scans.md), amended #1161). It runs only the file at `path`, and takes only `-e -r <recipient>` (encrypt, plaintext on stdin) and `-d -i - <ciphertext path>` (decrypt, identity on stdin); both write to stdout. Its refusal message names no argument.

- The child's environment is exactly `{ AGE_PQC_REQUIRED: "YES", PATH: "" }`. It does not use the other runners' environment, which passes on `process.env`. With `PATH` empty, age can look up no plugin.
- stdout is collected as bytes and capped at `TRANSFER_SIZE` + 4,096 bytes; stderr is not read. A run is killed after 60 seconds.
- A run that exits non-zero, is killed or passes its cap is `{ ok: false }`, and what it wrote is dropped unread.
- It is on no allowlist: `allowedCommands("transfer")` throws, and every other runner refuses `age` by name or path.

On the pinned linux-amd64 release, `age -d -i - <file>` reads the identity from stdin, and age seals and opens with that environment alone, in an empty root file system with no network.

### The test image

`docker/test.Dockerfile` fetches the pinned linux-amd64 archive with `python3`, checks it with `sha256sum -c`, checks the extracted `age` the same way, and installs `age` and `age-keygen` in `/usr/local/bin`. It sets `AGENT_KIT_REQUIRE_AGE=1`, so the suites that need a real age never skip there. `scripts/test-image.static.test.mjs` fails when either digest differs from the module's pins. Elsewhere those suites take the binary from `AGENT_KIT_TEST_AGE`, or skip and say why. Nothing downloads age at run time.

## The sealed transfer

`sealTransfer({ tool, keys, record, subject, now })` gives `{ ok: true, ciphertext }`, the age encryption to the active key of one plaintext:

```
serialise({ version: 1, record, subject }), padded with ASCII spaces to TRANSFER_SIZE bytes
```

`serialise` is the audit payload's canonical form, which never ends in a space. The **Transfer record** is `{ version: 1, execution, destination, key, expires_at, subject: { kind, sha256, size } }`: the Execution identity, the destination's numeric id, the sealing key's id, an expiry in epoch milliseconds, and the subject's `kind` (`incomplete-run` when it has `refusal`, else `payload`) with `subjectDigest(subject)`.

### Limits

- `TRANSFER_SIZE` is 1,048,576 bytes, sixteen times the Report issue's `BODY_LIMIT`. Every plaintext is exactly that size. Between the two limits, the destination delivers the execution entry and refuses the report issue, as it does today.
- A larger plaintext refuses `oversized` at seal, without an age call, and nothing is cut. As after any refused seal, the job hands over nothing, and the publisher records the execution `nothing-handed-over` from the [Execution facts](confidential-publisher.md#the-execution-facts).
- **An execution with no record.** Under Confidential delivery every execution leaves one Execution entry (ADR 0075 point 2), with one exception: an execution whose transfer passed its own `expires_at`, was lost, or never matched its recorded size and SHA-256 before an entry was written. The publisher refuses such a transfer with a reason that is not final and writes nothing. A person decides, with a Closing decision, [ADR 0075 point 4](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit), which is not built. A transfer the publisher refuses for good is recorded `transfer-refused` ([step 13](confidential-publisher.md#step-13-the-transfer)).
- `openTransfer` takes the ciphertext as a file path, and a file over `TRANSFER_SIZE` + 4,096 bytes refuses `oversized` before it is read. One post-quantum stanza, the header MAC and the chunk tags fit that margin.
- An observer learns that a transfer exists, when, and its fixed size. The ciphertext names neither the recipient nor the key id.

### Seal refusals

In order: `tool-unapproved`; `no-active-key`; `malformed` when the record or subject fails its schema or version, or `record.subject` is not the subject's kind and digest; `binding-mismatch` when `record.key` is not the active key's id; `expired` when `now` is at or past `record.expires_at`; `oversized`. An age run that fails throws an error that holds none of age's output.

## Open, and its refusals in order

`openTransfer({ tool, keys, identities, expected, ciphertext, now })`. `identities` maps key ids to secret identities, as a `Map` or a plain object. `expected` comes from the caller's trusted state, never from the transfer: `execution` (the Execution identity), `destination`, `not_after` (the last moment it may be opened) and, optionally, `key`, for a recovery that names its transfer's key. The [publisher](confidential-publisher.md) gives `not_after` from its `--not-after`.

With `expected.key`, only that key is tried. Without it, every key that may open now and whose identity is held, in key-set order: the active key and each retiring key before its `until`, one age call each. The first that decrypts is the opening key. The ciphertext does not say which key it needs, so without `expected.key` a transfer sealed to a revoked or expired key refuses `unopenable`, or `wrong-key` when no key may be tried. `unopenable` does not show tampering: a key whose identity is not held gives it too.

| Order | `reason`           | Refused when                                                                                                                                                                          |
| ----- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `tool-unapproved`  | the tool does not qualify again                                                                                                                                                       |
| 2     | `oversized`        | the ciphertext file is over the bound                                                                                                                                                 |
| 3     | `expired`          | `now` is at or past `expected.not_after`                                                                                                                                              |
| 4     | `wrong-key`        | `expected.key` is given and is not in the key set                                                                                                                                     |
| 5     | `key-revoked`      | `expected.key` is revoked; nothing is decrypted                                                                                                                                       |
| 6     | `expired`          | `expected.key` is retiring and `now` is at or past its `until`                                                                                                                        |
| 7     | `wrong-key`        | no key may be tried: `expected.key`'s identity is not held, or, without it, no key that may open now has a held identity                                                              |
| 8     | `unopenable`       | no key tried decrypts: another recipient, a revoked or expired key, a changed or cut ciphertext, not age, or a ciphertext path that is missing or not a regular file (age is not run) |
| 9     | `malformed`        | the plaintext is not `TRANSFER_SIZE` bytes, the rest after the padding is not canonical, or the record or subject fails its schema or version, a no-result subject included           |
| 10    | `binding-mismatch` | `record.execution` or `record.destination` differs from `expected`, `record.key` is not the opening key, or `record.expires_at` is later than `expected.not_after`; names the field   |
| 11    | `expired`          | `now` is at or past `record.expires_at`                                                                                                                                               |
| 12    | `digest-mismatch`  | the subject's kind, SHA-256 or size differ from `record.subject`                                                                                                                      |

Otherwise it gives `{ ok: true, record, subject }`, which `deliver` checks as it does today. A refusal holds only `ok`, `reason` and, at 10, `field`: never age's output, a key, an identity, an id or anything from the subject. A key set, identities, `expected`, path or clock that is not valid throws a `TypeError` naming no value, before any row: they come from the caller's own state.

An identity reaches age only on stdin, never on disk. An open writes no file, so one killed part-way leaves at most the ciphertext file.

## What stays unproven

Opening and the binding show that the transfer was sealed to a Consumer key and names this execution and destination, so a genuine transfer replayed from another execution, destination or key refuses. They do not show who sealed it: anyone with the public recipient, the audit's own context included, can seal one naming this execution. That rests on where the publisher takes the ciphertext from, which is the wiring work's, and on sender attestation, out of scope.

## Keys

- **The Transfer key set** is `{ version: 1, keys: [{ id, recipient, state, until }] }`. `state` is `active` (at most one), `retiring` (with `until`, and only then) or `revoked`. `id` is `keyId(recipient)`: `sha256:` and the hex SHA-256 of the recipient's UTF-8 bytes. Ids and recipients are unique and post-quantum; an X25519 recipient refuses. `transferKeySet(value)` throws a `TypeError` that names no value on any other input.
- **Its place.** The key set is the reporting policy's `transfer_keys`, required with `delivery: confidential` ([the reporting policy](reporting-eligibility.md#the-reporting-policy)). A policy whose key set `transferKeySet` refuses is `settings-invalid`. A set with no `active` key is still a valid policy: Reporting eligibility refuses a new run `no-active-key`, and the publisher still reads the set. The publisher takes it from the current policy its caller gives, so a key revoked since the run was admitted reads as revoked.
- **Who holds which half.** The public recipient sits in trusted configuration for the sealing step. The secret identity is held only in the publisher's context, never by the audit's job or agent (ADR 0075 point 3).
- **Rotation.** A new key is added as `active`; the old one becomes `retiring` with an `until`, the Consumer's choice, and opens old transfers until then. A new seal goes to the active key.
- **Revocation.** A revoked key opens nothing, even when its identity is held. A transfer in flight when its key is revoked is never opened. Before `--not-after`, the publisher records it `transfer-refused` unless another held key opens it; after it, the refusal is `expired` and waits for a person. A new audit needs fresh approval (ADR 0075 point 4). Revoking the only active key makes every seal refuse `no-active-key`, so a run that seals after it hands over nothing and is recorded `nothing-handed-over`, and Reporting eligibility refuses every run after it `no-active-key` before it starts.
- **Checking a key without revealing it.** `checkTransferKey({ tool, keys, id, identity })` answers only `{ id, ok }`: `false` with no age call when `id` is not in the set or is revoked, otherwise whether a fresh random probe sealed to its recipient opens with the identity. Its probe's ciphertext is the one file it writes, in a private temporary folder it removes. An identity that is not one line of an age post-quantum secret key answers `false`, as does a tool that does not qualify.
- **Generation.** The kit never generates, stores or prints a real key. Tests make inert keys with `age-keygen` at test time and hold them in memory only; none is committed.

## Dormant

Later work wires it in: the artifact step and its ADR 0061 exception, the sources of `expected`, and the fact `encrypted-transfer`. The Orchestrate engine hands over a sealed transfer too, never local plaintext ([Local publication](local-publication.md)).

## Tests

- `scripts/audit-transfer.test.mjs`: the key set and the module it lives in, the seal refusals in order, and the `transfer` runner with a fake process.
- `scripts/audit-transfer-open.int.test.mjs`: the twelve open rows in order, with a fake age and every later row's fault present.
- `scripts/audit-transfer-age.int.test.mjs`: round trips, rotation, revocation, tampering, sizes, the tool check and the key check, with the real pinned age.
- `scripts/audit-transfer.static.test.mjs`: nothing but its suites, the publisher, the Launcher, its sealed run and the Orchestrate engine's hand-over imports the module, the last for `qualifyTransferTool` alone, nothing but it and its suites names `transferRunner`, and ADR 0019's amendment.
