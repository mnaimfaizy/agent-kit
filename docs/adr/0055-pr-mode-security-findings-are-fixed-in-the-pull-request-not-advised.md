---
status: proposed
---

# PR-mode security findings are fixed in the pull request, not advised

A `pr` audit used to send every finding to a private draft advisory and nothing else. In the Factory a held `factory/security` check sent the task back to building with a note that, by design, named no finding, so the next build Attempt could not fix what it could not see, and the task looped to `max_attempts`. Outside the Factory nothing held the merge at all. Either way the pull request could merge with the vulnerability in it, to be handled later by a Security Response Run. Now a `pr` audit splits its findings, and fixes the ones the pull request brought in, inside that pull request, before it merges.

- **Introduced findings are fixed; Pre-existing findings are advised.** A finding is an **Introduced finding** when it is exploitable on the head and not on the base, including code the pull request makes reachable. It has never shipped, so fixing it in public discloses nothing a user is exposed to. A **Pre-existing finding** is already exploitable on the base, perhaps in a release: fixing it in a public pull request would disclose a live vulnerability before an advisory, so it keeps Private delivery and does not hold the pull request (`factory/security` reads `passed`). A finding the agent cannot place is held and advised, never fixed.
- **The security Stage writes the fix itself.** After the audit, a **Fix pass** in the same sandbox and the same Stage budget turns the Introduced findings into a patch. Only the patch leaves; a trusted step pushes it ([ADR 0026](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)) under a fixed commit message. The finding text never reaches anything public: Private delivery now means finding _text_ goes only to the advisory, and a patch is not finding text. The fix diff is public, which is accepted because the vulnerable code is already public on the same head.
- **The patch may touch any path, but the kit pushes only ordinary ones.** The audit reads everything and its fix is not confined like implement's. A patch that touches a power path (workflows, local actions, the kit's runtime, harness config and instruction files) is never pushed: it is posted as review suggestions with a constant body, so a person applies it, and in the Factory the task goes to `factory:needs-decision` with no Attempt. The Fix pass may add the pull request's new trust boundaries and attack paths to the threat model, which takes effect only after merge because each audit reads the Threat pack from the base. It never writes the findings ledger.
- **A fixed finding still leaves a private record.** Its draft advisory is filed, marked fixed before merge, so a maintainer sees what the Stage changed and why.
- **In the Factory a fix push is a new head, not a build.** The old head gets `failure`, "fixed on next head"; the task stays in `factory:checking`, and every Stage runs again on the new head. The fix counts one security Attempt against `max_attempts`. It is pushed like a build: bundle checked as git objects, then the one-hour App token, on the Workflow engine; through the outbox on the Orchestrate engine ([ADR 0039](0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md)).
- **Outside the Factory** the push to a same-repository pull request uses `AGENT_KIT_SECURITY_FIX_TOKEN`, so the push starts CI and the audit runs again on the fixed head; a missing token is a refusal. On a fork pull request the patch is posted as suggestions. The check fails until a clean head, so branch protection can hold the merge.
- **The Fix pass is earned per harness.** It ships off on a harness until a recorded dogfood `pr` audit on it has pushed a fix with every Guard probe passing, cited on that harness's static security audit cell ([ADR 0028](0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md)). Until then that harness's `pr` audit holds, as before.

## Considered Options

- **Keep advising every finding (the old flow).** Rejected: the pull request can merge with the vulnerability, and in the Factory a held check sends a builder after a finding it is never told.
- **Hand the findings to the next build Attempt.** Rejected: on the Workflow engine the build brief and log live in Actions, which may be public, so the finding text would leak.
- **A separate security fix Stage.** Rejected: a second Stage would need the finding text passed to it, and the audit's sandbox already holds it.
- **Confine the fix to the paths the pull request changed, as implement is confined.** Rejected: pull requests come from people, workflows and the Factory, and a fix limited to the diff misses fixes that belong elsewhere. Only power paths are withheld, because a pull request's content reaches the agent and could otherwise steer a privileged write.
- **Fix Pre-existing findings in the pull request too.** Rejected: it discloses a shipped vulnerability before an advisory exists.

## Consequences

- The Factory sweep gains a state move: a held check on a head followed by a fix head is not a failed build Attempt.
- Consumers outside the Factory add `AGENT_KIT_SECURITY_FIX_TOKEN` and a branch protection rule on the audit check to get the hold.
- Someone reading a pushed fix diff may infer the bug. That is the trade for not merging it.
- The audit's harness gate is the Support Level table, not a fixed list. The audit leaves `claude-code-action` ([ADR 0028](0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md)), so `claude-code` runs it on the Launcher in every repository, and both engines default to it.
