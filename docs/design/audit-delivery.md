# Audit delivery transitions

**Built, not wired.** `cli/src/security/audit-delivery.mjs` holds the transitions that make a Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md)) once and count it only once it is read back. It is imported only by the dormant publisher, which nothing calls ([design](confidential-publisher.md)): no engine or reusable workflow imports it, so no Consumer sees a change. Its store and Reporting destination are injected: the publisher gives it a Checkpoint folder and the [confidential destination](confidential-destination.md), and the suites give it the fakes in `scripts/audit-delivery-fakes.mjs`. A real destination still has to show safe serialisation and crash recovery when writes are concurrent or their outcome is ambiguous (ADR 0075, "Open mechanisms"); until it does, nothing should be delivered through it. It builds on the [audit payload](audit-payload.md), and the terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## The calls

| Export                                                              | What it does                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deliveryPublisher({ store, destination, clock, holder, leaseMs })` | Returns `{ deliver(request), cancel(delivery) }` over the injected adapters. It throws a `TypeError` when one is missing or `leaseMs` is not a positive integer, and `deliver` or `cancel` rejects with a `TypeError` when `clock()` gives no safe integer or `holder()` gives no non-empty string: a programming error, not a delivery result. |
| `deliveryIdentity(execution, destination)`                          | The **Delivery identity**: the lower-case hex SHA-256 of `serialise({ version: 1, execution, destination })`. The digest is not part of it.                                                                                                                                                                                                     |
| `subjectDigest(subject)`                                            | `{ sha256, size }` of `serialise(subject)`.                                                                                                                                                                                                                                                                                                     |
| `incompleteRunSubject(envelope)`                                    | `{ version: 1, envelope, refusal: { part: "run", reason: "run-not-completed" } }` for an envelope `auditEnvelope` accepts whose run did not complete.                                                                                                                                                                                           |
| `checkpointKey(delivery)`, `DELIVERY_LEASE_MS`                      | The store key of a checkpoint, `audit-delivery-<delivery identity>`, and the default lease, 10 minutes.                                                                                                                                                                                                                                         |

`deliver` takes `{ execution, destination, subject, parts, cause }`: the **Execution identity**, the destination's numeric id, the subject, the part names in order, and an optional `cause` of `delivery` or `recovery` recorded on the attempt. `cancel` takes a delivery identity.

Four schemas at `version: 1`, each refusing any other version, ship beside the payload's: `cli/delivery-execution.schema.json`, `cli/delivery-incomplete-run.schema.json`, `cli/delivery-checkpoint.schema.json` and `cli/delivery-receipt.schema.json`. A schema that holds another repeats it, since the schema subset of `cli/src/harness/custom/schema.mjs` cannot reference one, and a test keeps each copy equal to its source.

## What a delivery is bound to

- **Execution identity**: `version`, `source` (the audited repository's numeric id), `mode`, `head`, `base` in `pr` mode only, and `execution`, an opaque key the host gives for the authorised execution. It has no attempt number: a repeated publish or a recovery has the same identity, and a new audit run gets a new `execution`.
- **Subject**: a payload `auditPayload` accepted, or an incomplete-run subject. Its envelope must match the execution identity's source, mode, head and base.
- **Parts**: `execution` exactly once and `report` at most once, in the caller's order. An incomplete-run subject has `execution` only. The library never decides which audit has findings to act on.

## The adapters

| Adapter       | Calls                                                                                                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`       | `get(key)`; `put(key, value, { expect })`, where `expect` is the revision read or `null`. Only `true` is a win and `false` a lost race; a throw or any other answer is an unconfirmed write.         |
| `destination` | `check()` → `{ id, boundary }`; `probe({ delivery, part })` → `{ found: "none" }`, `{ found: "many" }` or `{ found: "one", record }`; `create({ delivery, part, digest, subject })` → `{ outcome }`. |
| `clock`       | The time, in milliseconds since the epoch.                                                                                                                                                           |
| `holder`      | A fresh random holder id for each call.                                                                                                                                                              |

