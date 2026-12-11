---
status: proposed
---

# In the Factory a failed review is answered in its pull request, and a declined Blocking finding holds

A `failure` on `factory/review` used to send the task back to `factory:building`: a new build Attempt started from `main` on a new branch, and the old pull request was closed as superseded. The next build's brief carried only the engine's note about the review, never the thread text or the earlier diff, so each Attempt rewrote the change and could bring back a bug the one before had avoided ([#875](https://github.com/mnaimfaizy/agent-kit/issues/875): two tasks took three pull requests each). Now, on the Workflow engine, a failed review starts the **`review-respond`** Stage on the same pull request: a **Response round** by the **Review responder**, pushed to the same branch, after which the new head is reviewed again. This follows the shape [ADR 0055](0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md) gave the security fix: the pull request stays, the round costs one Attempt against `max_attempts`, and every Stage runs on the new head.

- **The responder may answer a finding, but it may not talk a Blocking one away.** [ADR 0054](0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md) made silence on any Verdict agreement. Once a responder runs unattended behind the merge gate, that rule lets one agent decline a Blocking finding and another, of the same model family, accept it by saying nothing, and the head merges with nobody having read the disagreement ([ADR 0005](0005-review-responder-holds-no-write-credential.md) warns of this convergence). So in Factory mode a Blocking thread whose latest Verdict is `declined` keeps counting until a person with write access replies on it or resolves it. `fixed` and `addressed` keep the silence rule: the reviewer re-reads the code and can check either claim. A declined Nit keeps it too. A review that fails only on declined Blocking threads, or a round that pushes nothing, sends the task to a person instead of another round.
- **The rebuild stays for a pull request the round cannot work on:** none open, a branch gone, a pull request the responder's gate refuses, or a Consumer without the Stage's Caller.

This amends ADR 0054's "Silence on any Verdict is agreement" for Factory mode.

## Considered Options

- **A continuation build: `factory-build` on the same branch, with the thread text in its brief.** Rejected. A build has no Verdict, so it must change code for every finding, including one it judges wrong, and nothing on the thread says why. The Review responder already answers threads, takes Maintainer guidance from them, and publishes through a trusted step with the same sandbox. ADR 0055's reason for keeping findings out of a build brief, leaking finding text into Actions logs, does not apply here: review threads are already public, so it was not the reason.
- **Keep the rebuild from `main`, with the threads and the earlier diff in its brief.** Rejected. Each failed review would still cost a new pull request and a full rewrite, which is the churn this decision removes.
- **Keep the silence rule for declined Blocking findings in the Factory.** Rejected: see the first bullet.

## Consequences

- The Factory gains the `factory:review-responding` state, owned by the engine and not a Human move, and a Decision Request kind whose answers keep the pull request: re-review, another round, or rebuild.
- The round's commits also pass the plan's Allowed paths check, as a build's do.
- The Orchestrate engine runs no Review responder, so it keeps the rebuild until it gains one.
- A finding the responder declines reaches a person every time, which may raise how often the Factory asks for one.
