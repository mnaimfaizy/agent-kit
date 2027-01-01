---
status: accepted
---

# The Workflow engine's Dispatcher is one queued sweep over the tracker, holding only `GITHUB_TOKEN`

On the Workflow engine the Dispatcher is one workflow, `factory-dispatcher`. Every run lists every issue with a `factory:*` label and moves each one on from what the tracker says, whatever event woke it. All its runs share one concurrency group (`cancel-in-progress: false`, `queue: max`), so one run writes at a time. It keeps nothing of its own: the tracker is its ledger, read again on every run.

Decided in [The Dispatcher on the Workflow engine](https://github.com/mnaimfaizy/agent-kit/issues/489), on the map [Wayfinder: Agentic Software Factory](https://github.com/mnaimfaizy/agent-kit/issues/480).

- **Wakes.** `issues` (labeled, unlabeled, closed), `pull_request: closed`, a `workflow_dispatch` from every Stage's last job, and a `schedule` every 15 minutes that catches expired Claims and dropped events. Not `workflow_run`.
- **Starts a Stage** with `workflow_dispatch` on that Stage's Caller, passing the issue, Attempt and a Claim nonce that the Caller puts in its `run-name`. **Noted 2026-12-29 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** with a confidential reporting policy a security start also passes the head and the base, and the run then has one `record` job for it, with no permission, whose name is the **Start record**. The record is evidence about one start, not a store: no sweep reads it, and the tracker stays the only state. With such a policy a sweep starts no security Stage when a `pull_request` event woke it, in a repeated run, from anywhere but the default branch's own Caller, or when the security Caller does not take the two inputs. With a policy that cannot be read it starts none at all ([design](../design/workflow-publication.md#when-no-security-stage-starts)).
- **Token.** `GITHUB_TOKEN` only (`issues`, `pull-requests` and `actions` write, `contents` read). Its label and comment writes start no workflow; only its explicit `workflow_dispatch` calls do, and it never dispatches itself. It checks the sender's permission before acting on a human event.
- **One App token, in one job.** Only the build Stage's publish job turns a Consumer-owned GitHub App's key into a short-lived token, to push and open the pull request, so the Consumer's CI runs on it without approval. Every other job, the Stage checks' writers included, keeps `GITHUB_TOKEN`. **Noted 2026-12-29 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** a second job mints an App's token, as [ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3 asks: the `publish` job of the confidential audit workflow, from a reporting App of its own, never the Factory's. No Caller uses that workflow yet ([design](../design/workflow-publication.md#the-workflow)). **Noted 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** one more job may mint an App's token, the Reporting setup check of [ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3, from the reporting App, with a token that can only read. It is not built yet. **Noted 2027-01-01 ([#1247](https://github.com/mnaimfaizy/agent-kit/issues/1247)):** one more job may mint an App's token, the Recovery run of [ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3, from the reporting App, with an App token of the same rights as the publication job's. It is not built yet.
- **Claim** is the lock comment alone, read back after writing; this engine sets no assignee.

## Considered Options

- **A handler per event**, touching only the issue that woke it. Rejected: a dropped or duplicated event leaves a task stuck or claimed twice, and labels and assignees have no compare-and-swap ([GitHub facts the factory depends on](https://github.com/mnaimfaizy/agent-kit/issues/483)). A queued sweep heals on its next run, and the shared concurrency group is the only serialization GitHub gives.
- **A state store of its own** (Actions cache, artifact, a pinned ledger issue). Rejected: it drifts from the tracker the moment a person edits a label, against "the tracker is the only state".
- **Start Stages by label.** Rejected: Stages never move a label ([ADR 0034](0034-stages-never-move-a-factory-label.md)), and a `GITHUB_TOKEN` label starts nothing.
- **Call Stages as reusable workflows from the Dispatcher.** Rejected: the Stage would hold the one concurrency group for hours and stall every other task.
- **Wake on `workflow_run`.** Rejected: the docs do not say it fires for a dispatched run; an explicit dispatch from the Stage's last job is certain.
- **A PAT, or dispatching the Consumer's CI**, for CI on factory pull requests. Rejected: a PAT is a long-lived key tied to one person; dispatching CI makes every Consumer's CI accept `workflow_dispatch`.
- **A bot assignee as part of the Claim.** Rejected: the docs do not say a bot can be assigned.

## Consequences

- A Consumer running the factory on the Workflow engine must create a GitHub App; Agent-kit creates its own as the first factory.
- Every Dispatcher run costs a full read of the factory's issues: one GraphQL query plus head statuses, cheap for one repository.
- Moves wait up to 15 minutes when an event is dropped.
- The Dispatcher leaves no Run Record; its trace is its tracker writes and its Actions log.