A record matches when it has this delivery identity, this part, this digest, `version` `1` and the writer `publisher`. A probe or `check()` that throws, or answers in another shape, is unreadable. A `check()` that answers another id, or a boundary other than `approved`, is a changed destination. A record whose `writer` is none of `publisher`, `other` or `unknown` is read as `unknown`. A `create` answer other than `created` or `refused`, or a throw, is unknown; only `refused` means nothing was written.

## States

| State       | Proves                                                                                         | Does not prove                                                            |
| ----------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `reserved`  | No part is `intended` or `confirmed`, so no create came from this checkpoint.                  | Anything about the Reporting destination: it is probed before any create. |
| `writing`   | A create may have been sent for each `intended` part, and each `confirmed` part was read back. | Whether an `intended` part's create landed.                               |
| `verified`  | Every part was read back as one matching record, and a `check()` after that passed.            | That the records stay unchanged, or which writer issued the receipt.      |
| `suspended` | No new intent is stored, and the receipt is dropped.                                           | Anything about the report or the destination.                             |
| `cancelled` | It was cancelled while no part was `intended` or `confirmed`.                                  | That no other writer wrote a record.                                      |

The checkpoint holds the delivery and execution identities, the destination id, the digest and size, each part's status (`planned`, `intended` or `confirmed`), the state, the holder and the time its lease ends, the revision, the receipt once `verified`, and one entry per attempt with its number, start time, optional cause and the state it left. It never holds the subject or text from it.

## Transitions

A request is checked in this order: its inputs; the stored checkpoint; its digest and parts against the checkpoint's, then `suspended`; the lease; reconciliation, one probe of every part in order; the creates, one part at a time; and verification. Every checkpoint change is one conditional write on the revision just read. A call that holds the lease and ends with anything but `delivered` gives it back by a write that changes only the holder and the lease; if that write is lost, the lease runs out.

The table below gives each transition with the code that takes it, so a reader can match each one.

| From                              | When                                                               | Answer                                                                         | Code                                              |
| --------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------- |
| none                              | a request                                                          | `reserved`, attempt 1, held by this call                                       | `take`                                            |
| `reserved`, `writing`             | another holder's lease is live                                     | `in-progress`                                                                  | `take`                                            |
| `reserved`, `writing`             | the lease has expired or was released                              | the same state, held, the next attempt                                         | `take`                                            |
| `cancelled`                       | a request                                                          | `reserved`, held, the next attempt                                             | `take`                                            |
| any                               | another digest, size or parts                                      | refused `digest-mismatch` or `parts-mismatch`                                  | `deliver`                                         |
| `suspended`                       | a request                                                          | refused `suspended`, with no probe and no create                               | `deliver`                                         |
| `reserved`, `writing`, `verified` | `many`, or a record by `other` or `unknown`                        | `suspended` (`ownership-uncertain`)                                            | `RECONCILE` `ownershipUncertain`                  |
| `reserved`, `writing`, `verified` | a record of another delivery, part, digest or version              | `suspended` (`content-incompatible`)                                           | `RECONCILE` `contentIncompatible`                 |
| `writing`, `verified`             | a `confirmed` part is not found                                    | `suspended` (`record-missing`)                                                 | `RECONCILE` `confirmedMissing`                    |
| `reserved`, `writing`             | a `planned` part matches, unless every part is planned and matches | `suspended` (`ownership-uncertain`)                                            | `RECONCILE` `plannedFound`                        |
| `reserved`, `writing`, `verified` | a probe or `check()` is unreadable                                 | `pending` (`destination-unreadable`)                                           | `RECONCILE` `destinationUnreadable`, `checkStops` |
| `reserved`                        | every part is planned and matches                                  | verification with no create                                                    | `RECONCILE` `foundWithNoIntent`                   |
| `writing`                         | an `intended` part is not found                                    | `pending` (`write-unconfirmed`), and nothing is created in the call            | `RECONCILE` `intentNotFound`                      |
| `writing`                         | an `intended` part matches                                         | that part `confirmed`                                                          | `proceed`                                         |
| `reserved`, `writing`             | a `planned` part is not found                                      | `check()`; store the part `intended`; `create`; `check()`; probe it            | `createOnce`                                      |
| `writing`                         | after the create, the probe matches                                | that part `confirmed`                                                          | `afterCreate`                                     |
| `writing`                         | after the create, `refused` and not found                          | the part `planned`, `reserved` if nothing else is; `pending` (`write-refused`) | `afterCreate`                                     |
| `reserved`, `writing`             | every part read back in this call after its last create            | `check()`                                                                      | `verify`                                          |
| `reserved`, `writing`             | that `check()` passes                                              | `verified` with its receipt; `delivered`                                       | `verify`                                          |
| `verified`                        | reconciliation finds every part matching and `check()` passes      | `delivered` with the stored receipt, and no write                              | `verify`                                          |
| none                              | `cancel`                                                           | `cancelled`, and nothing is stored                                             | `cancel`                                          |
| `reserved`, `cancelled`           | `cancel`                                                           | `cancelled`; a holder's later intent write then loses                          | `cancel`                                          |
| `writing`                         | `cancel`                                                           | `pending` (`cancel-after-write`)                                               | `cancel`                                          |
| `verified`                        | `cancel`                                                           | as a replay: `delivered` only after read-back and `check()`                    | `cancel`, `proceed`                               |
| `suspended`                       | `cancel`                                                           | refused `suspended`                                                            | `cancel`                                          |

