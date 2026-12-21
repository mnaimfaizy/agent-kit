# CI recovery for pull requests and long-lived branches

**Design for review.** The examples describe proposed behaviour. The [glossary](../../GLOSSARY.md#ci-recovery) defines the terms and ADRs 0065–0073 record the decisions. No installation gains automation through an upgrade.

When a check fails, a maintainer should be able to tell what failed, which change it affects, what the agent verified and who can act next. A passing repair job alone never establishes recovery. The original check must pass on the relevant commit.

## Who owns the next action?

| Where verification failed                      | Owner                                               | Permitted destination                                       |
| ---------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| Implementation before a pull request opens     | Original implementation workflow                    | Same verified implementation branch                         |
| Ordinary pull request                          | Normal recovery workflow                            | Existing pull request branch                                |
| Orchestrate Delegation                         | Original builder under the Chief of Staff           | Existing branch within its scope fence                      |
| Factory task, including the Orchestrate engine | Dispatcher                                          | Existing verified task pull request                         |
| Default or configured long-lived branch        | Repository monitor and authorised recovery workflow | Notification, tracking issue or new Corrective pull request |
| Corrective pull request                        | Recovery workflow                                   | At most one repair on that same pull request                |

Identify owners from trusted records. A branch name or editable description cannot grant authority. Reject stale heads and serialise writers across implementation, review response, conflict resolution and CI repair. Never force-push or write directly to the default or monitored long-lived branches.

## From failed check to verified result

```mermaid
flowchart TD
    A[Observe GitHub Actions result] --> B{Current eligible run?}
    B -->|No| C[Record reason and stop]
    B -->|Yes| D[Group failures and check recent history]
    D --> E{Where did it fail?}
    E -->|Long-lived branch| F[Track incident and notify by policy]
    E -->|Implementation or PR| G[Resolve owner and approved scope]
    F --> H{Permitted action}
    G --> H
    H -->|Monitor only| I[Report next action]
    H -->|Transient| J[Retry safe jobs on same commit]
    H -->|Investigate| K[Reserve budget and collect safe evidence]
    K --> L[Isolated diagnosis and optional correction]
    L --> M{Verified and authorised?}
    M -->|No| I
    M -->|Yes| N[Trusted publisher checks current authority]
    N --> O[Run fresh CI]
    J --> P[Observe original checks]
    O --> P
```

The monitor works without a model. Ignore recovery's own checks. Group relevant checks on the same commit with a bounded wait. A timed-out or missing result supplies no proof of success. Use recent outcomes to correlate shared outages before spending tokens. Record a category and origin for each finding. A matching signature is a lead. Confirm inheritance independently. Monitoring alone cannot retry jobs. Both recovery enablement and explicit retry permission are required.

For example, if a documentation pull request and its base both fail a Node contract test, verify the same underlying failure on the current base. Link the affected work to the incident. If an independent lint error also exists on the pull request, it can be corrected separately. The pull request remains blocked until all required checks pass.

Follow [ADR 0065](../adr/0065-ci-monitoring-runs-independently-of-ci-recovery.md) for authority and [ADR 0066](../adr/0066-ci-recovery-separates-failure-evidence-from-repair-authority.md) for classification, bounded evidence and retry eligibility. Deployment and release failures are reportable only.

## Pull request experience

A developer can run `/fix-ci` locally, supply a pull request number or run URL, or request `--diagnose` or `--suggest`. A standalone installation supports explicitly requested local corrections. Hosted operations require the trusted workflow.

An authorised maintainer can use `agent:diagnose-ci`, `agent:fix-ci` or the corresponding `/agent` comments. A CI watch such as `/agent watch-ci 2h suggest` covers subsequent pushes until expiry. Pausing never extends it. No independent watch can take over a Factory task.

```mermaid
sequenceDiagram
    participant M as Maintainer
    participant T as Trusted workflow
    participant A as Isolated agent
    participant V as Verifier
    participant P as Publisher
    M->>T: Request a suggestion
    T->>T: Check actor, policy, owner, head and budget
    T->>A: Supply bounded untrusted evidence
    A->>V: Return candidate correction
    V->>T: Report targeted and broader verification
    T-->>M: Show proposal, evidence, gaps and expiry
    M->>T: Approve a specific proposal
    T->>P: Supply exact patch and trusted approval
    P->>P: Recheck digest, head, scope, policy, stop state and the approval comment
    alt All checks still hold
        P->>T: Publish once and require fresh CI
    else Head or authority changed
        P-->>M: Refuse stale publication and preserve human work
    end
```

The publisher does not take the record's word for the approval: it reads the approval comment back from GitHub and requires that it is this proposal's `/agent approve-ci` command on the target, unedited, written by a person (never a bot) whose numeric id is the approver the proposal stored, and that the person still has write access. A proposal may name an implementation branch with no pull request yet instead of a pull request; it is governed as a same-repository pull request and refuses once a pull request exists for the branch.

Keep one current pull request summary and update the originating issue's existing summary. An approval expires with the proposal, normally within 24 hours. Never regenerate a patch after approval. If the author pushes during verification, abandon publication. If a maintainer stops recovery, preserve completed work. A later resume cannot override a broader stop.

An automatic correction requires reproduction or equivalent deterministic evidence. Respect [scope and verification safeguards](../adr/0067-ci-repair-cannot-weaken-verification-or-expand-its-own-scope.md) and [repair budgets](../adr/0068-pull-request-ci-recovery-publishes-the-approved-patch-once.md). Escalate ambiguous test changes. Approval cannot authorise weakened checks. Fork recovery defaults off and allows only safe investigation and suggestions when enabled.

## When the default branch breaks

Suppose two pushes to `main` fail the same parser contract and a third fails while installing Chromium. Update the parser incident once the cause matches. Investigate installation separately. Retry only if the job and all dependants are safe to repeat. A cancelled run cannot resolve either incident.

A first correction requires explicit allowed paths from trusted recovery policy or an approved plan. Without either, stop at a suggestion. In `draft-pr` mode, reproduce the regression against the current affected branch and use the Kit-owned runner to open one verified corrective draft. Link the incident without a closing keyword. A concurrent event must find that same pull request. If another change restores the branch first, recheck whether publication is still necessary. Confirm the affected check on the current branch tip before reporting recovery, even after merge.

Notify configured owners through GitHub or an optional webhook. Apply branch, workflow and category routes. Acknowledgement quiets reminders. A snooze or maintenance window can also suspend recovery. None waives verification. Report duration, evidence and how the branch recovered. See [ADR 0069](../adr/0069-a-ci-incident-follows-the-affected-branch-until-verification.md) and [ADR 0070](../adr/0070-ci-incident-notifications-are-independent-of-verification.md).

## Factory and Orchestrate

Today the [build sweep](../factory/build.md#the-note-red-ci-leaves) can return a failed task to planned. The proposed Dispatcher gives eligible work one chance to recover on the active pull request first.

```mermaid
stateDiagram-v2
    [*] --> Observe
    Observe --> OriginalRoute: Green without a new repair commit
    Observe --> Hold: Confirmed inherited failure
    Hold --> Observe: Recheck base and head after recovery
    Hold --> Decision: Escalation threshold reached
    Observe --> RepairingCI: Eligible failure and available Claim
    RepairingCI --> Verify: Publish on the same head lineage
    Verify --> Reviewing: Fresh CI passes on corrected head
    Verify --> Fallback: Correction fails
    RepairingCI --> Fallback: No safe correction
    Fallback --> Planned: Rebuild justified and Attempts remain
    Fallback --> Decision: Exhausted or needs a person
```

The diagram shows decisions alongside Factory states. Only `factory:repairing-ci` adds a lifecycle state. An inherited hold is distinct from a human pause. Build, review response and resolution pushes all require observation. The Dispatcher hands off exclusive ownership to an expiring Claim, pins the head, reserves a Slot and preserves path locks.

One successful correction spends one repair round and zero failed Attempts. An unsuccessful correction and its originating CI failure cost one failed Attempt together. Track Stage infrastructure errors separately. Recheck affected holds after recovery and escalate after 24 hours by default. Preserve the existing requirement for a green base. For a confirmed inherited failure with holds disabled or unsupported, ask for a decision without rebuilding or charging an Attempt. Other eligible failures retain the bounded fallback. See [ADR 0071](../adr/0071-the-dispatcher-owns-ci-repair-on-the-active-pull-request.md).

## Consumer setup

The following example illustrates the proposed shape of `ci-recovery.config.yml`. Exact schema keys will be tested during adoption work.

```yaml
version: 1
workflows:
  - CI
  - CLI on Windows and macOS
branches:
  default: main
  additional:
    - pattern: "release/*"
      mode: issue
pull_requests:
  mode: suggest
  forks: "off"
default_branch:
  mode: issue
evidence:
  access: metadata
```

Resolve policy from the trusted base. Validate an explicit primary branch, otherwise discover it. Protect both the primary and actual default branch if they differ. Setup recommends workflows, explains exclusions and offers a dry run. Simulation evaluates historical runs without writes or model calls by default. Recovery cannot modify `ci-recovery.config.yml`.

- `AGENT_KIT_CI_MONITORING_ENABLED` enables deterministic monitoring. `AGENT_KIT_CI_RECOVERY_ENABLED` independently permits agent-driven work. Both default off.
- Select Harness, model and effort with `AGENT_KIT_CI_RECOVERY_*` variables, falling back to repository settings. Diagnosis can override model and effort. Factory can override all three for repair and retains its own Kill switch.
- Keep credentials in the secret store. Preserve Consumer settings across upgrades. See [ADR 0072](../adr/0072-consumers-control-ci-recovery-from-the-trusted-base.md).

## Evidence, cost and audit

Default to check metadata. Log excerpts require explicit permission and the trusted sanitiser. Exclude uncertain text. Treat retained evidence as data. Never use commands copied from logs. Give the agent no publishing credentials or original workflow secrets. Independently verify approved commands and the proposed diff. Keep sensitive findings out of logs, artifacts and public text.

Keep excerpts in the execution, except the opt-in Factory ci-repair excerpts, which travel in the `agent-kit-ci-repair-plan` hand-over artifact for one day; a sanitised excerpt is not a sensitive detail, because anyone who can read the repository can read its raw logs. Store a proposal only in secure storage: trusted writers and expiry, as the CI recovery store provides (see below). Restricted readers are not part of it, so a sensitive patch is never stored. Without it, offer suggestions without deferred publication. Keep signatures for 90 days by default and sanitised records under existing retention rules.

Keep recovery records in git refs of the same repository (the CI recovery store, [security model](../security-model.md#ci-recovery-store)): a leased, non-force push is the compare-and-set, a proposal holds a reference to its patch and the patch's digest, never the patch, and a sensitive patch is never stored, so it stays a suggestion. The patch lives in a short-lived GitHub Actions artifact (`artifact-patch-store.mjs`: `put` prepares the file and an upload step of the trusted job uploads it) and is checked against its digest after every fetch.

Reserve tokens before dispatch, including both Factory and recovery limits when applicable. Record decisions even when no model ran. When the token budget is exhausted, explain the hold and continue enabled deterministic monitoring. Report measured tokens separately from estimated prices. See [ADR 0073](../adr/0073-ci-recovery-reserves-tokens-before-starting-work.md).

## Delivery plan

Use one parent GitHub spec and native sub-issues. Each row is a planning track with two candidate tickets. The letters and numbers below are local planning references. Record native blockers when filing, including the relevant [spec #988](https://github.com/mnaimfaizy/agent-kit/issues/988) items. Ship compatible readers before writers. Monitoring, classification and local diagnosis can proceed without waiting for publication work.

| Track             | Ticket A                                           | Ticket B                                           | Dependencies and proof                                                               |
| ----------------- | -------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1. Contracts      | Define provider-neutral findings and decisions     | Validate policy, presets and Guarded paths         | Even a low-risk task touching `ci-recovery.config.yml` needs a human merge           |
| 2. Evidence       | Read and correlate GitHub Actions runs             | Bound and sanitise evidence                        | 1. Replay reordered events and exclude unsafe excerpts                               |
| 3. Classification | Classify category and origin                       | Correlate outages and recurring signatures         | 2. Separate two causes in one job                                                    |
| 4. Skill          | Discover a local target and diagnose               | Offer scoped local corrections                     | 3. Exercise a repository without Factory                                             |
| 5. Execution      | Isolate the agent and enforce limits               | Independently reproduce and verify                 | 1, 2. Prove secrets stay outside the agent                                           |
| 6. Publication    | Bind approvals to expiring proposals               | Validate scope and publish once                    | 5, #991–#997. Reject a stale or replayed grant                                       |
| 7. Pull requests  | Route triggers, watches and stops                  | Repair, refresh evidence and resume checks         | 3–6, #989–#991, #998. Preserve a human push                                          |
| 8. Incidents      | Track distinct failures and recovery               | Open one corrective draft per incident             | A needs 3. B also needs 6–7. Verify closure on the affected branch                   |
| 9. Notifications  | Route GitHub and webhook notices                   | Implement acknowledgement, snooze and health       | 8A. Suppress reminders without losing recovery                                       |
| 10. Factory       | Register state, Claims and holds in the Dispatcher | Run the Stage in the Workflow engine               | 6–8, #996, #998. Charge a failed recovery once                                       |
| 11. Orchestrate   | Relay failures to the original builder             | Run the Factory contract in the Orchestrate engine | 7, 10A. Test supported and fallback paths                                            |
| 12. Accounting    | Reserve tokens and audit every decision            | Extend CLI and Factory reporting                   | 1, 5 for accounting. 8–11 for integrated reporting. Test parallel reservations       |
| 13. Adoption      | Discover workflows, dry-run setup and simulation   | Preserve policy during upgrades and diagnose drift | 1–3, #999 for migration. Upgrade a pinned Consumer                                   |
| 14. Validation    | Build replay fixtures and a disposable Consumer    | Measure live shadow results and rehearse rollback  | Build fixtures alongside each track. Require applicable proofs before each promotion |

Each ticket specifies its outcome, scope, exclusions, relevant ADRs, expected eligibility, estimated risk, blockers, starting files, acceptance criteria, verification, documentation, migration and recovery. Keep the parent for tracking. Each child has its own plan and pull request. Do not queue Factory work by publishing the design.

The first release covers GitHub Actions, the standalone skill, trusted publication, both Factory engines, incidents and essential reporting. Defer native Slack and Teams support, additional providers, advanced historical analysis, extended bisection and richer analytics.

## The report after a failed verify

The first workflow step of recovery reports and repairs nothing. When the repository variable `AGENT_KIT_CI_RECOVERY_ENABLED` is `true`, the implement workflow's `recovery-plan` job runs after a failed `verify` and keeps one comment on the issue, keyed by the failed head, saying whether recovery could run and what the adapter answers for that failure. Nothing yet reads which files `verify` broke, so the failure it passes has category, origin and paths unknown, and the answer is `blocked` (`no-separable-fix`) for an enabled run; the failure input that makes a repair possible is a later ticket's. The command is `agent-kit recovery plan`, the first of a family later steps add to. See [the implement guide](../plan-implement-review.md#ci-recovery-on-the-implementation-branch) and [the security model](../security-model.md#ci-recovery-report). To revert: unset the variable, then revert the commit.

## Acceptance criteria

Follow [ADR 0060](../adr/0060-tests-are-written-in-node-and-python-suites-move-by-issue.md) and [ADR 0061](../adr/0061-rules-every-workflow-keeps-are-checked-once-from-one-table.md). Run Node unit tests for policy, classification and accounting, static workflow contracts, and integration tests for Git, approvals and Dispatcher transitions. Use the Stub model for predictable results and separate live Harness runs. Before publishing automatically in Agent-kit, exercise real permissions, reruns, concurrent events and pull request creation in a disposable Consumer. Never break Agent-kit's default branch for a test.

- Correct a formatting failure and reproduce an implementation regression. Escalate a changed test expectation. Refuse a weakened assertion even when the suite passes.
- Distinguish inherited failures from a new regression. Retry an eligible registry outage once. Escalate missing credentials. Ignore instructions embedded in logs and withhold sensitive excerpts.
- Replay duplicate events, an approval after expiry, a concurrent author push and a stop during verification. Require at most one authorised publication and preserve human work.
- Run matching Factory fixtures on both engines. An inherited failure costs no Attempt. A correction that introduces a regression stops automatic repair. Exhausted budgets preserve monitoring.
- Test one incident across multiple commits, two distinct incidents on one branch, a stale green result and a corrective pull request that passes before the branch does. Only the relevant current result closes the incident.

## Replay fixtures and the disposable Consumer

The replay harness (`scripts/ci-recovery-replay.mjs`) feeds recorded events through the shared records and decides each with a small test policy. It does not run either Factory engine's decision path; matching engine fixtures belong to the tickets that build them. Each scenario lives in `scripts/fixtures/ci-recovery/replay/`. Fixtures hold placeholders for credentials and the harness builds token-shaped strings at run time. Writes happen only in a sandbox the harness creates and removes, on a branch that is not the default. The Stub model drives unattended agent paths, whose commands run with a minimal environment holding only `PATH`.

Live runs are separate. `scripts/ci-recovery-replay-live.mjs` is not a test file, so `npm test` never finds it, and it does nothing unless `AGENT_KIT_CI_RECOVERY_REPLAY_LIVE=1` is set. It then takes `<owner/repo> <branch> <default-branch>` and `CONSUMER_DISPOSABLE=yes`, and refuses a missing argument, any repository named `agent-kit` (a fork included), a branch equal to the default branch and a Consumer not marked disposable. For example:

```bash
AGENT_KIT_CI_RECOVERY_REPLAY_LIVE=1 CONSUMER_DISPOSABLE=yes node scripts/ci-recovery-replay-live.mjs example/rehearsal rehearsal/1 main
```

To rehearse permissions, event delivery, retries and publication:

1. Create a throwaway repository, never a fork or branch of Agent-kit, and copy the workflows under test into it.
2. Leave `AGENT_KIT_CI_MONITORING_ENABLED` and `AGENT_KIT_CI_RECOVERY_ENABLED` unset until a step needs them, and set each only on that repository.
3. Give the repository its own tokens with the least permission the step needs. Never copy an Agent-kit secret.
4. Break a check on a branch of the repository, deliver the event twice, push during the run and request a retry. Compare the outcome with the matching replay scenario.
5. Delete the repository, or revoke its tokens, when done. Nothing in Agent-kit changes.

To revert this slice, remove the harness, its fixtures and this section. Nothing else reads them, no installation changes and no automation is enabled.

## Promote and roll back

Follow the [Factory rollout precedent](../factory/rollout.md). A maintainer explicitly approves each change in autonomy. Phases describe combinations of settings. They do not grant permissions.

| Phase             | Enable                                        | Evidence before expanding                                                                                  |
| ----------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 0. Installed      | Validation and diagnostics                    | Upgrade preserves settings. Switches and rollback work                                                     |
| 1. Monitor        | Incidents and notifications                   | Correct deduplication, recovery and alert routing                                                          |
| 2. Diagnose       | Bounded investigation                         | At least 50 historical or controlled scenarios and 90% correct classifications against reviewed outcomes   |
| 3. Suggest        | Verified proposals and live shadow evaluation | Observe at least 20 eligible live failures. Maintainers accept at least 80% of reviewed verified proposals |
| 4. Repair         | Approved categories on eligible pull requests | At least 80% of eligible automatic repairs succeed in one round                                            |
| 5. Factory        | Bounded rescue of active pull requests        | Verify both engines, Claim handoff, holds and accounting                                                   |
| 6. Default branch | Eligible corrective draft pull requests       | Verify one active draft, independent review and recovery on the branch                                     |

Shadow evaluation observes live events and records what would happen without publishing code. Compare proposals with actual developer fixes. Historical simulation runs on demand. Report sample counts, denominators, gaps and outcomes by category. Formatting results cannot qualify contract repairs. Show coverage, incident duration, median recovery time, acceptance and single-round success rates, refusals, token use and estimated cost through the CLI and Factory dashboard. Derive Factory metrics from the tracker as required by [ADR 0044](../adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md).

Block release on any unauthorised publication, direct protected-branch write, sensitive disclosure, weakened verification, approval or emergency stop bypass, duplicate corrective publication or enforced budget violation. A confirmed critical violation suspends automatic publication until explicit human re-enablement. Repeated unsuccessful corrections demote the affected category to suggestions. Keep monitoring available, preserve safe audit evidence, reproduce the failure and rerun the affected checks before restoring authority.
