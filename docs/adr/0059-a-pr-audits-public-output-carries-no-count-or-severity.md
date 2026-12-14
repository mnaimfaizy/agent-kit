---
status: proposed
---

# A pr audit's public output carries no count or severity

A `pr` audit runs on a public pull request. The Factory's security Stage already keeps every finding, its count and its severity out of public output ([ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md), amending [ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md)). Outside the Factory the same audit still wrote "completed with N Medium+ finding(s)" to its status comment and the maximum severity and finding count to two world-readable job logs. A reader of that pull request learned that the change carried a vulnerability, and how bad, before a fix or an advisory existed. The hold on the merge already says _that_ the head is not clean. It needs no number.

- **One rule for every `pr` audit.** Its public output (the status comment, the Collect step's log and the publisher's log) carries no finding count, no maximum severity and no advisory id or link, inside the Factory or out. One condition, true when `inputs.factory || inputs.mode == 'pr'`, drives the Collect step's early exit and the publish step's stdout drop. stderr still flows, so a failed publish stays visible. **Amended 2026-12-14 ([#951](https://github.com/mnaimfaizy/agent-kit/issues/951)):** the same rule now applies to every audit (`pr` or `full`, inside the Factory or out); `QUIET_REPORT_METADATA` is removed and both Collect's early end after byte sizes and the publisher's stdout redirect are unconditional.
- **The status comment says a bare result.** It is still posted and edited to the outcome, with the Stage, the harness and the run link ([ADR 0026](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md), amended). The outcome is one of four fixed phrases chosen from the audit's bare `result`: `clean`, `fixed`, `suggest`, or `held` (which is also anything else). The comment is edited in the audit job, before the separate job that delivers a fix decides to push it or post suggestions, and before a push can fail, so `fixed` and `suggest` say only that a fix was written and never claim it is pushed or posted. `clean` never says "no findings", since Pre-existing findings can still be in the private draft advisory. The run link stays: it now leads to a log with no count.
- **Private sinks are unchanged.** The draft advisory still carries every finding with its count and severity, and the notify mailbox still gets its routine notice.
- **`full` audits are out of scope.** A `full` audit outside the Factory has no pull request and no status comment, and still logs its validated report metadata. Whether it should log none is a follow-up. **Amended 2026-12-14 ([#951](https://github.com/mnaimfaizy/agent-kit/issues/951)):** `full` audits are no longer an exception. A `full` audit runs on the default branch, which is shipped code, so its finding count and maximum severity are at least as sensitive as a `pr` audit's; its job log now prints no report metadata and drops the publisher's stdout as well.

This amends the status-comment bullet of ADR 0026 and the outside-the-Factory bullet of ADR 0055.

## Considered Options

- **A single neutral phrase for every successful run.** Rejected: the failing check and the pushed commit or suggestions already show held, fixed and suggest, so the comment adds no disclosure beyond them, and one phrase would hide that distinction from a reader for no gain.
- **Quiet only the status comment.** Rejected: the same count is in the Collect and publisher logs, which are as public as the comment.
- **A one-line amendment to ADR 0055 only.** Rejected: this is a public-disclosure policy covering two ADRs, so it gets its own record.