After a create, any other result ends the call with the part still `intended`: not found after an answer other than `refused` is `pending` (`write-unconfirmed`); found after `refused` suspends as `ownership-uncertain`; `many`, another writer or other content suspends; unreadable is `pending`. A `check()` that gives another id or a changed boundary, at any point, suspends as `destination-changed`.

### Why an `intended` part is never created again

Before each create, this call's own winning conditional write has stored the part as `intended`. After it, the outcome may be unknown: the response was lost, the create landed late, or it was never sent. A later call that does not find the record cannot tell these apart, and a second create could file a second record. So the part stays `intended` and the call answers `pending`; it completes only if a later probe finds the record. Only a definite `refused`, with no record found, frees the part to be created again.

### What waits for a person

- a `suspended` delivery;
- a part that stays `intended` because no probe ever finds it: its create was lost before it was sent, its intent write was unconfirmed and no create followed, or a definite refusal could not be stored.

None of these makes a duplicate. A person reconciles each one (ADR 0075 point 4); that is not part of this module.

## Results and the receipt

A call returns one of `{ status: "delivered", receipt }`, `{ status: "pending", reason }`, `{ status: "in-progress" }`, `{ status: "cancelled" }`, `{ status: "suspended", reason }` or `{ status: "refused", reason }`. Only `delivered` confirms a delivery.

| Status      | Reasons                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refused`   | `input-invalid`, `execution-mismatch`, `version-unsupported`, `checkpoint-damaged` (never repaired), `digest-mismatch`, `parts-mismatch`, `suspended` |
| `pending`   | `store-unavailable`, `destination-unreadable`, `write-unconfirmed`, `write-refused`, `cancel-after-write`                                             |
| `suspended` | `destination-changed`, `ownership-uncertain`, `content-incompatible`, `record-missing`                                                                |

The **Delivery receipt** holds `version` `1`, the delivery identity, the execution identity, the destination id that the `check()` after read-back gave, and `confirmed`, the time. It holds nothing derived from the subject and lists no parts, so it does not say whether the audit had findings. No result, refusal or receipt carries a value from the subject; whether any of it reaches a public log is for the code that calls the module, under [ADR 0059](../adr/0059-a-pr-audits-public-output-carries-no-count-or-severity.md).

## Tests

`scripts/audit-delivery-transitions.static.test.mjs` takes each transition, each case after a create, and each reason, and checks the answer, the stored checkpoint, and the order and number of calls. `scripts/audit-delivery-interleave.static.test.mjs` runs calls concurrently under a seeded scheduler with faults and lease expiry, and checks after every step that no part has a second create that was not refused, and that no `delivered` came without a full read-back. `scripts/audit-delivery.static.test.mjs` covers the schemas, the identities and the receipt. Every subject is built from a copy of `full-clean`, `full-medium` or `pr-introduced` with a marker planted, and no test reaches a network.
