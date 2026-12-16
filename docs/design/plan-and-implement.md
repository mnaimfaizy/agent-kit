# Show whether an issue can be implemented and what its PR changes

Track the phased rollout in [specification #988](https://github.com/mnaimfaizy/agent-kit/issues/988). Examples use proposed commands and settings. Track completion through the linked sub-issues.

## What a maintainer should be able to decide

On the issue, decide whether to apply `agent:implement`, answer a question, authorise a specific revision, split the work or take it over. On the PR, decide whether the observed change meets the requirements and what recovery would take.

[PR #1000](https://github.com/mnaimfaizy/agent-kit/pull/1000) records the glossary and ADRs 0062–0064 for eligibility, evidence and approval. The design extends the Stage result and conditional issue closure in [ADR 0026](../adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md) and the body contract in [ADR 0050](../adr/0050-pull-requests-go-through-one-kit-owned-runner.md).

## Decisions and controls

- Lead with eligibility, next action, outcome, scope, estimated risk, recovery, decisions and verification. Keep one current summary with plan, approval, implementation, verification, evidence, review and merge status. Link the run, decision and PR. Fold superseded plans and supporting analysis.
- Map eligible work to `ready-for-agent`, questions to `needs-info`, temporary approvals and split decisions to optional `needs-decision`, and human implementation to `ready-for-human`. Preserve human triage and Factory lifecycle labels.
- Estimate low, medium or high risk from the proposal and repository rules. Reassess behaviour, compatibility, security, data, operations, reach, recovery and test gaps on the diff and independently at review. Use existing Stages. Automation can only raise risk. An authorised maintainer can correct it with recorded reasons, subject to policy floors and mandatory reviews. Explain any increase. High risk requires human merge approval. Unknown reversibility requires a human assessment.
- Accept `/agent approve 2` for the displayed revision and decision only. Validate the trusted author, issue, scope, policy, expiry and current authority. Sensitive approvers must be maintainers, admins or configured users or team members with at least write access, subject to path rules. Stakeholder answers grant no permissions. Never accept self-approval by automation.
- Approval starts or resumes work without a second trigger. Expire grants after seven days by default or sooner on relevant changes. `/agent reject 2 <reason>` returns feedback to planning. `/agent stop` preserves work and ends automated progression. The Dispatcher reconciles these human decisions while respecting pauses, budgets and slots. Keep legacy Factory answers and manual requeue.
- For a split, show proposed issues, scope, dependencies and order. Approval creates linked sub-issues and tracks completion on the parent. Each child needs its own plan and PR. The split grants no sensitive permissions.
- Pause before extra scope or a new approval threshold. Replan automatically at most twice per implementation by default, then summarise and ask. Auto-resume only if policy permits, risk has not risen and no approval is needed. Save validated work privately when possible. Revalidate before reuse. Preserve human commits and ask on conflict.
- Normal PRs remain drafts. Complete Factory PRs open ready for review. Partial work stays in draft with outstanding criteria and no closing keyword. Report blockers on the issue or through a Factory Decision Request. Failures include available diagnostics and retain Factory Attempt handling. Only Factory may auto-merge.
- Compare base and head using screenshots for web/mobile, command output for CLI, request/response examples for APIs, behavioural tests for libraries, configuration or execution comparisons for infrastructure and excerpts for docs. Consumers may override defaults and require comparisons for automatic merging. Use approved GitHub hosting, artifacts with retention and access details, Consumer storage or local-only capture.
- Show verified, partial, pending, unavailable or inapplicable evidence with reasons for gaps. Missing evidence permits a draft. Missing required evidence holds automatic merging. Mark affected comparisons stale after a push. Refresh Kit-managed PR text after implementation, review fixes, conflict resolution and QA. Reconcile human edits before replacing text. Review scope, acceptance criteria, evidence, risk, recovery and unresolved work independently.

## Architecture

```mermaid
flowchart LR
  A[Planner] --> B[Shared Plan header validation]
  P[Trusted repository policy] --> B
  B --> C[Issue summary and next action]
  C --> D[Normal trigger or Factory Dispatcher]
  D --> E[Eligibility and freshness check]
  E --> F[Isolated implementation]
  F --> G[Trusted diff and scope validation]
  P --> G
  G --> H[Shared PR runner]
  L[Local and Orchestrate PRs] --> H
  H --> I[Review and QA]
  I --> J[Update evidence and risk for current head]
```

The planner proposes paths, risk with reasons, size, QA needs, acceptance checks, questions and splits. Keep Factory-specific orchestration outside the common contract. Trusted code decides eligibility, labels and publication. The implementer supplies structured motivation, outcome, changes, decisions, deviations, comparison evidence, tests, risk, recovery and outstanding work. The publisher renders agent text as untrusted data and owns issue links, closing keywords and verified check results.

## Lifecycle

```mermaid
flowchart TD
  A[Latest Verified plan] --> B{Eligible and current?}
  B -->|Yes, triggered| C[Implement]
  B -->|Stale or unclear| D[Replan with updated context]
  B -->|Approval needed| E[Wait for a person]
  B -->|Split or human work| F[Hand off on issue]
  C -->|Extra scope| G[Stop and save validated progress]
  G -->|Within revision budget| D
  G -->|Limit reached| E
  D --> A
  E -->|Approve current revision| B
  E -->|Reject with feedback| D
  E -->|Stop| F
  C -->|Publishable work| H[Open or update one PR]
  H -->|Partial| I[Keep draft and list gaps]
  H -->|Complete| J[Review evidence and risk]
```

Check requirements, relevant files, permissions and outstanding questions before running. Recheck the actual paths across all commits before publication. A request for extra scope stops before the edit. A submitted out-of-scope commit fails validation. Never treat that commit as an approved checkpoint.

Preserve the latest authorised scope and human commits across retries. Reuse a branch only after verifying its issue, ownership and current head. Factory currently uses attempt-specific branches. Preserve Attempt history separately when reusing an active PR. A split parent has no integration PR, following [ADR 0056](../adr/0056-a-spec-runs-in-the-factory-as-one-pull-request-per-sub-issue.md).

### Example issue comment

> **Plan 2 · Approval required**
>
> **Next action** — Review the added workflow path and reply `/agent approve 2` to resume.
>
> **Outcome** — The CLI will report why implementation paused.
>
> **Scope** — Keep the CLI and test changes. Add `.github/workflows/agent-implement-reusable.yml` to pass the reason to the publisher.
>
> **Risk tier** — Medium → High. A missing output could hide a failed run. Human merge approval required.
>
> **Recovery** — A revert restores future runs. Existing issue comments remain.
>
> **Verification** — Exercise a successful run, a pause and a failed run. Confirm each displays the correct outcome.

Fold the diagnosis, alternatives, acceptance mapping and previous revisions. Keep the latest action visible. A new questions-only result blocks use of any older plan. Preserve human triage choices. Use `needs-decision` for temporary decisions in the normal workflow and retain Factory's lifecycle labels.

### Example PR body

Illustrative completed change, using fictional revisions and command results.

```markdown
## Why

Maintainers cannot tell why the CLI stopped before starting implementation.

## Summary

Low risk. The CLI now identifies the missing plan and the next action.

## Changes

The missing-plan error names the planning trigger. Exit status remains 1.

## Evidence

### Before

Base abc1234 · CLI fixture · exit 1 · "Cannot start."

### After

Head def5678 · Same fixture · exit 1 · "No current plan. Apply agent:plan."

## Issues

Closes #123

## Test plan

- Verified by CI on def5678 — missing-plan and valid-plan fixtures passed.
- Agent report — interactive terminal appearance checked locally.

## Merge risk

Scripts matching the old error text may fail. Consumers can check exit status instead.

**Reversible:** yes — reverting restores the previous text and leaves no stored data to repair.
```

Place optional Decisions between Issues and Test plan. For partial work use `Related to #123` and list remaining criteria. For UI changes compare the same screen, state and viewport on both revisions. Embed approved screenshots side by side where feasible. Explain missing comparisons, including unavailable emulators. Local-only capture grants no upload permission.

## Proposed Consumer settings

Illustrative keys for review. Existing installations keep their pinned contracts and permissions until upgraded.

```yaml
implementation:
  mode: supervised
  approval_lifetime_days: 7
  automatic_scope_revisions: 2
  approver_teams: [maintainers]
  approval_required_paths:
    - ".github/workflows/**"
    - ".github/agent-runtime/**"
evidence:
  storage: local-only
```

Default to restricted permissions. Supervised mode adds explicit permission for sensitive changes. Custom scope may span ordinary source files within platform capabilities. No scope grants secrets or privileged execution. If the platform cannot publish a requested change, explain the limitation before implementation.

## Sub-issues and delivery order

Each row is an independently testable change. Dependencies refer to the first column. Each title links to its GitHub issue. Deliver behind compatible readers before switching writers. Exercise each phase in Agent-kit before broader rollout.

| ID  | Phase and deliverable                                                                                                  | Depends on | Acceptance and verification                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 1 · [Share the Plan header and eligibility evaluator](https://github.com/mnaimfaizy/agent-kit/issues/989)              | —          | Run identical plan fixtures through both paths. Cover all five outcomes, malformed headers and legacy plans.                                                         |
| 2   | 1 · [Publish the current issue summary, progress and triage state](https://github.com/mnaimfaizy/agent-kit/issues/990) | 1          | Rerun planning twice. Verify one current summary, folded history, readable next action and preserved human labels.                                                   |
| 3   | 1 · [Check plan freshness and scope](https://github.com/mnaimfaizy/agent-kit/issues/991)                               | 1          | Change a requirement, relevant file and unrelated file separately. Block the first two. Reject an out-of-scope intermediate commit even when later reverted.         |
| 4   | 2 · [Assess risk and recovery from the diff](https://github.com/mnaimfaizy/agent-kit/issues/992)                       | 1          | Test a high-risk reversible change and a low-risk persistent effect. Rules can raise risk. Unknown recovery requires a person.                                       |
| 5   | 2 · [Render structured PRs through the shared runner](https://github.com/mnaimfaizy/agent-kit/issues/993)              | 4          | Compare normal, local, Factory and Orchestrate fixtures. Verify section order, safe rendering, attribution and closing keywords only for complete work.              |
| 6   | 3 · [Collect and publish revision-specific evidence](https://github.com/mnaimfaizy/agent-kit/issues/994)               | 5          | Compare CLI output and web or mobile stills. Test missing tools, refused uploads, stale results and refresh after review fixes.                                      |
| 7   | 4 · [Validate approvals, resume work and create approved splits](https://github.com/mnaimfaizy/agent-kit/issues/995)   | 2, 3       | Exercise approve, reject and stop. Reject stale, expired, repeated and unauthorised grants. Test paused and budget-limited Factory tasks.                            |
| 8   | 4 · [Replan and recover one active PR](https://github.com/mnaimfaizy/agent-kit/issues/996)                             | 5, 7       | Request a fourth path, exercise the two-revision limit, recover a checkpoint and preserve a human push. Simultaneous retries must not open duplicate PRs.            |
| 9   | 5 · [Enforce supervised and custom scope](https://github.com/mnaimfaizy/agent-kit/issues/997)                          | 3, 7, 8    | Test all modes with disposable fixtures. A proposed policy edit cannot approve itself. Refuse publication when trusted validation or platform permission is missing. |
| 10  | 6 · [Refresh PRs, review evidence and enforce Factory holds](https://github.com/mnaimfaizy/agent-kit/issues/998)       | 6, 8, 9    | Hold partial drafts, high risk and missing required evidence. Recheck changed heads. Exercise both Factory engines and ensure the normal workflow never auto-merges. |
| 11  | 6 · [Ship migration and diagnostics](https://github.com/mnaimfaizy/agent-kit/issues/999)                               | 10         | Upgrade a pinned Consumer fixture. Verify setup, diagnostic output, generated docs, release notes and the fallback for historical plans.                             |

## Acceptance criteria

- [ ] A maintainer can identify eligibility, risk, blockers and next action without expanding the issue comment.
- [ ] Each PR demonstrates the outcome or names missing evidence. Verified checks are distinguishable from agent claims.
- [ ] No partial PR closes the issue or enters automatic merging.
- [ ] Replaying an approval never produces a second implementation. A change in authority prevents reuse.
- [ ] Legacy plans missing sensitive scope require replanning. Existing Factory answers still work.
- [ ] Exercise the restricted mode before enabling supervised changes in Agent-kit. Keep the prior pinned version available during rollout.
