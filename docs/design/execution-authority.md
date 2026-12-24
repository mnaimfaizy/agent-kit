# Execution authority

**Built, not wired.** `cli/src/factory/security/attribution.mjs` decides whether the evidence a reader holds attributes one security result to an authorised, completed run of the security Stage for its Claim and head ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md), point 9), and whether its Delivery receipt counts for that run. Nothing imports it: no sweep, gate, reader or command calls it, so no Consumer or Factory behaviour changes until later work wires it in. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

| Export                                | What it does                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `executionAuthority(input)`           | The result for one security result. Synchronous; it never throws and never changes its input. It holds no profile as shown, so it never gives `progress`.                                        |
| `createExecutionAuthority({ shown })` | Test only: the same call with `shown`, a list of `workflow` and `orchestrate`, held as shown. It throws on any other value. A static test fails on any caller outside `scripts/` and the module. |

The module reads nothing but `cli/delivery-receipt.schema.json` at import, through `problems` (`cli/src/harness/custom/schema.mjs`), and joins a receipt with `deliveryIdentity` from `cli/src/security/audit-delivery.mjs`. It adds no dependency or schema.

## 1. The input, and who may supply it

`executionAuthority(input)` takes exactly these keys. The input must be plain data: an array where a list is named, otherwise an object whose prototype is `Object.prototype` or `null`, with only own, enumerable, string-keyed data properties. The module copies the whole input once, before any check, reading each value from its descriptor, so no getter or proxy trap runs. An accessor, a symbol key, a non-enumerable key, another prototype, a proxy, a function, a sparse array, a cycle, nesting deeper than 64 objects or arrays, or an error while copying, anywhere in the input, is row 1.

The caller, a reader that can move or merge a task, passes only what it read from the trusted source below, never a label, a description or text from a run; the module cannot tell who supplied a value. Above all, `applicability.delivery: "private"` turns every check off, so the wiring takes it only from the [Reporting eligibility](reporting-eligibility.md) result recorded for this run (`admitted` gives `confidential`, `not-in-force` gives `private`). A `refused` eligibility result is no audit execution ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 6) and is never passed in.

| Key              | Form                                                                                                                                                                                                   | Trusted source                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `applicability`  | `{ delivery: "private" }` exactly, or `{ delivery: "confidential", profile, destination, head, claim }`: `workflow` or `orchestrate`, the destination's numeric id, the 40-hex head, the Claim's nonce | the eligibility result, its policy, and the reader's own read                                                           |
| `task`           | `{ issue, source }`: positive integers                                                                                                                                                                 | the tracker read                                                                                                        |
| `revision`       | `{ mode, head, base }`: `pr` or `full`, 40-hex `head`, and 40-hex `base` in `pr` mode only                                                                                                             | the engine's record of what it dispatched                                                                               |
| `implementation` | a string in the Execution identity's key pattern                                                                                                                                                       | trusted state                                                                                                           |
| `claim`          | `{ issue, engine, claim, stage, created, expires, released, voided }`, as `claimsOf` reads it; times in milliseconds, `released` absent while the Claim is open, `voided` a boolean                    | the engine's own Claim comment ([ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)) |
| `execution`      | a list of evidence items, below                                                                                                                                                                        | see the kinds                                                                                                           |
| `attempt`        | `{ newest }`: the newest attempt of the Claim's run, a positive integer                                                                                                                                | the platform or host                                                                                                    |
| `delivery`       | a Delivery receipt, or `null`                                                                                                                                                                          | the publisher                                                                                                           |
| `carry`          | `null`, or `{ to, recorded, carried, delivered, descends, overlap, resolved }`: three revisions of 7 or 40 lower-case hex (`carried` may be `null`), a Claim nonce or `null`, three booleans           | the gate's own marker, its compare read and its resolve notes                                                           |

Every key is required; only `delivery` and `carry` may be `null`. The nonces take the Claim marker's value form. A receipt must pass the schema, and the code also checks what the schema subset cannot say: its ids are positive integers, `confirmed` is an integer, and `base` comes with `pr` mode only.

`execution` holds at most one `{ kind: "status", claim }`, the engine's newest security status on `revision.head`, with `claim` the nonce it names or `null`; and every `{ kind: "platform" | "host", claim, source, mode, head, base, key, implementation, attempt, completed, at }` of the Claim's run, of every attempt. `platform` is the Workflow engine's record of the protected run, `host` the Orchestrate engine's; `key` is the Execution identity's key and `at` the time the run ended. Nothing produces either kind yet.

