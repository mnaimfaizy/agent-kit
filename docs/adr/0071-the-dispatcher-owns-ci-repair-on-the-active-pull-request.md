---
status: accepted
---

# The Dispatcher owns CI repair on the active pull request

Rebuilding after every failed check can discard useful work. An independent repair agent could also race a retry or overwrite a human push. Give the Dispatcher exclusive authority over a dedicated `ci-repair` Stage in `factory:repairing-ci`. The general monitor can report and classify failures. Only the Dispatcher authorises the Stage and changes Factory state.

This amends [ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md) for the new state and the [Claim counting rule](../factory/attempts.md#the-claim-carries-the-count) for [failed builds](../factory/build.md#the-note-red-ci-leaves). Today red build CI costs one failed Attempt and sends the task back to `planned`. That rule still applies when no repair is attempted and no inherited failure is confirmed.

For an eligible handoff, the Dispatcher releases the originating Claim with `released=deferred` and records the failed head and the repair Claim's identifier. The repair Claim links back to that originating Claim on the same task and identifies the same head. Only a matching live, trusted repair Claim supports `factory:repairing-ci`. It holds one Slot and the task's path locks. A deferred release alone neither supports the label nor authorises a second writer. Reconcile an interrupted handoff by its recorded identifier before starting work.

A deferred release contributes zero failed Attempts. The sweep settles the original failure from the linked repair Claim's release. Verified success (`done`) costs zero. Terminal failure (`failed`) costs one against the originating Attempt, with no separate charge for the repair. Count each originating Claim only once across repeated sweeps. Preserve the existing pause, expiry and infrastructure error rules when no terminal repair result is available. Both engines must read the new release outcome and reconcile the state before either writes it.

## Preserve one active pull request

Follow [spec #988](https://github.com/mnaimfaizy/agent-kit/issues/988) and its [active pull request contract](https://github.com/mnaimfaizy/agent-kit/issues/996). Verify the issue, repository, branch ownership and exact head before reuse. Preserve human commits and reconcile conflicts with a person. Keep Attempt history separately from branch identity. A repair never opens another pull request. A rebuild delegates branch selection to the implementation workflow, including its handling of legacy Attempt branches.

Apply the same eligibility, trusted scope and risk rules as [implementation](0062-implementation-eligibility-is-separate-from-merge-eligibility.md). Stop before editing outside scope or crossing an approval threshold. Use the existing replanning and [revision approval](0064-implementation-approval-resumes-one-plan-revision.md) process. Plan revisions, repair rounds and Attempts have independent limits. A patch approval grants no additional plan authority. A CI resume cannot override a broader stop, pause or expired grant.

## Route failed checks

Check CI on heads published by build, review response and conflict resolution. Keep review findings, QA and security findings in their existing processes. Each repair round takes its own expiring Claim pinned to the pull request head and linked to the originating build Attempt. Respect the Slot limit and path locks. Hand over exclusive ownership without leaving two writers active.

After a repair push, refresh the Kit-managed evidence and risk through the [shared runner](0063-pull-requests-show-change-specific-risk-and-evidence.md) as required by [#998](https://github.com/mnaimfaizy/agent-kit/issues/998). Mark affected comparisons stale, preserve human text and reconcile conflicting edits. Require fresh CI and return corrected work to review before downstream verification. A retry without a code change resumes the original lifecycle. Partial work stays in draft without a closing keyword. Partial work, missing required evidence and outstanding human approval still block automatic merging.

## Count a failure once

Allow one automatic repair round per build Attempt and two per task by default. Allow one transient retry per eligible failure, 20 minutes per repair and one concurrent repair agent per task. Apply the strictest overlapping limits. Charge recovery to the existing Factory budget and honour any additional recovery spending cap.

Defer charging the original CI failure while a repair is pending. A successful repair costs a round and no failed Attempt. If recovery fails or is exhausted, record the evidence and count the original failure once. Return to `planned` when a rebuild is justified. Raise the Attempts Decision Request at exhaustion or escalate earlier if rebuilding cannot help. Keep execution errors separate from unsuccessful corrections. The first consecutive Stage infrastructure error is free and subsequent errors follow the existing counting rules.

## Hold inherited failures

When enabled, an `inherited-ci-failure` hold links the task to a confirmed incident and preserves its branch, work and ownership. Leave the human pause control independent. Defer affected new builds and charge no Attempt for the inherited failure. Existing base and merge checks still apply. Unknown impact alone cannot freeze all builds.

On recovery, re-evaluate the current base and head for an update, fresh checks or repair. After 24 hours by default, raise a Decision Request to continue waiting, investigate or redirect the task. The configurable threshold never waives a check. Give confirmed blocking incidents priority for shared capacity without exceeding limits or pre-empting unrelated running work.

## Deliver both engines safely

Both engines share the recovery contract. Detect support before dispatch. If an inherited failure is confirmed and holds are disabled or unsupported, raise a Decision Request without charging an Attempt or rebuilding. For other eligible failures, an engine lacking repair support follows its bounded rebuild path. Roll out compatible readers before emitting the new state, including Claim validation, Slots, path locks, reporting, setup diagnostics and generated Stage documentation.

Resolve `AGENT_KIT_FACTORY_CI_REPAIR_HARNESS`, `AGENT_KIT_FACTORY_CI_REPAIR_MODEL` and `AGENT_KIT_FACTORY_CI_REPAIR_EFFORT` independently. Fall back to the corresponding `AGENT_KIT_CI_RECOVERY_*` setting, then the repository-wide setting and finally the existing defaults.
