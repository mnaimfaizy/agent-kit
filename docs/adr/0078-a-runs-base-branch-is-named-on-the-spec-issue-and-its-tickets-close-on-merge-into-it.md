---
status: accepted
---

# A run's base branch is named on the spec issue, and its tickets close on merge into it

An `orchestrate` run may build on a **Base branch** other than the repository's default branch, so a team can collect a spec's tickets on a shared feature branch. The spec issue names it, in a `Base branch: <branch>` line. A `--base <branch>` flag names it for a run with no spec, and a run whose flag and spec line disagree stops and asks. A ticket is closed once its pull request is merged into the Base branch, before the work reaches the default branch.

- **The spec issue is the one place every teammate's run already reads.** In a Team Run each teammate starts their own run, so a flag alone lets one person forget it and open pull requests to the default branch.
- **A Base branch belongs to a spec, not to a repository.** The config is committed and covers every run, so a key there would send unrelated runs to one spec's branch.
- **Closing a ticket is the run's own write.** GitHub ignores `Closes #<n>` in a pull request to any branch but the default one: it makes no link and closes nothing. So the assignee's Chief of Staff closes the ticket, under a routine write approved at "go", after it has read the merge from the pull request itself. For the same reason a blocker counts as cleared by that merge, never by GitHub's link or by the ticket being closed.

## Considered Options

- **A `base_branch` key in `orchestrate.config.yml`.** Rejected for now, for the reason above. A repository that always works from a branch such as `develop` would want one, and it can be added later as a default under the spec line and the flag.
- **Leaving tickets open until the Base branch reaches the default branch.** Rejected. "Closed" would keep meaning "in the default branch", but the spec would show no progress until the end.
- **Reusing `spec.integration_branch`.** Rejected. An integration branch is local, and one Chief of Staff moves it by reference. A Base branch is shared, on the remote, and moves only by pull requests people merge.

## Consequences

- **A closed ticket no longer means its work is in the default branch.** The ticket's closing note names the branch it merged into.
- **The run never moves the Base branch.** It reports how far the branch is behind the default branch, and a person decides when to update it, since that affects every teammate's open work.
- **The Factory is unchanged.** Its tasks still go to the default branch ([ADR 0056](0056-a-spec-runs-in-the-factory-as-one-pull-request-per-sub-issue.md)).