Before row 11, items of an attempt below `attempt.newest` are left out: an older attempt never counts, and never disqualifies a newer one. In rows 13 and 16 to 21, an item is a `platform` or `host` item that is left; only row 14 reads the status.

## 2. The result, and the order of checks

```json
{
  "version": 1,
  "decision": "not-in-force | progress | hold | refuse",
  "reason": "<an id below, or null>",
  "authority": "creator | attributed | unattributed",
  "delivery": "not-required | confirmed | unconfirmed"
}
```

The result never holds an id, revision, key, time or destination. `refuse` is an adverse observation: the evidence shows the result is not this Claim's, this head's or this execution's, or not of a completed run within its Claim. `hold` is missing, unshown or contradictory evidence; no record wins for being newer. Neither is the refusal before provider use, and `refuse` never maps to Execution `refused`.

The checks run in this order, and the first failure gives `decision` and `reason`. `authority` is `attributed` only when every row in column A passes, and `delivery` is `confirmed` only when every row in column D passes. Every row is in A or D, so `progress` is reached exactly when both pass. The table is written once in the module, each row beside its columns.

| #   | A   | D   | Decision     | `reason`               | When                                                                                                                                                                                                                           |
| --- | --- | --- | ------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | ✓   | ✓   | refuse       | `input-invalid`        | the input is not plain data, holds another top-level key, or `applicability` is missing or breaks its form                                                                                                                     |
| —   |     |     | not-in-force | `null`                 | `applicability.delivery` is `private`; no other key is judged, and any may be absent; row 1 still applies to the whole input                                                                                                   |
| 2   | ✓   | ✓   | refuse       | `input-invalid`        | another key is missing, holds an unknown key or breaks its form, a receipt included                                                                                                                                            |
| 3   | ✓   |     | refuse       | `claim-mismatch`       | the Claim's nonce, stage (`security`), issue or engine (the profile) is not the one judged                                                                                                                                     |
| 4   | ✓   |     | refuse       | `claim-void`           | `claim.voided` is true                                                                                                                                                                                                         |
| 5   | ✓   |     | hold         | `disagreement`         | `claim.released` is `deferred`                                                                                                                                                                                                 |
| 6   | ✓   |     | refuse       | `claim-not-completed`  | `claim.released` is present and is not `done`                                                                                                                                                                                  |
| 7   | ✓   | ✓   | refuse       | `head-changed`         | `applicability.head` is not `revision.head` and `carry` is `null`                                                                                                                                                              |
| 8   | ✓   | ✓   | refuse       | `suffix-only`          | `carry.to`, `carry.recorded` or `carry.carried` is seven characters                                                                                                                                                            |
| 9   | ✓   | ✓   | hold         | `reader-disagreement`  | `carry.carried` is `null` and `carry.recorded` is not `revision.head`                                                                                                                                                          |
| 10  | ✓   | ✓   | refuse       | `carry-unsupported`    | `carry.to` is not `applicability.head` or is `revision.head`, `carry.carried` is not `null`, `descends` is not true, `overlap` is not false, or `resolved` is true                                                             |
| 11  | ✓   | ✓   | hold         | `execution-missing`    | no item is left                                                                                                                                                                                                                |
| 12  | ✓   | ✓   | refuse       | `status-only`          | only a status is left                                                                                                                                                                                                          |
| 13  | ✓   | ✓   | refuse       | `stale-execution`      | an item names another Claim                                                                                                                                                                                                    |
| 14  | ✓   |     | hold         | `disagreement`         | the status names another Claim or none, or there is no status                                                                                                                                                                  |
| 15  | ✓   |     | refuse       | `stale-execution`      | an item's `at` is before `claim.created` or after `claim.expires`                                                                                                                                                              |
| 16  | ✓   | ✓   | refuse       | `execution-mismatch`   | an item's `head`, `source`, `mode` or `base` differs from `revision` or `task`                                                                                                                                                 |
| 17  | ✓   |     | refuse       | `execution-mismatch`   | an item's `implementation` is not `implementation`, or its kind is not the profile's (`platform` for `workflow`, `host` for `orchestrate`)                                                                                     |
| 18  | ✓   |     | refuse       | `not-completed`        | an item's `completed` is false                                                                                                                                                                                                 |
| 19  | ✓   | ✓   | hold         | `disagreement`         | two items differ in `key`                                                                                                                                                                                                      |
| 20  | ✓   |     | hold         | `disagreement`         | two items differ in `attempt` or `at`, or an item's `attempt` is above `attempt.newest`                                                                                                                                        |
| 21  |     | ✓   | refuse       | `foreign-receipt`      | the receipt's `execution` is not the Execution identity built from `task`, `revision` and the items' one `key`, its `destination` is not `applicability.destination`, or its `delivery` is not `deliveryIdentity` of those two |
| 22  |     | ✓   | refuse       | `carry-unsupported`    | `carry` is present and `carry.delivered` is not this Claim's nonce                                                                                                                                                             |
| 23  |     | ✓   | hold         | `delivery-unconfirmed` | `delivery` is `null`                                                                                                                                                                                                           |
| 24  | ✓   |     | hold         | `attribution-unshown`  | the module does not hold the profile as shown                                                                                                                                                                                  |
| —   |     |     | progress     | `null`                 | every check above passed                                                                                                                                                                                                       |

