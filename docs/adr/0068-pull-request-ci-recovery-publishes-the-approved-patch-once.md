---
status: accepted
---

# Pull request CI recovery publishes the approved patch once

Regenerating a correction after approval could change the code a person reviewed and invalidate the verification. Retain the proposed patch securely. Before publishing, the trusted publisher checks its integrity, starting commit, approval and current authority under [ADR 0067](0067-ci-repair-cannot-weaken-verification-or-expand-its-own-scope.md). Publish the exact patch without another model call, and read the person's approval back from GitHub at that moment: the stored decision names a comment and an account, and neither counts until the comment itself shows the approval command for this proposal, unedited, written by a person whose numeric id is the stored approver's, who still has write access. Expired or invalidated proposals require regeneration and fresh approval.

A proposal holds a reference to the patch and the patch's SHA-256 digest, never the patch. The trusted publisher fetches the patch and checks the digest every time; a patch that is missing, expired or changed is refused and its proposal is invalidated.

**What `secure` means.** For an ordinary patch it means trusted writers and expiry (see [ADR 0066](0066-ci-recovery-separates-failure-evidence-from-repair-authority.md)): the proposal and the publication claim are records in git refs that only writers of the repository can change, written by a leased push so that one of several writers wins, and every record and patch is checked on read. A sensitive patch would also need restricted readers; until a private store exists it is never stored and no one can approve it, by comment or otherwise, so it stays a suggestion.

Reuse the [implementation approval validator](0064-implementation-approval-resumes-one-plan-revision.md) with a separate lifetime for CI repair proposals. A proposal expires after 24 hours by default. A change to the head, patch, authority, scope or relevant policy invalidates it sooner.

**A branch with no pull request.** The implement workflow verifies a branch before any pull request exists, so a proposal may name an implementation issue and branch instead of a pull request. It is governed as a same-repository pull request under `pull_requests.mode`, and it refuses once a pull request exists for the branch. Proposals and claims written with a pull request number still read.

## Request and review

`/fix-ci` discovers the current branch's pull request or accepts a pull request number, pull request URL or workflow run URL. Support `--diagnose` and `--suggest`. On GitHub, accept `agent:diagnose-ci` and `agent:fix-ci` labels and the equivalent `/agent diagnose-ci` and `/agent fix-ci` comments. Check authority before spending model resources and again before publication.

Keep one current summary comment per pull request with links to earlier runs. Show unresolved failures and verification results. Where feasible, offer inline suggestions for simple corrections or a complete diff for changes across files. Support `/agent approve-ci <proposal-id>` and `/agent reject-ci <proposal-id>`. A non-blocking recovery check reports progress by default. Exclude it from recovery triggers and never substitute it for the original checks.

Keep the detail on the pull request. Where an implementation issue exists, update its [current summary](https://github.com/mnaimfaizy/agent-kit/issues/990) with verification, recovery progress, blockers and next action. Preserve its other sections and human edits.

Reassess the corrected diff through the [shared risk evaluator](https://github.com/mnaimfaizy/agent-kit/issues/992). Automation may raise the Risk tier. Only an authorised person can lower it, with recorded reasons and subject to policy floors and mandatory reviews.

## Bound automatic work

Consumers can set separate policies for human, implementation, Orchestrate, Factory, dependency bot and fork pull requests. Verify provenance independently of branch names and editable descriptions. Fork recovery stays off by default. Include drafts when recovery is enabled unless the Consumer excludes them.

Group related eligible changes into one logical commit per round, following repository conventions and preserving history. Independently verified corrections may proceed while other failures await approval or intervention. Report the pull request as blocked until the relevant checks pass.

Default to one automatic round per author push, three per pull request, one transient retry per eligible failure and one writer per branch. Configurable budgets remain subject to safety ceilings. A repair push never renews its budget. An authorised manual request may allow additional bounded work.

Stop automatic repair when the same failure persists without progress, a correction introduces a regression or no reliable remedy is available. Report the evidence and request help. An authorised `/agent stop-ci` pauses active and future recovery on the pull request. Cancel pending work where possible and block unpublished changes while retaining completed work and evidence. Only an authorised `/agent resume-ci` lifts the pause.

## Limit the lifetime of a CI watch

An authorised person can apply `agent:watch-ci` or request a duration and mode with a comment such as `/agent watch-ci 2h suggest`. A watch is optional and off by default. It responds to events without keeping an agent running between events. Factory owns its pull requests, so they cannot have an independent watch.

The available modes are `diagnose`, `suggest` and `auto`. Default to `suggest` within repository policy. Automatic application requires an explicit `auto` request and repository permission. Removing the watch label ends the watch. Approval of the pull request, closure, merge or an unresolved sensitive change also ends it.

Default to two hours, with an eight-hour maximum, a 60-minute inactivity timeout, at most two automatic repairs per watch and one writer at a time. Consumers can configure limits within safety ceilings. Watches never renew automatically. Pausing does not stop the clock. Resuming preserves the original expiry and spent budget, and a new watch cannot reset per-push or pull request limits.
