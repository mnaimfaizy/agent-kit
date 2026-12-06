---
status: accepted
---

# A Stage check is a commit status, and the merge gate checks who wrote it

Review, QA and security each record a **Stage check** on the head commit of a Factory task's pull request: a commit status with the context `factory/review`, `factory/qa` or `factory/security`. The merge gate reads only these statuses, the same way on either Factory engine.

Decided in [Verdicts on the head commit](https://github.com/mnaimfaizy/agent-kit/issues/487), on the map [Wayfinder: Agentic Software Factory](https://github.com/mnaimfaizy/agent-kit/issues/480).

- **States.** `pending` when the Stage starts; `success` or `failure` only from a Stage result a trusted step has validated; `error` when the Stage left no valid result (crash, timeout, malformed report). The Dispatcher counts `failure` as a failed Attempt and treats `error` as a retry.
- **Writer.** The trusted step after the Stage ([ADR 0026](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)), never the agent: the publish job on the Workflow engine, the Dispatcher's publish step on the Orchestrate engine. Each engine writes with one fixed identity, and the merge gate refuses a Stage check whose `creator` is not that identity. On the Orchestrate engine that identity is the PAT's user. On the Workflow engine it is `github-actions[bot]`, which every workflow in the repository granted `statuses: write` shares, so there the creator check alone cannot tell the trusted step from another of the Consumer's own workflows (see Consequences).
- **One head.** A status belongs to one SHA, so every new head, a fix push or a base-branch update alike, starts with no Stage check, and all three Stages run again. Nothing carries over, with one exception added by [ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md): across a clean base-only update (no conflict, and the base side changed none of the pull request's files), the merge gate copies the three Stage checks to the new head, each description with ` (carried from <sha7>)` appended. Before matching a description against the exact values below, the gate strips one such trailing suffix, and only when its `<sha7>` is the previous head the gate itself updated from; any other suffix leaves the description unmatched, which holds the merge.
- **Review.** Findings stay threads ([ADR 0011](0011-every-review-finding-is-a-thread.md)). The Review report gains a strict header line, the result and the head SHA, which the trusted step parses. It fails while any open Finding on that head is above nit; a declined thread the reviewer left silent, which means it agrees, does not count.
- **QA.** Derived from the strict QA Report header ([ADR 0033](0033-qa-report-summary-is-the-post-with-a-strict-header.md)), whose commit must equal the head. Items held for a person are not a failure: the status is `success` with the description `passed; held <n>`, so the gate reads the held count from the status alone and routes the merge to a human. A header saying no manual QA was needed is `success`.
- **Security.** The description is exactly `passed` or `held for a maintainer`: no count, no severity, no link. Findings stay in the private draft advisory. An audit that could not run for a reason outside the refusal list ([ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md), `checks/refusal.mjs`) writes the same `held` text, so a hold does not say which it was. A refused audit (a missing advisories token or Threat pack, a missing credential, a harness not wired) writes `error` with a fixed description and pauses the task.

## Considered Options

- **Check runs.** Rejected. Only a GitHub App can create one, so the Orchestrate engine, writing with the user's own token, could not. And every Actions run is the same "GitHub Actions" App, so the gate could not tell the trusted step's check from one any workflow in the repository wrote ([GitHub facts the factory depends on](https://github.com/mnaimfaizy/agent-kit/issues/483)). A commit status works with any write token and records its creator's login.
- **Reuse the word Verdict.** Rejected. **Verdict** already names the Review responder's answer on one thread (`fixed`, `addressed`, `declined`).
- **Strict re-runs on every base update.** Rejected by [The merge gate](https://github.com/mnaimfaizy/agent-kit/issues/492), which amends this ADR ([ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)): a clean base-only update cannot change what the three Stages judged, and CI still runs on the new head.
- **Held QA items as `failure`.** Rejected. A required status in `failure` blocks the human merge the held items are asking for.

## Consequences

- A fix push, or a base update with a conflict or with base changes to the pull request's files, costs a full review, QA and security run.
- On the Workflow engine, a Consumer workflow that holds `statuses: write` could write a `factory/*` status the gate would accept. v1 accepts that risk, as [ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md) accepts a forged engine comment on the Orchestrate engine: those workflows are the Consumer's own code, reviewed like any other. A distinct writer identity for Stage checks on that engine is left open.
- The merge gate's inputs are three statuses and their creators; it parses no comment.
- A failed `factory/security` on a public repository still says something was held; sharing that text with "could not run for a reason outside the refusal list" is the only blur. A refused audit is `error`, not `failure`, and is told apart on the head.

- **Amended after the review Stage was built ([#509](https://github.com/mnaimfaizy/agent-kit/issues/509)):** the review header is `<!-- agent-kit-review v=1 result=pass|fail head=<40 hex> blocking=<n> -->`, one line under the Review report's title, written only with `factory: true`. `blocking` counts the open Findings above nit. A **nit** is a finding whose thread body starts, on its first line, with `nit:` (after the kit's own "moved here" note, any case): the reviewer's own word is all there is to judge severity by, the Stage result gains no severity key, and a nit stays a thread ([ADR 0011](0011-every-review-finding-is-a-thread.md)).