Three readings the table leaves to the code, each taking the side that never lets a fact pass on less evidence:

- **A row that cannot be judged fails.** After row 1 or 2 nothing else is read, so both facts fail. A row about items fails when no item is left, and row 21 fails when the items do not share one `key`.
- **A nonce names this Claim** only when it is both `applicability.claim` and `claim.claim` (rows 13, 14 and 22), so a Claim comment that is not the one judged never confirms a delivery.
- **No status** is a hold under row 14, as a status that names none is.

The D rows decide which execution and head the receipt counts for, so a late, incomplete or unattributed run keeps a confirmed delivery (ADR 0075 point 2), and neither fact is inferred from the other. A receipt carries no digest, and a Delivery identity accepts one digest only, so row 21 joins on the Delivery identity. Row 22 compares no clock and makes no Delivery identity public: the gate's marker names the Claim whose delivery was confirmed before it asked for the update, and row 21 still joins the receipt.

## 3. Closed Claims

An open Claim, or one released `done`, passes rows 3 to 6: authority survives the Claim's closing. A released marker is never released again, and a Claim someone else edited is void ([ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)). So a "reopened" Claim is row 4, a superseded one row 3, and a cancelled, expired, restarted or lost-race one row 6.

## 4. Attribution stays held, and what is not shown

The module's list of profiles whose attribution has been shown is empty, so through `executionAuthority` the fully valid input gives `hold` `attribution-unshown` and nothing gives `progress` or `authority: "attributed"`: no security pass can be established where Confidential delivery is in force. `createExecutionAuthority({ shown })` is the only way to reach `progress`, and only the suites under `scripts/` call it. Only a later reviewed change citing a qualification result on the real platform may add a profile; the wiring does not.

The tests show only that the function decides as the table says. They do not show whether an engine can produce a `platform` or `host` item, whether one survives a rerun or expiry, or whether another writer can make an equal one: attribution on the real platform has not been observed. Row 15 compares times from three sources, the tracker (`created`), the sweep (`expires`) and the platform or host (`at`); the wiring names how far they may differ. Nothing here relies on a GitHub field as proof of which workflow, job or account wrote a status, result or receipt, and who wrote a receipt stays open (ADR 0075, "Open mechanisms").

## 5. How the result reaches the outcome

Once wired, the sweep passes `authority` and `delivery` to `securityOutcome` (`cli/src/factory/security/outcome.mjs`) as given; today it passes `creator` and `not-required`. The module returns no action or hold, and does not import the outcome. `not-in-force` gives today's inputs, `creator` and `not-required`. Any other decision gives values the outcome reads as Confidential delivery in force, and its holds follow from them.

Execution `running`, `refused` and `ended` read neither fact. With `before-launcher`, only `progress` and `not-in-force` leave the free retry; under Confidential delivery the production export gives neither, so a failure before the Launcher is held. Once wired, a reader that does not call `securityOutcome` counts a pass only on `progress`, or on `not-in-force` with today's creator check, and label reconciliation never grants merge eligibility from it.

## The tests

`scripts/execution-authority.test.mjs` (each row and condition, first failure, the independence of the two facts, attempts, closed Claims, carry-over and the production export), `scripts/execution-authority-generated.test.mjs` (every key of a valid input alone and in pairs, against a reference written from the table in the test, mapped through `securityOutcome` for all six Executions) and `scripts/execution-authority.static.test.mjs` (nothing imports the module or calls the test factory, and what the module imports). Every value in them is made up.
